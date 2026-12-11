// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import v8 from 'v8';
import vm from 'vm';

import type {BrowserWindow, WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

import {profileView} from './viewProfiler';

const log = new Logger('IdleFreezer');

export const QUIET_MS = Number(process.env.MM_BOOSTED_FREEZE_AFTER_MS) || 60 * 1000;
const trace = (message: string, data?: unknown) => (process.env.MM_BOOSTED_FREEZE_TRACE ? log.info(message, data) : log.debug(message, data));
const CHECK_MS = Math.min(15 * 1000, Math.max(1000, Math.round(QUIET_MS / 4)));

// A view that is not the one listening for the server is left alone by the server's events
// once nobody has used it for this long.
export const BACKGROUND_AFTER_MS = Number(process.env.MM_BOOSTED_BACKGROUND_AFTER_MS) || 5 * 60 * 1000;

// Such a view still follows the conversation it shows: when something arrives there it wakes,
// catches up and sleeps again, at most this often and for this long. A busy conversation in a
// window nobody uses then costs a fraction of what a view that is always awake costs.
export const FOLLOW_EVERY_MS = Number(process.env.MM_BOOSTED_FOLLOW_EVERY_MS) || 3 * 60 * 1000;
export const FOLLOW_FOR_MS = Math.min(20 * 1000, Math.round(FOLLOW_EVERY_MS / 3));

// The listening view rests the same way while nobody uses the application, except that what
// is urgent wakes it at once. Set MM_BOOSTED_LISTENER_ALWAYS=1 to have every event wake it.
const LISTENER_RESTS = process.env.MM_BOOSTED_LISTENER_ALWAYS !== '1';
const HANG_UP = '(() => { const hangUp = window.mmBoostedHangUp; return hangUp ? hangUp() : -1; })()';
const HANG_UP_SETTLE_MS = 300;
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
    lastUsed: number; // by the person or by the application, not by an event from the server
    lastFollow: number; // when it was last woken to catch up with its conversation
    followPending: boolean; // something arrived there since
    frozen: boolean;
    changedAt: number; // when the view was last frozen, woken or shown again
    attached: boolean;
    changing: boolean;
    lastWhy?: string;
    requests: Map<string, number>; // request id -> start time
    awakeSince: number; // for the line about activity in the log
    awakeMs: number;
    wakes: number;
};

