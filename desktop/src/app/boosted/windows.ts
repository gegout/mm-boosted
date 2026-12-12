// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainInvokeEvent} from 'electron';
import {app, ipcMain, webContents} from 'electron';

import {searchScript} from 'app/boosted/messageSearch';
import {addMenuScript, DIALOG_IS_OPEN, SHORTCUT, type NewConversation} from 'app/boosted/newConversation';
import MainWindow from 'app/mainWindow/mainWindow';
import type {MattermostWebContentsView} from 'app/views/MattermostWebContentsView';
import WebContentsManager from 'app/views/webContentsManager';
import PopoutManager from 'app/windows/popoutManager';
import {listOfPath} from 'common/boosted/analysis';
import type {BoostedState, BoostedWindowKind, Result} from 'common/boosted/types';
import {
    BOOSTED_GET_PROFILE,
    BOOSTED_GET_STATE,
    BOOSTED_GET_STATUS,
    BOOSTED_LOGOUT,
    BOOSTED_OPEN_LINK,
    BOOSTED_OPEN_WINDOW,
    BOOSTED_REFRESH,
    BOOSTED_SAVE_PROFILE,
    BOOSTED_PANEL_CLOSED,
    BOOSTED_SAVE_SETTINGS,
    BOOSTED_SEARCH,
    BOOSTED_SET_ENDPOINT_KEY,
    BOOSTED_SET_STATUS,
    BOOSTED_SHOW_PANEL,
    BOOSTED_SEARCH_MESSAGES,
    BOOSTED_OPEN_SECTION,
    BOOSTED_SHOW_SECTION,
    BOOSTED_STATE,
    BOOSTED_TOGGLE_FAVORITE,
    BOOSTED_NEW_CONVERSATION,
    BOOSTED_TEST_ENDPOINT,
    BROWSER_HISTORY_PUSH,
    LOADSCREEN_END,
    SERVER_LOGGED_IN_CHANGED,
    VIEW_REMOVED,
    VIEW_PROMOTED,
} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {BoostedService} from 'main/boosted/service';
import settingsStore from 'main/boosted/settingsStore';

import IdleFreezer from './idleFreezer';

const log = new Logger('BoostedWindows');
const USER_UPDATES = 'window.mmBoostedUserUpdates ? window.mmBoostedUserUpdates() : undefined';
const ACTIVITY_EVERY_MS = Number(process.env.MM_BOOSTED_ACTIVITY_EVERY_MS) || 10 * 60 * 1000;

type ListKind = Exclude<BoostedWindowKind, 'main'>;
type PanelKind = 'profile' | 'settings';
type PanelHost = {
    setEmbedded: (rect?: Electron.Rectangle) => boolean;
    getWebContentsView: () => MattermostWebContentsView | undefined;
    reload: () => void;
    release: () => boolean;
    ensure: () => Promise<MattermostWebContentsView | undefined>;
};

// The background view is given up this long after a list view is ready to do its work, and
// this long after a panel of the web app was last used in Main.
const RELEASE_BACKGROUND_AFTER_MS = Number(process.env.MM_BOOSTED_RELEASE_BACKGROUND_MS) || 5000;
const KEEP_BACKGROUND = process.env.MM_BOOSTED_KEEP_BACKGROUND_VIEW === '1';

