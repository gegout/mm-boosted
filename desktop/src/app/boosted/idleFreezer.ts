// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import v8 from 'v8';
import vm from 'vm';

import type {WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('IdleFreezer');

export const QUIET_MS = Number(process.env.MM_BOOSTED_FREEZE_AFTER_MS) || 60 * 1000;
const trace = (message: string, data?: unknown) => (process.env.MM_BOOSTED_FREEZE_TRACE ? log.info(message, data) : log.debug(message, data));
const CHECK_MS = 15 * 1000;
const POINTER_ECHO_MS = 2000;
const STALE_REQUEST_MS = 10 * 60 * 1000;

// The main process collects its own garbage this long after the last view went to sleep.
const COLLECT_AFTER_MS = 20 * 1000;
let collect: (() => void) | undefined;

/** The part of a view the freezer needs to put a woken page back on screen. */
export type Showable = {getVisible: () => boolean; setVisible: (visible: boolean) => void};

type Entry = {
    contents: WebContents;
    view?: Showable;
    lastActive: number;
    frozen: boolean;
    changedAt: number; // when the view was last frozen, woken or shown again
    attached: boolean;
    changing: boolean;
    lastWhy?: string;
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

    track = (contents: WebContents, view?: Showable) => {
        if (!this.enabled || this.entries.has(contents.id)) {
            return;
        }
        const id = contents.id;
        const entry: Entry = {contents, view, lastActive: Date.now(), frozen: false, changedAt: 0, attached: false, changing: false, requests: new Map()};
        this.entries.set(id, entry);
        contents.on('input-event', (_event, input) => {
            // Hiding and showing a page that lies under the pointer makes the browser tell it
            // the pointer left or moved. That is our own doing, not somebody using the view.
            if (input.type === 'mouseLeave' || input.type === 'mouseEnter') {
                return;
            }
            if (input.type === 'mouseMove' && Date.now() - entry.changedAt < POINTER_ECHO_MS) {
                return;
            }
            this.touch(entry, `input ${input.type}`);
        });
        contents.on('focus', () => this.touch(entry, 'focus'));
        contents.on('did-start-navigation', (details) => {
            if (details.isMainFrame && !details.isSameDocument) {
                // A new document starts active whatever the old one was.
                entry.frozen = false;
                entry.requests.clear();
            }
            this.touch(entry, 'navigation');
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
            this.touch(entry, 'wake');
        }
    };

    wakeAll = (why?: unknown) => {
        const reason = typeof why === 'string' ? why : 'window focus';
        for (const entry of this.entries.values()) {
            this.touch(entry, reason);
        }
    };

    isFrozen = (contents: WebContents) => Boolean(this.entries.get(contents.id)?.frozen);

    private touch = (entry: Entry, why = '') => {
        if (process.env.MM_BOOSTED_FREEZE_TRACE && !entry.frozen && why !== entry.lastWhy) {
            trace('kept awake', {id: entry.contents.id, why}); // each change of reason, not every event
        }
        entry.lastWhy = why;
        entry.lastActive = Date.now();
        if (entry.frozen) {
            trace('wake', {id: entry.contents.id, why});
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

        // Only the start and the end of each request matter here. By default the page would
        // also keep a copy of what it received and sent (up to 100 MB a page) for a debugger
        // to look at; nobody will, so nothing is kept. Set MM_BOOSTED_NETWORK_BUFFERS=1 to
        // compare with the default.
        const buffers = process.env.MM_BOOSTED_NETWORK_BUFFERS === '1' ? {} : {maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0};
        contents.debugger.sendCommand('Network.enable', buffers).catch(() => {});
    };

    private setState = (entry: Entry, frozen: boolean) => {
        const {contents} = entry;
        if (contents.isDestroyed() || !entry.attached) {
            entry.frozen = false;
            return;
        }
        entry.frozen = frozen;
        entry.changedAt = Date.now();
        const change = () => {
            if (contents.isDestroyed() || !entry.attached || entry.frozen !== frozen) {
                return undefined; // woken (or frozen) again in the meantime
            }
            entry.changedAt = Date.now();
            return contents.debugger.sendCommand('Page.setWebLifecycleState', {state: frozen ? 'frozen' : 'active'}).then(() => {
                entry.changedAt = Date.now();
                if (!frozen) {
                    this.show(entry);
                }
            });
        };

        // A page going to sleep first gives back what it no longer uses: a frozen page does not
        // collect its own garbage, and would hold on to it for as long as it sleeps.
        const failed = (error: Error) => {
            log.debug('could not change the state of a view', {message: error.message});
            entry.frozen = false;
        };
        if (frozen) {
            contents.debugger.sendCommand('HeapProfiler.collectGarbage').catch(() => {}).then(change).catch(failed);
        } else {
            change()?.catch(failed);
        }
    };

    // Freezing marks the page hidden and waking does not undo that: a page left hidden stops
    // drawing, so a woken conversation would not show new messages. Showing the view again is
    // what tells the page it is visible.
    private show = (entry: Entry) => {
        const {contents, view} = entry;
        if (!view || contents.isDestroyed() || entry.frozen) {
            return;
        }
        try {
            if (view.getVisible()) {
                view.setVisible(false);
                view.setVisible(true);
            }
        } catch (error) {
            log.debug('could not show a view again', {message: (error as Error).message});
        }
    };

    // The main process, unlike a page, has nothing that collects its garbage while it sits idle,
    // and much of what it handles for the views (notifications, messages of the debugging
    // interface, windows) is a small object that holds memory outside the JavaScript heap, which
    // does not count towards the next collection. So once every view sleeps, it collects once.
    // Set MM_BOOSTED_NO_IDLE_COLLECTION=1 to compare without it.
    private collectedWhileQuiet = false;

    private collectMainProcess = () => {
        if (process.env.MM_BOOSTED_NO_IDLE_COLLECTION === '1') {
            return;
        }
        try {
            if (!collect) {
                v8.setFlagsFromString('--expose-gc');
                collect = vm.runInNewContext('gc') as () => void;
            }
            const before = process.memoryUsage().heapUsed;
            collect();
            trace('collected in the main process', {heapMiB: [Math.round(before / 1048576), Math.round(process.memoryUsage().heapUsed / 1048576)]});
        } catch (error) {
            log.debug('could not collect in the main process', {message: (error as Error).message});
        }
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
                this.touch(entry, 'blocked');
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
                trace('held', {id: contents.id, loading: contents.isLoading(), audible: contents.isCurrentlyAudible(), requests: entry.requests.size});
                continue;
            }
            trace('freeze', {id: contents.id});
            this.setState(entry, true);
        }

        const views = [...this.entries.values()].filter((entry) => !entry.contents.isDestroyed());
        if (views.length && views.every((entry) => entry.frozen && now - entry.changedAt > COLLECT_AFTER_MS)) {
            if (!this.collectedWhileQuiet) {
                this.collectedWhileQuiet = true;
                this.collectMainProcess();
            }
        } else {
            this.collectedWhileQuiet = false;
        }
    };
}

const idleFreezer = new IdleFreezer();
export default idleFreezer;
