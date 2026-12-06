// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainEvent, IpcMainInvokeEvent} from 'electron';
import {ipcMain} from 'electron';
import Joi from 'joi';

import MainWindow from 'app/mainWindow/mainWindow';
import MessageModal from 'app/mainWindow/modals/messageModal';
import ModalManager from 'app/mainWindow/modals/modalManager';
import WebContentsManager from 'app/views/webContentsManager';
import {BROWSER_HISTORY_PUSH, HISTORY, LOAD_FAILED, LOAD_SUCCESS, REQUEST_BROWSER_HISTORY_STATUS} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {getFormattedPathName, isMagicLinkUrl, parseURL} from 'common/utils/url';
import Utils from 'common/utils/util';
import {ipcValidate} from 'common/Validator';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {handleWelcomeScreenModal} from 'main/app/intercom';
import {localizeMessage} from 'main/i18nManager';

import CallsWidgetWindow from './callsWidgetWindow';
import PopoutManager from './windows/popoutManager';

const log = new Logger('NavigationManager');

export class NavigationManager {
    private ready: boolean;
    private queuedDeepLink?: string | URL;

    constructor() {
        this.ready = false;

        ipcMain.handle(REQUEST_BROWSER_HISTORY_STATUS, this.handleRequestBrowserHistoryStatus);
        ipcMain.on(HISTORY, this.handleHistory);
        ipcMain.on(BROWSER_HISTORY_PUSH, ipcValidate(this.handleBrowserHistoryPush, [Joi.string().required()]));
    }

    // Signed in, links are shown in the list windows. Their owner is set at start-up because
    // importing it here would be circular.
    private openSignedIn?: (path: string) => Promise<unknown>;

    setSignedInOpener = (open: (path: string) => Promise<unknown>) => {
        this.openSignedIn = open;
    };

    init = () => {
        this.ready = true;
        if (this.queuedDeepLink) {
            this.openLink(this.queuedDeepLink);
            this.queuedDeepLink = undefined;
        }
    };

    /**
     * Opens a link to the server, whether it came from outside (a mattermost:// link) or from a
     * page of the application. Signed in, it goes to the window its conversation belongs to.
     * Signed out, the main window loads it, so that the login page leads to it.
     */
    openLink = (url: string | URL) => {
        if (!this.ready) {
            this.queuedDeepLink = url;
            return;
        }
        if (!url) {
            return;
        }

        const parsedURL = parseURL(url);
        if (!parsedURL) {
            log.warn(`Ignoring invalid URL: ${url}`);
            MessageModal.showErrorModal(
                localizeMessage('app.navigationManager.invalidLinkTitle', 'Invalid Link'),
                localizeMessage('app.navigationManager.invalidLinkDescription', 'The link you clicked appears to be malformed and cannot be opened. Please check the URL for errors before trying again.'),
            );
            return;
        }

        const server = ServerManager.lookupServerByURL(parsedURL, true);
        if (!server) {
            this.handleLinkToUnknownServer(parsedURL);
            return;
        }

        const urlWithSchema = `${server.url.origin}${parsedURL.pathname}${parsedURL.search}`;
        const formattedServerURL = `${server.url.origin}${getFormattedPathName(server.url.pathname)}`;
        const pathName = `/${urlWithSchema.replace(formattedServerURL, '')}`;

        if (server.isLoggedIn && this.openSignedIn && !isMagicLinkUrl(server.url, parsedURL)) {
            this.openSignedIn(pathName).catch((error) => {
                log.warn('could not open the link', {message: (error as Error).message});
            });
            return;
        }

        const view = ViewManager.getMainView();
        const webContentsView = view && WebContentsManager.getView(view.id);
        if (!webContentsView) {
            log.error('The main view is missing');
            return;
        }

        MainWindow.show();
        const serverVersion = ServerManager.getRemoteInfo(server.id)?.serverVersion;
        if (webContentsView.isReady() && serverVersion && Utils.isVersionGreaterThanOrEqualTo(serverVersion, '6.0.0')) {
            // When navigating to the magic link url, we are hitting a special route
            // in the server that is not handled by the react routers. Therefore,
            // we need to load the url directly instead of using the browser history push.
            if (isMagicLinkUrl(server.url, parsedURL)) {
                webContentsView.load(urlWithSchema);
            } else {
                webContentsView.sendToRenderer(BROWSER_HISTORY_PUSH, pathName);
            }
            this.deeplinkSuccess(webContentsView.id);
        } else {
            webContentsView.resetLoadingStatus();
            webContentsView.once(LOAD_SUCCESS, this.deeplinkSuccess);
            webContentsView.once(LOAD_FAILED, this.deeplinkFailed);
            webContentsView.load(urlWithSchema);
        }
    };