// How the web app's panels are reached. These depend on element ids of the Mattermost web app.
const PANEL_CSS = [
    '#root { opacity: 0 !important; pointer-events: none !important; }',
    'body { background: var(--center-channel-bg, #fff) !important; }',
    '.modal-backdrop, #backdropForMenuComponent { opacity: 0 !important; }',

    // The settings dialog fills the panel instead of floating over a page that is not shown.
    'body > .modal { padding: 0 !important; overflow: hidden !important; }',
    'body > .modal .modal-dialog { margin: 0 auto !important; width: 100% !important; max-width: 1100px !important; height: 100vh !important; max-height: 100vh !important; transform: none !important; }',
    'body > .modal .modal-content { height: 100% !important; max-height: 100% !important; box-shadow: none !important; border: 0 !important; border-radius: 0 !important; }',
].join(' ');
const PANEL_OPEN: Record<PanelKind, string> = {

    // The profile dialog is only reachable through the account menu: open the menu, then its
    // "Profile" entry (the first entry after the status choices that is not "log out").
    profile: "(async () => { const b = document.getElementById('userAccountMenuButton'); if (!b) { return false; } b.click(); await new Promise((r) => setTimeout(r, 350)); const items = [...document.querySelectorAll('#userAccountMenu [role=menuitem], #userAccountMenu li')]; const item = items.find((i) => /profile/i.test(i.id) || /^profile$/i.test(i.textContent.trim())); if (item) { item.click(); } else { const d = document.getElementById('backdropForMenuComponent'); if (d) { d.click(); } } return Boolean(item); })()",
    settings: "(() => { const b = document.querySelector('#CustomizeYourExperienceTour button[aria-label=\"Settings\"]'); if (b) { b.click(); } return Boolean(b); })()",
};
const PANEL_IS_OPEN = "Boolean(document.querySelector('body > .modal, body > [role=dialog], #accountSettingsModal'))";
const PANEL_DISMISS = "(() => { document.querySelectorAll('body > .modal .close, body > .modal [aria-label=\"Close\"]').forEach((b) => b.click()); const d = document.getElementById('backdropForMenuComponent'); if (d) { d.click(); } return true; })()";
const INTERNAL_ORIGIN = 'mattermost-desktop://renderer/';

/**
 * The three windows of mm-boosted and what connects them.
 *
 * - Main is the application's main window (profile, settings, dashboard).
 * - Direct messages and Channels are created on demand, one each, and hold a Mattermost view
 *   next to their list. They share the session, the configuration and the service state.
 *
 * Every window can open the other two. Opening a window that exists focuses it.
 */
export class BoostedWindows {
    private service: BoostedService;
    private views: Partial<Record<ListKind, string>> = {};

    constructor() {
        this.service = new BoostedService(() => {
            const server = ServerManager.getCurrentServer();
            return server ? {url: server.url, name: server.name} : undefined;
        });
    }

    // The server view of the main window. It is handed in at start-up because importing it
    // here would be circular.
    private host?: PanelHost;

    /** Whether the person is at the machine, for the server (see BoostedService.reportUserActivity). */
    reportUserActivity = (active: boolean, manual: boolean) => this.service.reportUserActivity(active, manual);