/**
 * Puts the Mattermost views to sleep while nothing happens.
 *
 * A live Mattermost page costs CPU around the clock even when nobody looks at it, and the
 * application keeps up to three of them. A view that has seen no input, no navigation, no
 * request and no event from the server for a minute is frozen (the page lifecycle state browsers
 * use for background tabs): it keeps its content on screen and its connection open, and runs
 * nothing. Chromium then also returns the memory the page no longer needs. It is woken at once
 * by input on it, by its window taking focus and by anything the application sends it.
 *
 * Events from the server (the background service hears them on its own connection) wake one
 * view whatever they are about: the one that speaks for the server, so messages and
 * notifications arrive as before. On a busy server those events never stop, and every awake
 * view works on each of them. So the other views are woken and kept awake by them only while
 * somebody has used them in the last few minutes; after that an event concerns them only when
 * it is about the conversation they show. Such a view closes its connections before it sleeps,
 * and asks the server where things stand when it wakes, instead of working through everything
 * that was sent meanwhile.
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

    /** Set by the owner: whether this view is the one that listens to everything the server sends. */
    isListener: (contents: WebContents) => boolean = () => true;

    /** Set by the owner: the conversation this view has on screen, when it can be seen. */
    shownChannel: (contents: WebContents) => string | null = () => null;

    track = (contents: WebContents, view?: Showable) => {
        if (!this.enabled || this.entries.has(contents.id)) {
            return;
        }
        const id = contents.id;
        const entry: Entry = {contents, view, lastActive: Date.now(), lastUsed: Date.now(), lastFollow: 0, followPending: false, frozen: false, changedAt: 0, attached: false, changing: false, requests: new Map(), awakeSince: Date.now(), awakeMs: 0, wakes: 0};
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
            app.on('browser-window-focus', this.windowFocused);
        }
    };

    // The views of the window that takes focus are about to be used; the others are not.
    private windowFocused = (_event: unknown, window?: BrowserWindow) => {
        const inside = new Set<number>();
        try {
            for (const child of window?.contentView?.children ?? []) {
                const id = (child as {webContents?: WebContents}).webContents?.id;
                if (id !== undefined) {
                    inside.add(id);
                }
            }
        } catch {
            // a window on its way out
        }
        for (const entry of this.entries.values()) {
            if (!window || inside.has(entry.contents.id)) {
                this.touch(entry, 'window focus');
            }
        }
    };

    /**
     * The server sent something. The listening view is woken for it, and so is a view somebody
     * used a moment ago; any other only when it is about the conversation it shows.
     */
    serverEvent = (event?: unknown, channelId?: unknown, urgent?: unknown) => {
        const now = Date.now();
        const reason = typeof event === 'string' ? event : 'server event';
        for (const entry of this.entries.values()) {
            if (now - entry.lastUsed < BACKGROUND_AFTER_MS) {
                this.touch(entry, reason, false);
            } else if (this.isListener(entry.contents)) {
                // Nobody uses the application. What the person would want to know now (a
                // direct message, a mention) wakes the listening view at once, for as long as
                // telling them takes; the rest it catches up with every few minutes.
                if (urgent || !LISTENER_RESTS) {
                    this.touch(entry, reason, false);
                    if (LISTENER_RESTS) {
                        entry.followPending = false;
                        entry.lastFollow = now;
                        entry.lastActive = now - Math.max(0, QUIET_MS - FOLLOW_FOR_MS);
                    }
                } else {
                    entry.followPending = true;
                    this.follow(entry, now);
                }
            } else if (typeof channelId === 'string' && channelId && this.shownChannel(entry.contents) === channelId) {
                entry.followPending = true;
                this.follow(entry, now);
            }
        }
    };

    private follow = (entry: Entry, now: number) => {
        if (!entry.followPending || now - entry.lastFollow < FOLLOW_EVERY_MS) {
            return;
        }
        if (!entry.frozen) {
            entry.followPending = false; // awake anyway: it hears this itself, and sleeps when its time is up
            return;
        }
        entry.followPending = false;
        entry.lastFollow = now;
        this.touch(entry, 'its conversation', false);
        if (this.isListener(entry.contents)) {
            // What catching up costs is what the resting of this view is worth: looked at now and then.
            profileView(entry.contents, Math.max(1000, FOLLOW_FOR_MS - 3000), 'catching up');
        }

        // Awake long enough to catch up, not for the usual quiet minute.
        entry.lastActive = now - Math.max(0, QUIET_MS - FOLLOW_FOR_MS);
    };

    /** Something concerns this view: keep it awake, and wake it if it sleeps. */
    wake = (contents?: WebContents) => {
        const entry = contents && this.entries.get(contents.id);
        if (entry) {
            this.touch(entry, 'wake');
        }
    };

    /** How long each view was awake since the last call, as a share of that time, and how often it was woken. */
    takeActivity = () => {
        const now = Date.now();
        const span = Math.max(1, now - this.activitySince);
        this.activitySince = now;
        return [...this.entries.values()].map((entry) => {
            const awake = entry.awakeMs + (entry.frozen ? 0 : now - entry.awakeSince);
            const line = {id: entry.contents.id, listener: this.isListener(entry.contents), awakePercent: Math.min(100, Math.round((awake * 100) / span)), wakes: entry.wakes};
            entry.awakeMs = 0;
            entry.awakeSince = now;
            entry.wakes = 0;
            return line;
        });
    };
    private activitySince = Date.now();

    /** What is known of a view's sleep, for the log. */
    describe = (contents: WebContents) => {
        const entry = this.entries.get(contents.id);
        const now = Date.now();
        return entry && {
            frozen: entry.frozen,
            attached: entry.attached,
            listener: this.isListener(contents),
            lastChangeMsAgo: entry.changedAt ? now - entry.changedAt : null,
            lastActiveMsAgo: now - entry.lastActive,
            lastUsedMsAgo: now - entry.lastUsed,
            lastWhy: entry.lastWhy,
            wakes: entry.wakes,
            requests: entry.requests.size,
        };
    };

    /** Tells a view that should be awake that it is, once more, and puts it back on screen. */
    reassert = (contents: WebContents) => {
        const entry = this.entries.get(contents.id);
        if (!entry || entry.frozen || !entry.attached || contents.isDestroyed()) {
            return;
        }
        contents.debugger.sendCommand('Page.setWebLifecycleState', {state: 'active'}).then(() => this.show(entry)).catch(() => {});
    };

    isFrozen = (contents: WebContents) => Boolean(this.entries.get(contents.id)?.frozen);

    private touch = (entry: Entry, why = '', used = true) => {
        if (used) {
            entry.lastUsed = Date.now();
        }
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
        if (frozen && !entry.frozen) {
            entry.awakeMs += Date.now() - entry.awakeSince;
        } else if (!frozen && entry.frozen) {
            entry.awakeSince = Date.now();
            entry.wakes++;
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
            // A view that only its own conversation or its own use will wake sleeps for long: it
            // hangs up first (see the preload script of the views).
            const hangUp = this.isListener(contents) ? Promise.resolve() : contents.executeJavaScript(HANG_UP, true).then((closed) => {
                trace('hung up', {id: contents.id, closed});
                return new Promise<void>((resolve) => setTimeout(resolve, HANG_UP_SETTLE_MS));
            }).catch(() => {});
            hangUp.then(() => contents.debugger.sendCommand('HeapProfiler.collectGarbage')).catch(() => {}).then(change).catch(failed);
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
            if (entry.frozen) {
                this.follow(entry, now); // something arrived in its conversation while it could not be woken yet
                continue;
            }
            if (now - entry.lastActive < QUIET_MS) {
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
