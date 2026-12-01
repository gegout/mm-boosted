// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {ipcMain, session} from 'electron';

import {EMIT_CONFIGURATION} from 'common/communication';
import Config from 'common/config';
import {COOKIE_NAME_AUTH_TOKEN} from 'common/constants';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {buildSidebarHideCSS, computeHiddenChannelNames, type SidebarChannel} from 'common/utils/sidebarFilter';
import {getServerAPI} from 'main/server/serverAPI';

const log = new Logger('SidebarFilter');

// How often the ranking is refreshed for views that are alive.
const REFRESH_INTERVAL_MS = 2 * 60 * 1000;

// Give the web app a moment to render the sidebar after dom-ready.
const INITIAL_APPLY_DELAY_MS = 1500;

// Upper bound on a single channel-list request.
const FETCH_TIMEOUT_MS = 15 * 1000;

type TrackedView = {
    serverId: string;
    webContents: WebContents;
    cssKey?: string;
    applyTimeout?: NodeJS.Timeout;
    inFlight: boolean;

    // The last attempt could not get a channel list (typically: not logged in yet).
    needsRetry: boolean;
};

/**
 * Hides everything but the user's DMs/GMs and their N most recently active
 * channels in each server view, by injecting CSS into the server web app.
 *
 * Runs entirely in the main process: it fetches the channel list through the
 * session cookies, computes a deny-list, and inserts a stylesheet. Nothing is
 * ever hidden that the API did not explicitly return, so a failed request or
 * an unknown server version degrades to "show everything".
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

        // CSS inserted with insertCSS survives in-page navigation but not a
        // full load, so re-apply after every document is ready.
        webContents.on('dom-ready', () => this.scheduleApply(tracked, INITIAL_APPLY_DELAY_MS));

        // Logging in is an in-page navigation, so no dom-ready follows it. If the
        // last attempt had no channel list, try again instead of waiting for the
        // next refresh tick.
        webContents.on('did-navigate-in-page', () => {
            if (tracked.needsRetry) {
                this.scheduleApply(tracked, INITIAL_APPLY_DELAY_MS);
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

    private apply = async (tracked: TrackedView) => {
        if (tracked.inFlight || tracked.webContents.isDestroyed()) {
            return;
        }

        if (!Config.sidebarFilterEnabled) {
            await this.removeCSS(tracked);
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
            // in-page navigation that follows a login triggers the retry.
            const authCookies = await session.defaultSession.cookies.get({url: server.url.toString(), name: COOKIE_NAME_AUTH_TOKEN});
            if (!authCookies.length) {
                tracked.needsRetry = true;
                return;
            }

            const channels = await this.fetchMyChannels(server.url);
            tracked.needsRetry = !channels;
            if (!channels) {
                return;
            }
            const hidden = computeHiddenChannelNames(channels, Config.sidebarChannelLimit);
            const css = buildSidebarHideCSS(hidden);
            log.debug('apply', {serverId: tracked.serverId, total: channels.length, hidden: hidden.length});
            await this.replaceCSS(tracked, css);
        } catch (err) {
            log.warn('Failed to apply sidebar filter', {serverId: tracked.serverId, err});
        } finally {
            tracked.inFlight = false;
        }
    };

    private replaceCSS = async (tracked: TrackedView, css: string) => {
        if (tracked.webContents.isDestroyed()) {
            return;
        }
        const previousKey = tracked.cssKey;
        tracked.cssKey = css ? await tracked.webContents.insertCSS(css) : undefined;
        if (previousKey && !tracked.webContents.isDestroyed()) {
            await tracked.webContents.removeInsertedCSS(previousKey).catch(() => {});
        }
    };

    private removeCSS = async (tracked: TrackedView) => {
        if (!tracked.cssKey || tracked.webContents.isDestroyed()) {
            return;
        }
        const key = tracked.cssKey;
        tracked.cssKey = undefined;
        await tracked.webContents.removeInsertedCSS(key).catch(() => {});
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
