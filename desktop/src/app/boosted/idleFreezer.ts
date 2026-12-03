// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('IdleFreezer');

export const QUIET_MS = Number(process.env.MM_BOOSTED_FREEZE_AFTER_MS) || 60 * 1000;
const CHECK_MS = 15 * 1000;
const STALE_REQUEST_MS = 10 * 60 * 1000;

type Entry = {
    contents: WebContents;
    lastActive: number;
    frozen: boolean;
    attached: boolean;
    changing: boolean;
    requests: Map<string, number>; // request id -> start time
};

/**
 * Puts the Mattermost views to sleep while nothing happens.
 *
 * A live Mattermost page costs CPU around the clock even when nobody looks at it, and the
 * application keeps up to three of them. A view that has seen no input, no navigation, no
 * request and no event from the server for a minute is frozen (the page lifecycle state browsers
 * use for background tabs): it keeps its content on screen and its connection open, and runs
 * nothing. Chromium then also returns the memory the page no longer needs. It is woken at once by input on it, by its window taking focus, by anything the
 * application sends it, and by every event the server sends for the account (the background
 * service hears those on its own connection), so messages and notifications arrive as before.
 *
 * A view is never frozen while it loads, plays sound, has a request under way (an upload, for
 * instance), has its developer tools open, or while a call is running.
 * Set MM_BOOSTED_KEEP_VIEWS_ACTIVE=1 to switch this off.
 */
export class IdleFreezer {
    private entries = new Map<number, Entry>();
    private timer?: NodeJS.Timeout;
    private enabled = process.env.MM_BOOSTED_KEEP_VIEWS_ACTIVE !== '1';

    /** Set by the owner: true while something (a call) needs every view awake. */
    isBlocked: () => boolean = () => false;

    track = (contents: WebContents) => {
        if (!this.enabled || this.entries.has(contents.id)) {
            return;
        }
        const id = contents.id;
        const entry: Entry = {contents, lastActive: Date.now(), frozen: false, attached: false, changing: false, requests: new Map()};
        this.entries.set(id, entry);
        contents.on('input-event', () => this.touch(entry));
        contents.on('focus', () => this.touch(entry));
        contents.on('did-start-navigation', (details) => {
            if (details.isMainFrame && !details.isSameDocument) {
                // A new document starts active whatever the old one was.
                entry.frozen = false;
                entry.requests.clear();
            }
            this.touch(entry);
        });
        contents.on('did-finish-load', () => this.attach(entry));
        contents.once('destroyed', () => {
            this.entries.delete(id);
            if (!this.entries.size) {
                clearInterval(this.timer);
                this.timer = undefined;
            }
        });
        if (!this.timer) {
            this.timer = setInterval(this.check, CHECK_MS);
            app.on('browser-window-focus', this.wakeAll);
        }
    };

    /** Something concerns this view: keep it awake, and wake it if it sleeps. */
    wake = (contents?: WebContents) => {
        const entry = contents && this.entries.get(contents.id);
        if (entry) {
            this.touch(entry);
        }
    };

    wakeAll = () => {
        for (const entry of this.entries.values()) {
            this.touch(entry);
        }
    };

    isFrozen = (contents: WebContents) => Boolean(this.entries.get(contents.id)?.frozen);

    private touch = (entry: Entry) => {
        entry.lastActive = Date.now();
        if (entry.frozen) {
            this.setState(entry, false);
        }
    };

    // The debugging interface is the only way to reach the page lifecycle state. It is also
    // used to know whether the page has a request under way.
    private attach = (entry: Entry) => {
        const {contents} = entry;
        if (entry.attached || contents.isDestroyed()) {
            return;
        }
        try {
            contents.debugger.attach('1.3');
        } catch (error) {
            log.debug('could not attach', {message: (error as Error).message});
            return;
        }
        entry.attached = true;
        contents.debugger.on('detach', () => {
            entry.attached = false;
            entry.frozen = false;
            entry.requests.clear();
        });
        contents.debugger.on('message', (_event, method: string, params: {requestId?: string}) => {
            if (!params?.requestId) {
                return;
            }
            if (method === 'Network.requestWillBeSent') {
                // A request alone is not activity (the web app polls around the clock); it only
                // holds the freeze back while it is under way.
                entry.requests.set(params.requestId, Date.now());
            } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
                entry.requests.delete(params.requestId);
            }
        });
        contents.debugger.sendCommand('Network.enable').catch(() => {});
    };

    private setState = (entry: Entry, frozen: boolean) => {
        const {contents} = entry;
        if (contents.isDestroyed() || !entry.attached) {
            entry.frozen = false;
            return;
        }
        entry.frozen = frozen;
        contents.debugger.sendCommand('Page.setWebLifecycleState', {state: frozen ? 'frozen' : 'active'}).catch((error) => {
            log.debug('could not change the state of a view', {message: (error as Error).message});
            entry.frozen = false;
        });
    };

    private check = () => {
        const now = Date.now();
        const blocked = this.isBlocked();
        for (const entry of this.entries.values()) {
            const {contents} = entry;
            if (contents.isDestroyed()) {
                continue;
            }
            if (blocked) {
                this.touch(entry);
                continue;
            }
            for (const [id, startedAt] of entry.requests) {
                if (now - startedAt > STALE_REQUEST_MS) {
                    entry.requests.delete(id);
                }
            }
            if (entry.frozen || now - entry.lastActive < QUIET_MS) {
                continue;
            }
            if (!entry.attached) {
                this.attach(entry);
                entry.lastActive = now; // requests are known from now on: decide a minute later
                continue;
            }
            if (contents.isLoading() || contents.isCurrentlyAudible() || contents.isDevToolsOpened() || entry.requests.size) {
                continue;
            }
            this.setState(entry, true);
        }
    };
}

const idleFreezer = new IdleFreezer();
export default idleFreezer;