    init = (host?: PanelHost) => {
        this.host = host;
        const handle = <A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T) => {
            ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Result<T>> => {
                // Only the application's own pages may call these, never a page from a server.
                if (!event.senderFrame?.url.startsWith(INTERNAL_ORIGIN)) {
                    log.warn('refused a call from an outside page', {channel});
                    return {ok: false, error: 'Not allowed'};
                }
                try {
                    return {ok: true, value: await fn(...(args as A))};
                } catch (error) {
                    return {ok: false, error: (error as Error).message};
                }
            });
        };
        handle(BOOSTED_GET_STATE, () => this.service.getState());
        handle(BOOSTED_OPEN_WINDOW, (kind: BoostedWindowKind) => this.openWindow(kind));
        handle(BOOSTED_OPEN_LINK, (request: {postId?: string; channelId?: string; userId?: string}) => this.openLink(request));
        handle(BOOSTED_GET_PROFILE, () => this.service.getProfile());
        handle(BOOSTED_SAVE_PROFILE, (patch: unknown) => this.service.saveProfile(patch));
        handle(BOOSTED_SAVE_SETTINGS, (settings: unknown) => {
            // Favourites are changed from the lists, not from the settings form: a form that
            // was opened earlier must not bring back an old set.
            if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
                throw new Error('Invalid settings');
            }
            settingsStore.set({...(settings as object), favorites: settingsStore.get().favorites});
            this.service.settingsChanged();
            return settingsStore.view();
        });
        handle(BOOSTED_SET_ENDPOINT_KEY, (endpointId: unknown, key: unknown) => {
            if (typeof endpointId !== 'string' || typeof key !== 'string' || key.length > 4000) {
                throw new Error('Invalid credential');
            }
            if (!settingsStore.get().endpoints.some((e) => e.id === endpointId)) {
                throw new Error('Save the endpoint before setting its credential');
            }
            settingsStore.setKey(endpointId, key.trim());
            this.service.settingsChanged();
            return settingsStore.view();
        });
        handle(BOOSTED_TEST_ENDPOINT, (endpointId: string) => this.service.testEndpoint(endpointId));
        handle(BOOSTED_REFRESH, () => this.service.refresh());
        handle(BOOSTED_GET_STATUS, () => this.service.getStatus());
        handle(BOOSTED_SET_STATUS, (change: unknown) => this.service.setStatus(change));
        handle(BOOSTED_LOGOUT, async () => {
            await this.service.logout();

            // The web app notices on reload that the session is gone and shows the login page.
            this.host?.reload();
            return true;
        });
        handle(BOOSTED_SEARCH, (kind: unknown, query: unknown) => this.service.search(kind, query));
        handle(BOOSTED_TOGGLE_FAVORITE, (kind: unknown, channelId: unknown) => this.service.toggleFavorite(kind, channelId));
        handle(BOOSTED_NEW_CONVERSATION, (kind: unknown, what: unknown) => this.newConversation(kind, what));
        handle(BOOSTED_SHOW_PANEL, (kind: unknown, rect: unknown) => this.showPanel(kind, rect));
        handle(BOOSTED_SEARCH_MESSAGES, (kind: unknown, terms: unknown, scope: unknown) => this.searchMessages(kind, terms, scope));
        handle(BOOSTED_OPEN_SECTION, (section: unknown) => {
            if (section !== 'dashboard' && section !== 'settings') {
                throw new Error('Unknown section');
            }
            MainWindow.show();
            MainWindow.get()?.webContents.send(BOOSTED_SHOW_SECTION, section);
            return true;
        });

        MainWindow.hasCompanionWindows = () => Object.values(this.views).some((viewId) => {
            const win = PopoutManager.getWindow(viewId)?.browserWindow;
            return Boolean(win && !win.isDestroyed());
        });
        try {
            settingsStore.importKeyFile();
        } catch (error) {
            log.warn('could not read the key file', {message: (error as Error).message});
        }
        this.service.on('state', this.broadcast);
        this.service.on('session-ended', this.handleSessionEnded);
        this.service.on('server-event', IdleFreezer.serverEvent);

        // What the application costs depends on what the server sends and on how long the
        // views are awake for it: one line about both, now and then, tells a quiet hour from a
        // busy one afterwards. Kinds of events and counts only.
        setInterval(() => {
            if (!this.service.isRunning) {
                return;
            }
            const events = this.service.takeEventCounts();
            const metrics = app.getAppMetrics();

            // Each view also says how many "user_updated" events it has held back since it
            // loaded and how many profiles it handed to the web app, in how many rounds (see
            // wrapSockets). A sleeping view does not answer: it is not waited for. Given as
            // text: the log does not print what lies that deep in an object.
            const asked = (id: number) => {
                const contents = webContents.fromId(id);
                if (!contents || contents.isDestroyed()) {
                    return Promise.resolve(undefined);
                }
                return Promise.race([
                    contents.executeJavaScript(USER_UPDATES, true).catch(() => undefined),
                    new Promise((resolve) => setTimeout(resolve, 1000, undefined)),
                ]);
            };
            const views = IdleFreezer.takeActivity();
            Promise.all(views.map((view) => asked(view.id))).then((userUpdates) => {
                log.info('activity', {
                    minutes: Math.round(ACTIVITY_EVERY_MS / 60000),
                    events,
                    views: views.map((view, index) => (userUpdates[index] ? {...view, userUpdates: JSON.stringify(userUpdates[index])} : view)),
                    cpuPercent: Math.round(metrics.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0)),
                    memoryMiB: Math.round(metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024),
                });
            });
        }, ACTIVITY_EVERY_MS).unref();

        // One view listens to everything the server sends: the one that speaks for the server.
        // A list view that is not it follows the conversation it shows, while it can be seen.
        IdleFreezer.isListener = (contents) => {
            const view = WebContentsManager.getViewByWebContentsId(contents.id);
            return !view || !ViewManager.getView(view.id)?.boostedKind || ViewManager.isReportingView(view.id);
        };
        IdleFreezer.shownChannel = (contents) => {
            const view = WebContentsManager.getViewByWebContentsId(contents.id);
            const kind = (['dms', 'channels'] as ListKind[]).find((k) => view && this.views[k] === view.id);
            const win = kind && view ? PopoutManager.getWindow(view.id)?.browserWindow : undefined;
            const path = kind ? this.homePath[kind] : undefined;
            if (!path || !win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) {
                return null;
            }
            return this.service.channelIdForPath(path);
        };
        ServerManager.on(SERVER_LOGGED_IN_CHANGED, this.handleLoggedInChanged);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);
        PopoutManager.onViewFurnished = (viewId) => {
            this.furnish[viewId]?.();
            delete this.furnish[viewId];
        };
        ViewManager.on(VIEW_PROMOTED, this.handleViewRemoved);

        if (ServerManager.getCurrentServer()?.isLoggedIn) {
            this.service.start();
        }
    };

    private furnish: Record<string, () => void> = {};
    private wantedPath: Partial<Record<ListKind, string>> = {};

    getService = () => this.service;

    /** True while the user is signed in and the three-window interface is in use. */
    isActive = () => this.service.isRunning;

    /** True when a focused direct-message or channel window has this conversation open. */
    isShowing = (channelId: string): boolean => {
        const selected = this.service.getSelected();
        return (['dms', 'channels'] as ListKind[]).some((kind) => {
            const viewId = this.views[kind];
            return Boolean(viewId && selected[kind] === channelId && PopoutManager.getWindow(viewId)?.browserWindow?.isFocused());
        });
    };

    private handleLoggedInChanged = (_serverId: string, loggedIn: boolean) => {
        if (loggedIn) {
            this.service.start();
        } else {
            this.closePanel(true);
            this.service.stop();
        }
    };

    // The server ended the session behind the application's back. Treated like a sign-out: the
    // list windows close, the state is cleared and the main window shows the login page.
    private handleSessionEnded = () => {
        const serverId = ServerManager.getCurrentServerId();
        if (!serverId) {
            return;
        }
        log.info('the session ended on the server');
        ServerManager.setLoggedIn(serverId, false);
        this.host?.reload();
    };

    private handleViewRemoved = (viewId: string) => {
        delete this.furnish[viewId];
        for (const kind of ['dms', 'channels'] as ListKind[]) {
            if (this.views[kind] === viewId) {
                delete this.views[kind];
                delete this.pendingPath[kind];
                delete this.wantedPath[kind];
                this.service.setSelected(kind, null);
            }
        }

        // The last window of the application was just closed: with the main window already
        // closed and no tray icon to come back from, nothing is left to keep running for.
        const main = MainWindow.get();
        if (!Object.keys(this.views).length && main && !main.isVisible() && !main.isMinimized() && !Config.minimizeToTray && !global.willAppQuit) {
            app.quit();
        }
    };

    private broadcast = (state: BoostedState) => {
        const targets = [MainWindow.get()?.webContents];
        for (const viewId of Object.values(this.views)) {
            targets.push(PopoutManager.getWindow(viewId)?.browserWindow?.webContents);
        }
        for (const target of targets) {
            if (target && !target.isDestroyed()) {
                target.send(BOOSTED_STATE, state);
            }
        }
    };

    // ---- panels of the web app shown inside the main window --------------------

    private panel?: {kind: PanelKind; css?: string; timer: NodeJS.Timeout; misses: number};

    /**
     * Shows the web app's own account menu or settings dialog inside the main window's settings,
     * in the rectangle the page reserved for it. The background server view is placed there with
     * everything but its dialogs and menus hidden, and goes back to the background when the
     * dialog or menu is closed.
     */
    showPanel = async (kind: unknown, rect: unknown): Promise<boolean> => {
        if (kind !== 'profile' && kind !== 'settings') {
            await this.closePanel(false);
            return true;
        }
        const r = rect as Electron.Rectangle;
        if (!r || ![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0 && n < 100000)) {
            throw new Error('Invalid rectangle');
        }
        const bounds = {x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)};

        // The background view may have been given up while a list window does its work: it is
        // made again for the panel, and given up again some time after the panel was closed.
        clearTimeout(this.releaseTimer);
        const view = await this.host?.ensure();
        const contents = view?.getWebContentsView().webContents;
        IdleFreezer.wake(contents);
        if (!contents || !this.host?.setEmbedded(bounds)) {
            throw new Error('Sign in first');
        }
        if (this.panel?.kind === kind) {
            return true; // only the rectangle changed
        }
        if (this.panel) {
            clearInterval(this.panel.timer);
            await contents.executeJavaScript(PANEL_DISMISS).catch(() => {});
        }
        const css = this.panel?.css ?? await contents.insertCSS(PANEL_CSS);

        // A view made for this panel a moment ago may not have drawn the control yet.
        let opened = false;
        /* eslint-disable no-await-in-loop -- one attempt after the other, by design */
        for (let attempt = 0; attempt < 15 && !opened && !contents.isDestroyed(); attempt++) {
            opened = Boolean(await contents.executeJavaScript(PANEL_OPEN[kind]).catch(() => false));
            if (!opened) {
                await new Promise((resolve) => setTimeout(resolve, 400));
            }
        }
        /* eslint-enable no-await-in-loop */
        if (!opened) {
            await contents.removeInsertedCSS(css).catch(() => {});
            this.host?.setEmbedded(undefined);
            throw new Error('This panel could not be opened');
        }
        const panel = {kind: kind as PanelKind,
            css,
            misses: 0,
            timer: setInterval(async () => {
                IdleFreezer.wake(contents); // a panel on screen is in use
                const open = await contents.executeJavaScript(PANEL_IS_OPEN).catch(() => false);
                panel.misses = open ? 0 : panel.misses + 1;
                if (panel.misses >= 2 && this.panel === panel) {
                    await this.closePanel(true);
                }
            }, 350)};
        this.panel = panel;
        return true;
    };

    private closePanel = async (notify: boolean) => {
        const panel = this.panel;
        this.panel = undefined;
        if (panel) {
            clearInterval(panel.timer);
            const contents = this.host?.getWebContentsView()?.getWebContentsView().webContents;
            IdleFreezer.wake(contents);
            if (contents && !contents.isDestroyed()) {
                await contents.executeJavaScript(PANEL_DISMISS).catch(() => {});
                if (panel.css) {
                    await contents.removeInsertedCSS(panel.css).catch(() => {});
                }
            }
        }
        this.host?.setEmbedded(undefined);
        if (notify) {
            MainWindow.get()?.webContents.send(BOOSTED_PANEL_CLOSED);
        }
        this.releaseBackgroundSoon();
    };

    // ---- the background view ----------------------------------------------------

    private releaseTimer?: NodeJS.Timeout;

    /**
     * With a list window open there are two or three Mattermost pages for one account: the
     * background view of the main window and one per list window. They hold the same data,
     * the same connection to the server's events and do the same work on every message. The
     * background view is only needed for what a list view does just as well (notifications,
     * unread counts, noticing the end of the session), so it is given up while a list view is
     * there, and comes back when the last list window closes or Main needs a panel of the web
     * app. Set MM_BOOSTED_KEEP_BACKGROUND_VIEW=1 to keep it always, for comparison.
     */
    private releaseBackgroundSoon = () => {
        clearTimeout(this.releaseTimer);
        if (KEEP_BACKGROUND) {
            return;
        }
        this.releaseTimer = setTimeout(() => {
            if (!this.panel && this.service.isRunning) {
                this.host?.release();
            }
        }, RELEASE_BACKGROUND_AFTER_MS);
        this.releaseTimer.unref?.();
    };

    /**
     * Searches messages from a list window, in every conversation or in the one it shows, with
     * the web app's own search: the results appear in the window's conversation view.
     */
    searchMessages = async (kind: unknown, rawTerms: unknown, scope: unknown): Promise<boolean> => {
        if ((kind !== 'dms' && kind !== 'channels') || typeof rawTerms !== 'string' || (scope !== 'all' && scope !== 'conversation')) {
            throw new Error('Invalid search');
        }
        const terms = rawTerms.trim().slice(0, 256);
        const viewId = this.views[kind];
        const view = viewId ? WebContentsManager.getView(viewId) : undefined;
        if (!terms || !view || !view.isReady()) {
            return false;
        }
        let query = terms;
        if (scope === 'conversation') {
            const where = this.service.conversationSearchTerm(this.service.getSelected()[kind]);
            if (!where) {
                throw new Error('No conversation is open');
            }
            query = `${where} ${terms}`;
        }
        return Boolean(await view.getWebContentsView().webContents.executeJavaScript(searchScript(query), true));
    };

    /**
     * Opens, in a list window's conversation view, the web app's dialog that starts a
     * conversation: a message to one or several people, a new channel, or the channels to join.
     * The web app's keyboard shortcut is tried first where there is one (it does not depend on
     * how the web app names its buttons), then its "add" menu.
     */
    newConversation = async (kind: unknown, what: unknown): Promise<boolean> => {
        if ((kind !== 'dms' && kind !== 'channels') || (what !== 'message' && what !== 'channel' && what !== 'browse')) {
            throw new Error('Invalid request');
        }
        const viewId = this.views[kind];
        const view = viewId ? WebContentsManager.getView(viewId) : undefined;
        if (!view || !view.isReady()) {
            throw new Error('The conversation view is not ready');
        }
        const contents = view.getWebContentsView().webContents;
        IdleFreezer.wake(contents);
        const isOpen = () => contents.executeJavaScript(DIALOG_IS_OPEN, true).then(Boolean).catch(() => false);
        const opened = async (withinMs: number) => {
            /* eslint-disable no-await-in-loop -- one look after the other, by design */
            for (let waited = 0; waited < withinMs; waited += 100) {
                if (await isOpen()) {
                    return true;
                }
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            /* eslint-enable no-await-in-loop */
            return false;
        };
        if (await isOpen()) {
            return true; // a dialog is there already: nothing is opened over it
        }
        const key = SHORTCUT[what as NewConversation];
        if (key) {
            contents.focus();
            contents.sendInputEvent({type: 'keyDown', keyCode: key, modifiers: ['control', 'shift']});
            contents.sendInputEvent({type: 'keyUp', keyCode: key, modifiers: ['control', 'shift']});
            if (await opened(1500)) {
                return true;
            }
        }
        let chosen = Boolean(await contents.executeJavaScript(addMenuScript(what as NewConversation), true).catch(() => false));
        if (!chosen && what === 'channel') {
            // The list of channels to join has a button to create one
            chosen = Boolean(await contents.executeJavaScript(addMenuScript('browse'), true).catch(() => false));
        }
        log.info('a dialog to start a conversation was asked for', {window: kind, what, opened: chosen});
        if (!chosen) {
            throw new Error('The web app offers no such dialog here');
        }
        return opened(3000);
    };

    /** Opens the window of that kind, or focuses it when it exists. Never creates a second one. */
    openWindow = (kind: BoostedWindowKind, path?: string): boolean => {
        if (kind === 'main') {
            MainWindow.show();
            return true;
        }
        if (kind !== 'dms' && kind !== 'channels') {
            throw new Error('Unknown window');
        }
        const server = ServerManager.getCurrentServer();
        if (!server?.isLoggedIn) {
            MainWindow.show();
            throw new Error('Sign in first');
        }
        const existingId = this.views[kind];
        const existing = existingId ? PopoutManager.getWindow(existingId)?.browserWindow : undefined;
        if (existingId && !existing && ViewManager.getView(existingId)) {
            if (path) {
                this.wantedPath[kind] = path; // the window is being made: it goes there once it exists
            }
            return true;
        }
        if (existingId && existing && !existing.isDestroyed()) {
            if (existing.isMinimized()) {
                existing.restore();
            }
            existing.show();
            existing.focus();
            if (path) {
                this.navigate(kind, existingId, path);
            }
            return true;
        }

        // Start on the first conversation of the list unless a destination was given.
        const state = this.service.getState();
        const first = (kind === 'dms' ? state.dms : state.channels)[0];
        if (!path && first) {
            this.service.setSelected(kind, first.channelId);
        }
        const view = ViewManager.createView(server, ViewType.WINDOW, path ?? first?.path, undefined, undefined, kind);
        if (!view) {
            throw new Error('The window could not be opened');
        }
        this.views[kind] = view.id;
        this.homePath[kind] = path ?? first?.path;
        this.sentBack[kind] = [];
        const viewId = view.id;

        // The window's Mattermost view is made a moment later (see PopoutManager): what is
        // attached to it waits for that.
        this.furnish[viewId] = () => {
            const made = WebContentsManager.getView(viewId);
            made?.once(LOADSCREEN_END, this.releaseBackgroundSoon);
            const contents = made?.getWebContentsView().webContents;
            contents?.on('input-event', (_event: unknown, input: {type: string}) => {
                if (input.type === 'mouseDown' || input.type === 'keyDown' || input.type === 'rawKeyDown') {
                    this.lastInput[kind] = Date.now();
                }
            });
            contents?.on('did-navigate-in-page', (_event: unknown, url: string) => this.keepInItsWindow(kind, viewId, url));
            const wanted = this.wantedPath[kind];
            delete this.wantedPath[kind];
            if (wanted) {
                this.navigate(kind, viewId, wanted);
            }
        };
        if (WebContentsManager.getView(viewId)) {
            this.furnish[viewId]();
            delete this.furnish[viewId];
        }
        return true;
    };

    // The last conversation of its own kind each window showed, when the user last acted in each
    // window, and when each window was last sent back.
    private homePath: Partial<Record<ListKind, string>> = {};
    private lastInput: Partial<Record<ListKind, number>> = {};
    private sentBack: Partial<Record<ListKind, number[]>> = {};

    // Direct conversations belong to the Direct messages window and channels to the Channels
    // window. A window can still arrive at a conversation of the other kind: the user clicks a
    // name in a message or uses the channel switcher, or the web app falls back to the
    // conversation last viewed, which the other window may have set. The window goes back to
    // what it showed; and when the user asked for it, the conversation opens in its own window.
    private keepInItsWindow = (kind: ListKind, viewId: string, url: string) => {
        if (this.views[kind] !== viewId) {
            return;
        }
        let pathname: string;
        try {
            pathname = decodeURIComponent(new URL(url).pathname);
        } catch {
            return;
        }
        const parts = pathname.split('/');
        const shown: ListKind | null = listOfPath(pathname);
        if (!shown) {
            return; // a permalink, a thread, a system page: it settles on a conversation next
        }
        if (shown === kind) {
            this.homePath[kind] = parts.slice(0, 4).join('/'); // the conversation, without a message id
            return;
        }

        // Never argue with the web app: at most two attempts in ten seconds. The first goes back
        // to the last conversation, the second to the first of the list, then it is left alone.
        const now = Date.now();
        const recent = (this.sentBack[kind] ?? []).filter((t) => now - t < 10000);
        if (recent.length >= 2) {
            if (recent.length === 2) {
                log.warn('a window keeps leaving its kind of conversation; left as it is', {window: kind});
                this.sentBack[kind] = [...recent, now];
            }
            return;
        }
        this.sentBack[kind] = [...recent, now];
        const state = this.service.getState();
        const first = (kind === 'dms' ? state.dms : state.channels)[0]?.path;
        const back = recent.length === 0 ? (this.homePath[kind] ?? first) : first;
        if (back) {
            this.navigate(kind, viewId, back);
        }

        const byUser = now - (this.lastInput[kind] ?? 0) < 3000;
        log.info('a window left its kind of conversation', {window: kind, byUser});
        if (!byUser) {
            return;
        }
        const channelId = this.service.channelIdForPath(parts.slice(0, 4).join('/'));
        if (channelId) {
            this.service.setSelected(shown, channelId);
        }
        try {
            this.openWindow(shown, pathname);
        } catch (error) {
            log.warn('could not open the other window', {message: (error as Error).message});
        }
    };

    // Sends a window to a destination. A window that is still loading cannot navigate yet: the
    // latest destination is kept and delivered when its view is ready.
    private pendingPath: Partial<Record<ListKind, string>> = {};

    private navigate = (kind: ListKind, viewId: string, path: string) => {
        const view = WebContentsManager.getView(viewId);
        if (!view) {
            return;
        }
        if (view.isReady()) {
            view.sendToRenderer(BROWSER_HISTORY_PUSH, path);
            return;
        }
        const waiting = kind in this.pendingPath;
        this.pendingPath[kind] = path;
        if (!waiting) {
            view.once(LOADSCREEN_END, () => {
                const latest = this.pendingPath[kind];
                delete this.pendingPath[kind];
                if (latest && this.views[kind] === viewId) {
                    WebContentsManager.getView(viewId)?.sendToRenderer(BROWSER_HISTORY_PUSH, latest);
                }
            });
        }
    };

    /**
     * Shows a message or a conversation in the window it belongs to. The destination may lie
     * outside that window's list: the list is left as it is.
     */
    openLink = async (request: {postId?: string; channelId?: string; userId?: string}): Promise<boolean> => {
        const target = await this.service.resolveTarget(request ?? {});
        log.info('opening a link', {window: target.kind, message: Boolean(request?.postId)});
        this.service.setSelected(target.kind, target.channelId);
        return this.openWindow(target.kind, target.path);
    };

    /**
     * Shows a page of the server, given by its path, in the window it belongs to: a direct
     * conversation in Direct messages, a message in the window of its conversation, anything
     * else in Channels.
     */
    openPath = async (path: string): Promise<boolean> => {
        let parts: string[];
        try {
            parts = decodeURIComponent(path.split(/[?#]/)[0]).split('/');
        } catch {
            throw new Error('Invalid link');
        }
        if (parts[2] === 'pl' && parts[3]) {
            return this.openLink({postId: parts[3]});
        }
        const kind: ListKind = listOfPath(parts.join('/')) ?? 'channels';
        const channelId = this.service.channelIdForPath(parts.slice(0, 4).join('/'));
        if (channelId) {
            this.service.setSelected(kind, channelId);
        }
        return this.openWindow(kind, path);
    };
}

const boostedWindows = new BoostedWindows();
export default boostedWindows;
