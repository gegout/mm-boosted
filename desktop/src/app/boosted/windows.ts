// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainInvokeEvent} from 'electron';
import {app, ipcMain} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import WebContentsManager from 'app/views/webContentsManager';
import PopoutManager from 'app/windows/popoutManager';
import type {BoostedState, BoostedWindowKind, Result} from 'common/boosted/types';
import {
    BOOSTED_GET_PROFILE,
    BOOSTED_GET_STATE,
    BOOSTED_OPEN_LINK,
    BOOSTED_OPEN_WINDOW,
    BOOSTED_REFRESH,
    BOOSTED_SAVE_PROFILE,
    BOOSTED_SAVE_SETTINGS,
    BOOSTED_SET_ENDPOINT_KEY,
    BOOSTED_STATE,
    BOOSTED_TEST_ENDPOINT,
    BROWSER_HISTORY_PUSH,
    SERVER_LOGGED_IN_CHANGED,
    VIEW_REMOVED,
} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {BoostedService} from 'main/boosted/service';
import settingsStore from 'main/boosted/settingsStore';

const log = new Logger('BoostedWindows');

type ListKind = Exclude<BoostedWindowKind, 'main'>;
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
            const id = ServerManager.getCurrentServerId();
            const server = id ? ServerManager.getServer(id) : undefined;
            return server ? {url: server.url, name: server.name} : undefined;
        });
    }

    init = () => {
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
        handle(BOOSTED_OPEN_LINK, (request: {postId?: string; channelId?: string}) => this.openLink(request));
        handle(BOOSTED_GET_PROFILE, () => this.service.getProfile());
        handle(BOOSTED_SAVE_PROFILE, (patch: unknown) => this.service.saveProfile(patch));
        handle(BOOSTED_SAVE_SETTINGS, (settings: unknown) => {
            settingsStore.set(settings);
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
        handle(BOOSTED_REFRESH, () => this.service.scheduleSync(0));

        MainWindow.hasCompanionWindows = () => Object.values(this.views).some((viewId) => {
            const win = PopoutManager.getWindow(viewId)?.browserWindow;
            return Boolean(win && !win.isDestroyed());
        });
        this.service.on('state', this.broadcast);
        ServerManager.on(SERVER_LOGGED_IN_CHANGED, this.handleLoggedInChanged);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);

        const current = ServerManager.getCurrentServerId();
        if (current && ServerManager.getServer(current)?.isLoggedIn) {
            this.service.start();
        }
    };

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

    private handleLoggedInChanged = (serverId: string, loggedIn: boolean) => {
        if (serverId !== ServerManager.getCurrentServerId()) {
            return;
        }
        if (loggedIn) {
            this.service.start();
        } else {
            this.service.stop();
        }
    };

    private handleViewRemoved = (viewId: string) => {
        for (const kind of ['dms', 'channels'] as ListKind[]) {
            if (this.views[kind] === viewId) {
                delete this.views[kind];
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

    /** Opens the window of that kind, or focuses it when it exists. Never creates a second one. */
    openWindow = (kind: BoostedWindowKind, path?: string): boolean => {
        if (kind === 'main') {
            MainWindow.show();
            return true;
        }
        if (kind !== 'dms' && kind !== 'channels') {
            throw new Error('Unknown window');
        }
        const serverId = ServerManager.getCurrentServerId();
        const server = serverId ? ServerManager.getServer(serverId) : undefined;
        if (!server?.isLoggedIn) {
            MainWindow.show();
            throw new Error('Sign in first');
        }
        const existingId = this.views[kind];
        const existing = existingId ? PopoutManager.getWindow(existingId)?.browserWindow : undefined;
        if (existingId && existing && !existing.isDestroyed()) {
            if (existing.isMinimized()) {
                existing.restore();
            }
            existing.show();
            existing.focus();
            if (path) {
                WebContentsManager.getView(existingId)?.sendToRenderer(BROWSER_HISTORY_PUSH, path);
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
        return true;
    };

    /**
     * Shows a message or a conversation in the window it belongs to. The destination may lie
     * outside that window's list: the list is left as it is.
     */
    openLink = async (request: {postId?: string; channelId?: string}): Promise<boolean> => {
        const target = await this.service.resolveTarget(request ?? {});
        this.service.setSelected(target.kind, target.channelId);
        return this.openWindow(target.kind, target.path);
    };
}

const boostedWindows = new BoostedWindows();
export default boostedWindows;
