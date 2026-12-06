// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {app, BrowserWindow, ipcMain} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import ModalManager from 'app/mainWindow/modals/modalManager';
import type {MattermostWebContentsView} from 'app/views/MattermostWebContentsView';
import WebContentsManager from 'app/views/webContentsManager';
import {
    VIEW_CREATED,
    VIEW_REMOVED,
    MAIN_WINDOW_RESIZED,
    MAIN_WINDOW_FOCUSED,
    LOADSCREEN_END,
    LOAD_FAILED,
    MAIN_VIEW_CHANGED,
    GET_MAIN_VIEW,
    VIEW_TITLE_UPDATED,
    SERVER_LOGGED_IN_CHANGED,
    RELOAD_VIEW,
    OPEN_APP_MENU,
    CLOSE_DOWNLOADS_DROPDOWN,
    CLEAR_CACHE_AND_RELOAD,
    UPDATE_TARGET_URL,
} from 'common/communication';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';
import {getAdjustedWindowBoundaries, getWindowBoundaries} from 'main/utils';

const log = new Logger('MainView');

/**
 * The server view of the main window. There is one, created with the server.
 *
 * Signed out, it is shown in the window so the user can log in. Signed in, the window shows the
 * page of its own renderer (dashboard, profile, settings) and the view goes on in the
 * background: it delivers notifications and unread counts, and the web app's own dialogs are
 * borrowed from it (see setEmbedded).
 */
export class MainView {
    private attached = false;
    private embedded = false;
    private removeListeners?: () => void;

    constructor() {
        MainWindow.on(MAIN_WINDOW_RESIZED, this.handleWindowResized);
        MainWindow.on(MAIN_WINDOW_FOCUSED, this.focus);

        ipcMain.on(CLOSE_DOWNLOADS_DROPDOWN, this.focus);
        ipcMain.on(OPEN_APP_MENU, this.focus);
        ipcMain.handle(GET_MAIN_VIEW, () => this.get()?.toUniqueView());
        ipcMain.on(CLEAR_CACHE_AND_RELOAD, this.handleClearCacheAndReload);

        ViewManager.on(VIEW_CREATED, this.handleViewCreated);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);
        ViewManager.on(VIEW_TITLE_UPDATED, this.handleViewTitleUpdated);