    // The application works with one server. A link to another one can only be followed when
    // no server is configured yet: it then starts the set-up with that address.
    private handleLinkToUnknownServer = (parsedURL: URL) => {
        if (ServerManager.hasServer()) {
            MessageModal.showErrorModal(
                localizeMessage('app.navigationManager.otherServerTitle', 'Link to another server'),
                localizeMessage('app.navigationManager.otherServerDescription', 'This link belongs to a server other than the one this application is connected to, so it couldn\'t be opened.'),
            );
        } else if (Config.enableServerManagement) {
            ModalManager.removeModal('welcomeScreen');
            handleWelcomeScreenModal(`${parsedURL.host}${parsedURL.pathname}${parsedURL.search}`);
        } else {
            MessageModal.showErrorModal(
                localizeMessage('app.navigationManager.serverManagementDisabledTitle', 'Unable to add server'),
                localizeMessage('app.navigationManager.serverManagementDisabledDescription', 'Your organization\'s settings don\'t allow adding new servers, so this link couldn\'t be opened. Contact your system administrator for more information.'),
            );
        }
    };

    openLinkInNewWindow = (url: string | URL) => {
        const parsedURL = parseURL(url);
        const server = parsedURL && ServerManager.lookupServerByURL(parsedURL, true);
        if (!parsedURL || !server) {
            return;
        }
        const formattedServerURL = `${server.url.origin}${getFormattedPathName(server.url.pathname)}`;
        const path = `/${`${server.url.origin}${parsedURL.pathname}${parsedURL.search}`.replace(formattedServerURL, '')}`;
        if (!ViewManager.createView(server, ViewType.WINDOW, path)) {
            this.showViewLimitReachedError();
        }
    };

    private showViewLimitReachedError = () => {
        MessageModal.showErrorModal(
            localizeMessage('app.navigationManager.viewLimitReached', 'View limit reached'),
            localizeMessage('app.navigationManager.viewLimitReached.description', 'You have reached the maximum number of open windows. Please close an existing window, or adjust the view limit in the Settings modal.'),
        );
    };

    private handleBrowserHistoryPush = (e: IpcMainEvent, pathName: string) => {
        log.debug('handleBrowserHistoryPush', {webContentsId: e.sender.id});

        const callsViewId = CallsWidgetWindow.isCallsWidget(e.sender.id) && CallsWidgetWindow.mainViewId;
        const sourceView = callsViewId ? WebContentsManager.getView(callsViewId) : WebContentsManager.getViewByWebContentsId(e.sender.id);
        if (!sourceView) {
            return;
        }

        const server = ServerManager.getServer(sourceView.serverId);
        if (!server) {
            return;
        }

        // Signed out, only the main view may navigate
        if (!server?.isLoggedIn && !ViewManager.isMainView(sourceView.id)) {
            return;
        }

        const shouldNavigateToParent = sourceView.parentViewId || callsViewId;
        const navigationView = shouldNavigateToParent && sourceView.parentViewId ? WebContentsManager.getView(sourceView.parentViewId) : sourceView;
        if (!navigationView) {
            return;
        }

        if (shouldNavigateToParent) {
            const view = ViewManager.getView(navigationView.id);
            switch (view?.type) {
            case ViewType.MAIN:
                if (!MainWindow.get()?.isFocused()) {
                    MainWindow.get()?.focus();
                }
                break;
            case ViewType.WINDOW:
                PopoutManager.getWindow(view.id)?.browserWindow?.show();
                break;
            }
        }

        navigationView.sendToRenderer(BROWSER_HISTORY_PUSH, pathName);
        navigationView.updateHistoryButton();
    };

    private handleRequestBrowserHistoryStatus = (e: IpcMainInvokeEvent) => {
        log.silly('handleRequestBrowserHistoryStatus', {webContentsId: e.sender.id});
        return WebContentsManager.getViewByWebContentsId(e.sender.id)?.getBrowserHistoryStatus();
    };

    private handleHistory = (event: IpcMainEvent, offset: number) => {
        WebContentsManager.getViewByWebContentsId(event.sender.id)?.goToOffset(offset);
    };

    private deeplinkSuccess = (viewId: string) => {
        ViewManager.getViewLog(viewId).debug('deeplinkSuccess');
        const view = WebContentsManager.getView(viewId);
        if (view) {
            view.removeListener(LOAD_FAILED, this.deeplinkFailed);
        }
    };

    private deeplinkFailed = (viewId: string, err: string, url: string) => {
        ViewManager.getViewLog(viewId).error(`failed to load deeplink ${url}`, err);
        const view = WebContentsManager.getView(viewId);
        if (view) {
            view.removeListener(LOAD_SUCCESS, this.deeplinkSuccess);
        }
    };
}

const navigationManager = new NavigationManager();
export default navigationManager;
