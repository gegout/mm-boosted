// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {ipcMain, session} from 'electron';

import {EMIT_CONFIGURATION, SIDEBAR_FILTER_UPDATE} from 'common/communication';
import Config from 'common/config';
import {COOKIE_NAME_AUTH_TOKEN} from 'common/constants';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {computeHiddenChannelNames, sameNameSet, type SidebarChannel} from 'common/utils/sidebarFilter';
import {getServerAPI} from 'main/server/serverAPI';

const log = new Logger('SidebarFilter');

// How often the ranking is refreshed for views that are alive.
const REFRESH_INTERVAL_MS = 2 * 60 * 1000;

// After a login, give the web app a moment to settle before asking for the channel list.
const LOGIN_RETRY_DELAY_MS = 1500;

// Upper bound on a single channel-list request.
const FETCH_TIMEOUT_MS = 15 * 1000;

type TrackedView = {
    serverId: string;
    webContents: WebContents;
    applyTimeout?: NodeJS.Timeout;
    inFlight: boolean;

    // The last attempt could not get a channel list (typically: not logged in yet).
    needsRetry: boolean;

    // The list the current document has been told to hide. Reset on every new document.
    sent?: string[];

    // The last list computed for this server. Reused right after a reload so the sidebar
    // does not show everything until the next channel fetch returns.
    known?: string[];
};

/**
 * Hides everything but the user's DMs/GMs and their N most recently active
 * channels in each server view.
 *
 * The main process fetches the channel list through the session cookies and
 * computes a deny-list of channel names. It sends that list to the server
 * view only when it differs from what the view already has. The view's
 * preload script marks the matching sidebar entries, and one constant CSS
 * rule hides marked entries (see common/utils/sidebarFilter and
 * app/preload/externalAPI).
 *
 * Nothing is ever hidden that the API did not explicitly return, so a failed
 * request or an unknown server version degrades to "show everything".
 */
export class SidebarFilter {
    private views: Map<number, TrackedView>;
    private refreshInterval?: NodeJS.Timeout;

    constructor() {
        this.views = new Map();
        ipcMain.on(EMIT_CONFIGURATION, this.handleConfigUpdate);
    }

    registerView = (serverId: string, webContents: WebContents) => {
        if (this.views.has(webContents.id)) {
            return;
        }
        log.debug('registerView', {serverId, webContentsId: webContents.id});

        const tracked: TrackedView = {serverId, webContents, inFlight: false, needsRetry: false};
        this.views.set(webContents.id, tracked);

        // Every new document starts unfiltered. Give it the last known list at
        // once, then check it against a fresh channel fetch.
        webContents.on('dom-ready', () => {
            tracked.sent = undefined;
            if (tracked.known && Config.sidebarFilterEnabled) {
                this.send(tracked, tracked.known);
            }
            this.scheduleApply(tracked, 0);
        });

        // Logging in is an in-page navigation, so no dom-ready follows it. If the
        // last attempt had no channel list, try again instead of waiting for the
        // next refresh tick.
        webContents.on('did-navigate-in-page', () => {
            if (tracked.needsRetry) {
                this.scheduleApply(tracked, LOGIN_RETRY_DELAY_MS);
            }
        });
        webContents.once('destroyed', () => this.unregisterView(webContents.id));

        this.ensureRefreshLoop();
    };

    unregisterView = (webContentsId: number) => {
        const tracked = this.views.get(webContentsId);
        if (!tracked) {
            return;
        }
        clearTimeout(tracked.applyTimeout);
        this.views.delete(webContentsId);
        if (this.views.size === 0 && this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = undefined;
        }
    };

    private ensureRefreshLoop = () => {
        if (this.refreshInterval) {
            return;
        }
        this.refreshInterval = setInterval(() => {
            this.views.forEach((tracked) => this.scheduleApply(tracked, 0));
        }, REFRESH_INTERVAL_MS);
    };

    private handleConfigUpdate = () => {
        this.views.forEach((tracked) => this.scheduleApply(tracked, 0));
    };

    private scheduleApply = (tracked: TrackedView, delay: number) => {
        clearTimeout(tracked.applyTimeout);
        tracked.applyTimeout = setTimeout(() => this.apply(tracked), delay);
    };

    // Tells the view which channels to hide, unless it already has exactly that list.
    private send = (tracked: TrackedView, hidden: string[]) => {
        if (tracked.webContents.isDestroyed()) {
            return;
        }
        if (tracked.sent && sameNameSet(tracked.sent, hidden)) {
            return;
        }
        log.debug('send', {serverId: tracked.serverId, hidden: hidden.length});
        tracked.webContents.send(SIDEBAR_FILTER_UPDATE, hidden);
        tracked.sent = hidden;
    };

    private apply = async (tracked: TrackedView) => {
        if (tracked.inFlight || tracked.webContents.isDestroyed()) {
            return;
        }

        if (!Config.sidebarFilterEnabled) {
            tracked.known = undefined;
            this.send(tracked, []);
            return;
        }

        const server = ServerManager.getServer(tracked.serverId);
        if (!server) {
            return;
        }

        // Only act on pages served by the Mattermost server itself.
        const currentURL = tracked.webContents.getURL();
        if (!currentURL || !currentURL.startsWith(server.url.origin)) {
            return;
        }

        tracked.inFlight = true;
        try {
            // Without a session cookie the request cannot succeed and getServerAPI
            // would leave us waiting for the timeout, so bail out early. The
            // in-page navigation that follows a login triggers the retry. Whoever
            // signs in next must not inherit the previous list, so show everything.
            const authCookies = await session.defaultSession.cookies.get({url: server.url.toString(), name: COOKIE_NAME_AUTH_TOKEN});
            if (!authCookies.length) {
                tracked.needsRetry = true;
                tracked.known = undefined;
                this.send(tracked, []);
                return;
            }

            const channels = await this.fetchMyChannels(server.url);
            tracked.needsRetry = !channels;
            if (!channels) {
                return;
            }
            const hidden = computeHiddenChannelNames(channels, Config.sidebarChannelLimit);
            log.debug('apply', {serverId: tracked.serverId, total: channels.length, hidden: hidden.length});
            tracked.known = hidden;
            this.send(tracked, hidden);
        } catch (err) {
            log.warn('Failed to apply sidebar filter', {serverId: tracked.serverId, err});
        } finally {
            tracked.inFlight = false;
        }
    };

    private fetchMyChannels = (serverURL: URL): Promise<SidebarChannel[] | undefined> => {
        // GET /api/v4/users/me/channels: every channel the user is a member of,
        // across all teams, including direct and group messages. Server >= 6.1.
        const url = new URL('/api/v4/users/me/channels', serverURL);
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value: SidebarChannel[] | undefined) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timeout);
                resolve(value);
            };

            // getServerAPI calls none of the callbacks when the auth cookies are
            // missing (e.g. logged out), so always bound the wait.
            const timeout = setTimeout(() => finish(undefined), FETCH_TIMEOUT_MS);

            getServerAPI(
                url,
                true,
                (raw: string) => {
                    const parsed = JSON.parse(raw);
                    finish(Array.isArray(parsed) ? parsed as SidebarChannel[] : undefined);
                },
                () => finish(undefined),
                (error) => {
                    log.debug('channel fetch failed', {error: error.message});
                    finish(undefined);
                },
            ).catch(() => finish(undefined));
        });
    };
}

const sidebarFilter = new SidebarFilter();
export default sidebarFilter;