        ServerManager.on(SERVER_LOGGED_IN_CHANGED, this.handleServerLoggedInChanged);
    }

    /** The view, as the view manager knows it. */
    get = () => {
        return ViewManager.getMainView();
    };

    /** The view's web contents. */
    getWebContentsView = (): MattermostWebContentsView | undefined => {
        const view = this.get();
        return view ? WebContentsManager.getView(view.id) : undefined;
    };

    /** Gives the keyboard to what the main window shows: a dialog, its own page or the view. */
    focus = () => {
        log.debug('focus');

        if (ModalManager.isModalDisplayed()) {
            ModalManager.focusCurrentModal();
            return;
        }

        const view = this.getWebContentsView();
        if (view && this.isCovered()) {
            this.focusMainPage();
            return;
        }
        view?.focus();
    };

    reload = () => {
        const view = this.getWebContentsView();
        view?.reload(view.currentURL);
    };

    /**
     * Puts the view where the main window needs it: in the window while signed out, in the
     * background while signed in. Called whenever one of the two may have changed.
     */
    show = () => {
        const mainWindow = MainWindow.get();
        if (!mainWindow) {
            log.warn('show: No main window found');
            return;
        }
        const view = this.getWebContentsView();
        if (!view) {
            return;
        }

        mainWindow.webContents.send(MAIN_VIEW_CHANGED, view.id);

        // In error state the view is not shown: the error screen is on the window instead
        if (view.isErrored()) {
            this.detach();
            MainWindow.window?.fadeLoadingScreen();
            log.verbose('show: the view is in error state, will not show');
            return;
        }

        this.embedded = false;
        if (this.isCovered()) {
            this.detach();
            MainWindow.window?.fadeLoadingScreen();
            if (!ModalManager.isModalDisplayed()) {
                this.focusMainPage();
            }
            return;
        }

        if (ModalManager.isModalDisplayed()) {
            mainWindow.contentView.addChildView(view.getWebContentsView(), 1);
        } else {
            mainWindow.contentView.addChildView(view.getWebContentsView());
        }
        view.focus();
        view.getWebContentsView().setBounds(getWindowBoundaries(mainWindow));
        this.attached = true;

        if (view.needsLoadingScreen()) {
            MainWindow.window?.showLoadingScreen(() => ModalManager.isModalDisplayed());
        }
    };

    /**
     * Shows the background view inside the main page, in the given rectangle, so that a panel
     * of the web app (its settings, its account menu) can be used from there. Without a
     * rectangle the view goes back to the background.
     */
    setEmbedded = (rect?: Electron.Rectangle): boolean => {
        const mainWindow = MainWindow.get();
        const view = this.getWebContentsView();
        if (!mainWindow || !view || !this.isCovered()) {
            this.embedded = false;
            return false;
        }
        if (rect) {
            this.embedded = true;
            mainWindow.contentView.addChildView(view.getWebContentsView());
            view.getWebContentsView().setBounds(rect);
            this.attached = true;
            view.focus();
        } else if (this.embedded) {
            this.embedded = false;
            this.detach();
            this.focusMainPage();
        }
        return true;
    };

    // Gives the keyboard to the main page, but only inside a window the user is already in:
    // asking for focus from the background would pull the main window over the one in use.
    private focusMainPage = () => {
        const mainWindow = MainWindow.get();
        if (mainWindow?.isFocused()) {
            mainWindow.webContents.focus();
        }
    };

    // Signed in, the main window's own page covers the place of the view.
    private isCovered = () => Boolean(ServerManager.getCurrentServer()?.isLoggedIn);

    private isMainView = (viewId: string) => ViewManager.isMainView(viewId);

    private detach = () => {
        const mainWindow = MainWindow.get();
        if (!mainWindow) {
            log.warn('detach: No main window found');
            return;
        }
        if (this.attached) {
            const view = this.getWebContentsView();
            if (view) {
                mainWindow.contentView.removeChildView(view.getWebContentsView());
            }
            this.attached = false;
        }
    };

    private handleViewCreated = (viewId: string) => {
        if (!this.isMainView(viewId)) {
            return;
        }
        const view = ViewManager.getView(viewId);
        const mainWindow = MainWindow.window;
        if (!view || !mainWindow) {
            log.error('handleViewCreated: No main window found');
            return;
        }

        const webContentsView = WebContentsManager.createView(view, mainWindow);
        webContentsView.on(LOADSCREEN_END, this.finishLoading);
        webContentsView.on(LOAD_FAILED, this.failLoading);
        webContentsView.on(RELOAD_VIEW, this.onReloadView);
        webContentsView.on(UPDATE_TARGET_URL, this.onUpdateTargetURL);

        // @ts-expect-error: The type is wrong on Electrons side
        webContentsView.getWebContentsView().webContents.on('before-input-event', mainWindow.handleAltKeyPressed);

        this.removeListeners = () => {
            webContentsView.off(LOADSCREEN_END, this.finishLoading);
            webContentsView.off(LOAD_FAILED, this.failLoading);
            webContentsView.off(RELOAD_VIEW, this.onReloadView);
            webContentsView.off(UPDATE_TARGET_URL, this.onUpdateTargetURL);

            // @ts-expect-error: The type is wrong on Electrons side
            webContentsView.getWebContentsView().webContents.off('before-input-event', mainWindow.handleAltKeyPressed);
        };

        this.attached = false;
        this.embedded = false;
        this.show();
        this.updateMainWindowTitle();
    };

    // The view manager has already forgotten the view: whether it was the main one is told by
    // whether a main view is left.
    private handleViewRemoved = (viewId: string) => {
        if (!ViewManager.getMainView() && this.removeListeners) {
            this.removeListeners();
            this.removeListeners = undefined;
            this.attached = false;
            this.embedded = false;
            MainWindow.get()?.webContents.send(MAIN_VIEW_CHANGED, undefined);
        }
        WebContentsManager.removeView(viewId);
    };

    private handleViewTitleUpdated = (viewId: string) => {
        if (this.isMainView(viewId)) {
            this.updateMainWindowTitle();
        }
    };

    private handleWindowResized = (newBounds: Electron.Rectangle) => {
        log.silly('handleWindowResized', {newBounds});

        const view = this.getWebContentsView();
        if (view && view.currentURL && !this.embedded) {
            view.setBounds(getAdjustedWindowBoundaries(newBounds.width, newBounds.height));
        }
    };

    // Show the login page again after a logout, and the main window's own page after a login.
    private handleServerLoggedInChanged = (serverId: string, loggedIn: boolean) => {
        log.debug('handleServerLoggedInChanged', serverId, loggedIn);

        this.show();
        this.updateMainWindowTitle();
    };

    private finishLoading = (viewId: string) => {
        ViewManager.getViewLog(viewId, 'MainView').debug('finishLoading');

        MainWindow.window?.fadeLoadingScreen();
    };

    private failLoading = (viewId: string) => {
        ViewManager.getViewLog(viewId, 'MainView').debug('failLoading');

        this.detach();
        MainWindow.window?.fadeLoadingScreen();
    };

    // For reloading a view that failed to load
    private onReloadView = () => {
        if (!this.attached) {
            this.show();
            return;
        }

        MainWindow.window?.showLoadingScreen(() => ModalManager.isModalDisplayed());
    };

    private onUpdateTargetURL = (url: string) => {
        MainWindow.window?.showURLView(url);
    };

    private handleClearCacheAndReload = () => {
        if (BrowserWindow.getFocusedWindow()?.id !== MainWindow.get()?.id) {
            return;
        }
        const viewId = this.get()?.id;
        if (viewId) {
            WebContentsManager.clearCacheAndReloadView(viewId);
        }
    };

    private updateMainWindowTitle = () => {
        const view = this.get();
        const server = ServerManager.getCurrentServer();
        if (!view || !server) {
            return;
        }
        const title = `${ViewManager.getViewTitle(view.id)}${server.isLoggedIn ? ` - ${server.name}` : ''} - ${app.name}`;
        MainWindow.get()?.setTitle(title);
    };
}

const mainView = new MainView();
export default mainView;
