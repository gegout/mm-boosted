// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainEvent, IpcMainInvokeEvent, WebContentsView} from 'electron';
import {app, ipcMain} from 'electron';
import Joi from 'joi';

import type {PopoutViewProps} from '@mattermost/desktop-api';

import {SIDEBAR_CSS, SIDEBAR_SCRIPT, SIDEBAR_STOP_SCRIPT} from 'app/boosted/sidebarHider';
import CallsWidgetWindow from 'app/callsWidgetWindow';
import MainWindow from 'app/mainWindow/mainWindow';
import MenuManager from 'app/menus';
import {createSetNativeTitleBar} from 'app/popoutMenu';
import {discardOpenedPage, openInternalWindow} from 'app/views/internalView';
import type {MattermostWebContentsView} from 'app/views/MattermostWebContentsView';
import WebContentsManager from 'app/views/webContentsManager';
import BaseWindow from 'app/windows/baseWindow';
import {
    CLEAR_CACHE_AND_RELOAD,
    CREATE_NEW_WINDOW,
    LOAD_FAILED,
    LOADSCREEN_END,
    CAN_POPOUT,
    OPEN_POPOUT,
    RELOAD_VIEW,
    SERVER_LOGGED_IN_CHANGED,
    UPDATE_POPOUT_TITLE,
    VIEW_CREATED,
    VIEW_REMOVED,
    VIEW_TITLE_UPDATED,
    CAN_USE_POPOUT_OPTION,
    SEND_TO_PARENT,
    MESSAGE_FROM_PARENT,
    SEND_TO_POPOUT,
    MESSAGE_FROM_POPOUT,
    POPOUT_CLOSED,
    UPDATE_TARGET_URL,
    WINDOW_CLOSE,
    UPDATE_POPOUT_TITLE_TEMPLATE,
} from 'common/communication';
import Config from 'common/config';
import {POPOUT_RATE_LIMIT} from 'common/constants';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {BOOSTED_LIST_WIDTH, DEFAULT_RHS_WINDOW_WIDTH, TAB_BAR_HEIGHT} from 'common/utils/constants';
import {ipcValidate, popoutViewPropsSchema} from 'common/Validator';
import type {MattermostView} from 'common/views/MattermostView';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import performanceMonitor from 'main/performanceMonitor';
import ThemeManager from 'main/themeManager';
import {getWindowBoundaries} from 'main/utils';

const log = new Logger('PopoutManager');

// The list windows show conversations only: the web app's sidebars are replaced by the window's
// own list, and its account menu and settings live in the main window,
// and the product menu (Playbooks, Integrations, ...) has no place in them.
const BOOSTED_CLOSE_PLUGIN_PANEL = "(() => { const rhs = document.getElementById('sidebar-right'); if (rhs && rhs.querySelector('[id^=\"playbooks-rhs\"]')) { const b = rhs.querySelector('button[aria-label=\"Close\"], #rhsCloseButton, .sidebar--right__close'); if (b) { b.click(); } } return true; })()";

const BOOSTED_EMBED_CSS = [
    SIDEBAR_CSS,
    '#CustomizeYourExperienceTour, #product_switch_menu, [class*="ProductMenu"], [class*="ProductBranding"] { display: none !important; }',

    // The bar carries the application's colours instead of the server theme's: the black of
    // the logo at the top left turning into its electric orange at the bottom right.
    ':root, body { --global-header-background: #14161B !important; --global-header-background-rgb: 20, 22, 27 !important; --global-header-text: #FFFFFF !important; --global-header-text-rgb: 255, 255, 255 !important; }',
    'body, .main-wrapper { background: #14161B !important; }',

    // The strip on the right holds shortcuts to server plugins (Playbooks and the like). It
    // stays as a plain band in the logo's orange, with nothing to click, and the Playbooks
    // panel is not shown.
    '#root > .app-bar { background: #FF6A00 !important; }',
    '#root > .app-bar > * { display: none !important; }',
    '#sidebar-right:has([id^="playbooks-rhs"]) { display: none !important; }',
    '#global-header { background: radial-gradient(130% 260% at 100% 100%, #FF6A00 0%, #C24E00 14%, #5A2606 34%, #1B1E25 58%, #14161B 100%) !important; }',
].join(' ');

// Without a native title bar, the web app's own bar (with its search) is the top bar of a list
// window, as the dashboard's bar is the top bar of the main window: it starts at the top edge,
// the window is moved by it, and the window's buttons sit at its right end. Recent mentions and
// saved messages give way to those buttons.
const BOOSTED_TOP_BAR_CSS = [
    '#global-header { -webkit-app-region: drag; padding-right: 150px !important; }',
    '#global-header button, #global-header a, #global-header input, #global-header [role="button"], #global-header [tabindex], #global-header .GlobalSearchNav, #global-header form { -webkit-app-region: no-drag; }',
    '#global-header [class*="rightControls"] { display: none !important; }',
].join(' ');

export class PopoutManager {
    private popoutWindows: Map<string, BaseWindow>;
    private popoutListeners: Map<string, () => void>;
    private popoutUndress: Map<string, () => void> = new Map();

    private debouncePopout: boolean;

    constructor() {
        this.popoutWindows = new Map();
        this.popoutListeners = new Map();
        this.debouncePopout = false;

        ipcMain.handle(CREATE_NEW_WINDOW, (event, serverId) => this.handleCreateNewWindow(serverId));
        ipcMain.handle(CAN_POPOUT, this.handleCanPopout);
        ipcMain.handle(OPEN_POPOUT, ipcValidate(
            this.handleOpenPopout,
            [Joi.string().required(), popoutViewPropsSchema.required()],
        ));
        ipcMain.handle(CAN_USE_POPOUT_OPTION, ipcValidate(this.handleCanUsePopoutOption, [Joi.string().required()]));
        ipcMain.on(WINDOW_CLOSE, this.handleWindowClose);
        ipcMain.on(SEND_TO_PARENT, ipcValidate(this.handleSendToParent, [Joi.string().required()]));
        ipcMain.on(SEND_TO_POPOUT, ipcValidate(
            this.handleSendToPopout,
            [Joi.string().required(), Joi.string().required()],
        ));
        ipcMain.on(CLEAR_CACHE_AND_RELOAD, this.handleClearCacheAndReload);
        ipcMain.on(UPDATE_POPOUT_TITLE_TEMPLATE, ipcValidate(
            this.handleUpdatePopoutTitleTemplate,
            [Joi.string().required()],
        ));

        ViewManager.on(VIEW_CREATED, this.handleViewCreated);
        ViewManager.on(VIEW_REMOVED, this.handleViewRemoved);
        ViewManager.on(VIEW_TITLE_UPDATED, this.handleViewUpdated);

        ServerManager.on(SERVER_LOGGED_IN_CHANGED, this.handleServerLoggedInChanged);
    }

    createNewWindow = (serverId: string) => {
        this.handleCreateNewWindow(serverId);
    };

    getWindow = (viewId: string) => {
        return this.popoutWindows.get(viewId);
    };

    getViewIdByWindowWebContentsId = (webContentsId: number) => {
        return [...this.popoutWindows.keys()].find((id) => this.popoutWindows.get(id)?.browserWindow?.webContents.id === webContentsId);
    };

    private handleViewCreated = (viewId: string) => {
        log.debug('handleViewCreated', {viewId});

        const view = ViewManager.getView(viewId);
        if (view && view.type === ViewType.WINDOW) {
            const furnish = (window: BaseWindow, adopted: boolean) => {
                const mattermostWebContentsView = WebContentsManager.createView(view, window);
                this.setupView(viewId, window, mattermostWebContentsView);

                if (mattermostWebContentsView.needsLoadingScreen()) {
                    window.showLoadingScreen();
                }

                this.startPopoutWindow(viewId, window, adopted);
                this.onViewFurnished?.(viewId);
            };
            if (!view.boostedKind) {
                furnish(this.createPopoutWindow(view), false);
                return;
            }

            // A list window's own page (the list) is opened by the main window's page, so
            // that it lives in that page's process instead of one of its own.
            openInternalWindow(MainWindow.get()?.webContents, `boosted.html?view=${view.boostedKind}`, (options) => {
                // The options carry the page that was opened (not in Electron's type for them)
                const page = options as Electron.BrowserWindowConstructorOptions & {webContents: Electron.WebContents};
                if (!ViewManager.getView(viewId)) {
                    // Asked to close before it existed. The page that was opened must still be
                    // given a window (one left without would get a window of its own from the
                    // browser, which nobody could close): a hidden one, destroyed at once.
                    return discardOpenedPage(page);
                }
                const window = this.createPopoutWindow(view, {webContents: page.webContents, webPreferences: page.webPreferences} as Electron.BrowserWindowConstructorOptions);
                furnish(window, true);
                return window.browserWindow.webContents;
            }).then((opened) => {
                // Closed again in the meantime, or made by the page: nothing more to do
                if (!opened && ViewManager.getView(viewId) && !this.popoutWindows.has(viewId)) {
                    furnish(this.createPopoutWindow(view), false);
                }
            });
        }
    };

    /** Called once a window's Mattermost view exists (a list window is made in two steps). */
    onViewFurnished?: (viewId: string) => void;

    private createPopoutWindow = (view: MattermostView, adopt: Electron.BrowserWindowConstructorOptions = {}) => {
        let options = {} as Electron.BrowserWindowConstructorOptions;
        const mainWindow = MainWindow.get();
        if (mainWindow) {
            options = {
                x: mainWindow.getPosition()[0] + TAB_BAR_HEIGHT,
                y: mainWindow.getPosition()[1] + TAB_BAR_HEIGHT,
            };
            if (view.props?.isRHS) {
                options.x = (mainWindow.getPosition()[0] + mainWindow.getSize()[0]) - DEFAULT_RHS_WINDOW_WIDTH;
                options.width = DEFAULT_RHS_WINDOW_WIDTH;
                options.height = mainWindow.getSize()[1] - TAB_BAR_HEIGHT;
            }
        }
        if (view.boostedKind) {
            options.width = 1180;
            options.height = 760;
            options.minWidth = 760;
        }
        const window = new BaseWindow({...options, ...adopt});
        performanceMonitor.registerView(`PopoutWindow-${view.id}`, window.browserWindow.webContents);
        window.registerThemeManager((webContents) => ThemeManager.registerPopoutView(webContents, view.id));
        this.popoutWindows.set(view.id, window);

        if (Config.useNativeTitleBar) {
            window.browserWindow.setAutoHideMenuBar(true);
        }

        return window;
    };

    private startPopoutWindow = (viewId: string, window: BaseWindow, adopted = false) => {
        window.browserWindow.webContents.once('did-finish-load', () => {
            if (!window.browserWindow || window.browserWindow.isDestroyed() || window.browserWindow.webContents.isDestroyed()) {
                return;
            }
            this.handleViewUpdated(viewId);
            window.browserWindow.show();
        });
        if (adopted) {
            return; // its page is already on its way: the main window's page opened it
        }
        const boostedKind = ViewManager.getView(viewId)?.boostedKind;
        const page = boostedKind ? `boosted.html?view=${boostedKind}` : 'popout.html';
        window.browserWindow.loadURL(`mattermost-desktop://renderer/${page}`).catch(
            (reason) => {
                log.error('failed to load', {reason});
            });
    };

    private setupView = (viewId: string, window: BaseWindow, mattermostWebContentsView: MattermostWebContentsView) => {
        const webContentsView = mattermostWebContentsView.getWebContentsView();

        const loadScreenEnd = () => window.fadeLoadingScreen();
        const loadFailed = this.onPopoutLoadFailed(window, webContentsView);
        const reloadView = () => {
            window.browserWindow.contentView.addChildView(mattermostWebContentsView.getWebContentsView());
            window.showLoadingScreen();
        };
        const focus = () => {
            mattermostWebContentsView.focus();

            // TODO: Would be better encapsulated in the MenuManager
            MenuManager.refreshMenu();
        };
        const updateTargetURL = (url: string) => window.showURLView(url);
        const boostedKind = ViewManager.getView(viewId)?.boostedKind;
        mattermostWebContentsView.leftInset = boostedKind ? BOOSTED_LIST_WIDTH : 0;
        mattermostWebContentsView.fromTop = Boolean(boostedKind) && !Config.useNativeTitleBar;
        const setBounds = this.setBounds(window, webContentsView, boostedKind ? BOOSTED_LIST_WIDTH : 0, Boolean(boostedKind));
        const close = this.onClosePopout(viewId);
        let undress = () => {};
        if (boostedKind) {
            // The window's own list replaces the web app's sidebars.
            let css: string | undefined;
            const dress = () => {
                webContentsView.webContents.insertCSS(Config.useNativeTitleBar ? BOOSTED_EMBED_CSS : `${BOOSTED_EMBED_CSS} ${BOOSTED_TOP_BAR_CSS}`).then((key) => {
                    css = key;
                }).catch(() => {});
                webContentsView.webContents.executeJavaScript(SIDEBAR_SCRIPT).catch(() => {});
            };
            webContentsView.webContents.on('dom-ready', dress);

            // A Playbooks panel left open in an earlier session would keep its space reserved
            // although it is hidden: close it once the page has settled.
            const settle = () => {
                setTimeout(() => {
                    // The window may have been closed in the meantime: its view is then gone.
                    const contents = webContentsView.webContents as Electron.WebContents | undefined;
                    if (contents && !contents.isDestroyed() && ViewManager.getView(viewId)?.boostedKind) {
                        contents.executeJavaScript(BOOSTED_CLOSE_PLUGIN_PANEL).catch(() => {});
                    }
                }, 4000);
            };
            webContentsView.webContents.on('did-finish-load', settle);

            // The view leaves its list window and lives on as the main view: what was put on
            // its page for the list window is taken off, now and for every later page.
            undress = () => {
                const contents = webContentsView.webContents as Electron.WebContents | undefined;
                if (!contents || contents.isDestroyed()) {
                    return;
                }
                contents.off('dom-ready', dress);
                contents.off('did-finish-load', settle);
                if (css) {
                    contents.removeInsertedCSS(css).catch(() => {});
                }
                contents.executeJavaScript(SIDEBAR_STOP_SCRIPT).catch(() => {});
            };
        }

        mattermostWebContentsView.on(LOADSCREEN_END, loadScreenEnd);
        mattermostWebContentsView.on(LOAD_FAILED, loadFailed);
        mattermostWebContentsView.on(RELOAD_VIEW, reloadView);
        mattermostWebContentsView.on(UPDATE_TARGET_URL, updateTargetURL);
        window.browserWindow.on('focus', focus);
        window.browserWindow.contentView.on('bounds-changed', setBounds);
        window.browserWindow.once('show', setBounds);
        window.browserWindow.once('close', close);

        const setNativeTitleBar = createSetNativeTitleBar(window.browserWindow, viewId);
        if (process.platform !== 'darwin') {
            if (Config.useNativeTitleBar) {
                // @ts-expect-error: The type is wrong on Electrons side
                webContentsView.webContents.on('before-input-event', setNativeTitleBar);
            } else {
                // @ts-expect-error: The type is wrong on Electrons side
                webContentsView.webContents.on('before-input-event', window.handleAltKeyPressed);
            }
        }

        this.popoutUndress.set(viewId, undress);
        this.popoutListeners.set(viewId, () => {
            mattermostWebContentsView.off(LOADSCREEN_END, loadScreenEnd);
            mattermostWebContentsView.off(LOAD_FAILED, loadFailed);
            mattermostWebContentsView.off(RELOAD_VIEW, reloadView);
            mattermostWebContentsView.off(UPDATE_TARGET_URL, updateTargetURL);
            window.browserWindow.off('focus', focus);
            window.browserWindow.contentView.off('bounds-changed', setBounds);
            window.browserWindow.off('show', setBounds);
            window.browserWindow.off('close', close);

            if (Config.useNativeTitleBar) {
                // @ts-expect-error: The type is wrong on Electrons side
                webContentsView.webContents.off('before-input-event', setNativeTitleBar);
            } else {
                // @ts-expect-error: The type is wrong on Electrons side
                webContentsView.webContents.off('before-input-event', window.handleAltKeyPressed);
            }
        });

        window.browserWindow.contentView.addChildView(mattermostWebContentsView.getWebContentsView());
    };

    private onClosePopout = (viewId: string) => {
        return () => {
            const view = ViewManager.getView(viewId);
            if (view?.parentViewId) {
                const parentView = WebContentsManager.getView(view.parentViewId);
                if (parentView) {
                    parentView.sendToRenderer(POPOUT_CLOSED, view.id);
                }
            }
            this.removeOrPromote(viewId, false);
        };
    };

    /**
     * Closes the window of a view on the application's own initiative (a menu entry, the page
     * asking for it): its window goes, and its view too unless it is the last one.
     */
    closeView = (viewId: string) => {
        const view = ViewManager.getView(viewId);
        if (view?.parentViewId) {
            WebContentsManager.getView(view.parentViewId)?.sendToRenderer(POPOUT_CLOSED, view.id);
        }
        this.removeOrPromote(viewId, true);
    };

    /**
     * A window's view goes away with its window, unless it is the last view the application
     * has: while list windows are open the main view is released, and the last list view to go
     * takes its place, page and all, so that notifications, unread counts and the session
     * state never lack a view (see ViewManager.getReportingView).
     */
    private removeOrPromote = (viewId: string, closeWindow: boolean) => {
        const view = ViewManager.getView(viewId);
        const window = this.popoutWindows.get(viewId);
        const webContentsView = WebContentsManager.getView(viewId);
        const last = view?.boostedKind && !ViewManager.getMainView() && !ViewManager.getViewsByServerId(view.serverId).some((v) => v.id !== viewId && v.boostedKind);
        if (!view || !window || !webContentsView || !last || global.willAppQuit || webContentsView.isDestroyed()) {
            ViewManager.removeView(viewId);
            return;
        }
        log.info('the last list view becomes the background view', {viewId});
        this.popoutListeners.get(viewId)?.();
        this.popoutListeners.delete(viewId);
        this.popoutUndress.get(viewId)?.();
        this.popoutUndress.delete(viewId);
        this.popoutWindows.delete(viewId);
        if (window.browserWindow && !window.browserWindow.isDestroyed()) {
            window.browserWindow.contentView.removeChildView(webContentsView.getWebContentsView());
            if (closeWindow) {
                window.browserWindow.close();
            }
        }
        ViewManager.promoteToMain(viewId);
    };

    private onPopoutLoadFailed = (window: BaseWindow, webContentsView: WebContentsView) => {
        return () => {
            window.browserWindow?.contentView.removeChildView(webContentsView);
            window.fadeLoadingScreen();
        };
    };

    private setBounds = (window: BaseWindow, webContentsView: WebContentsView, leftOffset = 0, fromTop = false) => {
        return () => {
            if (window.browserWindow) {
                // A list window's view reaches the top edge: the web app's bar is the window's bar
                const windowBounds = Config.useNativeTitleBar || fromTop ? {...window.browserWindow.getContentBounds(), y: 0, x: 0} : getWindowBoundaries(window.browserWindow);
                windowBounds.x += leftOffset;
                windowBounds.width = Math.max(0, windowBounds.width - leftOffset);
                webContentsView.setBounds(windowBounds);
            }
        };
    };

    private handleViewUpdated = (viewId: string) => {
        log.debug('handleViewUpdated', {viewId});

        const view = ViewManager.getView(viewId);
        if (view && view.type === ViewType.WINDOW) {
            const window = this.popoutWindows.get(viewId);
            if (window?.browserWindow && !window.browserWindow.isDestroyed() && !window.browserWindow.webContents.isDestroyed()) {
                const title = view.boostedKind ? `${view.boostedKind === 'dms' ? 'Direct messages' : 'Channels'} - ${app.name}` : ViewManager.getViewTitle(viewId);
                window.browserWindow.setTitle(title);
                window.browserWindow.webContents.send(UPDATE_POPOUT_TITLE, viewId, title);
            }
        }
    };

    private handleViewRemoved = (viewId: string) => {
        log.debug('handleViewRemoved', {viewId});

        const window = this.popoutWindows.get(viewId);
        if (window) {
            this.popoutListeners.get(viewId)?.();
            this.popoutListeners.delete(viewId);
            this.popoutUndress.delete(viewId);
            WebContentsManager.removeView(viewId);
            window.browserWindow?.close();
            this.popoutWindows.delete(viewId);
        }
    };

    private handleCreateNewWindow = (serverId: string) => {
        log.debug('handleCreateNewWindow', {serverId});

        const server = ServerManager.getServer(serverId);
        if (!server) {
            return undefined;
        }

        return ViewManager.createView(server, ViewType.WINDOW)?.id;
    };

    private handleServerLoggedInChanged = (serverId: string, loggedIn: boolean) => {
        log.debug('handleServerLoggedInChanged', serverId, loggedIn);

        if (!loggedIn) {
            // TODO: The flow I'd prefer is to disable each popout window
            // But that's not easily feasible yet, so for now we just remove them
            [...this.popoutWindows.keys()].forEach((viewId) => {
                if (ViewManager.getView(viewId)?.serverId === serverId) {
                    this.removeOrPromote(viewId, true);
                }
            });
        }
    };

    private handleCanPopout = () => {
        return !ViewManager.isViewLimitReached();
    };

    private handleOpenPopout = (event: IpcMainInvokeEvent, path: string, props: PopoutViewProps) => {
        log.debug('handleOpenPopout', path);

        if (this.debouncePopout) {
            return undefined;
        }

        const view = this.getSenderView(event);
        if (!view) {
            return undefined;
        }

        const server = ServerManager.getServer(view.serverId);
        if (!server) {
            return undefined;
        }

        const existingView = ViewManager.getViewsByServerId(view.serverId).
            find((v) => v.type === ViewType.WINDOW && v.initialPath === path);
        if (existingView) {
            const window = this.popoutWindows.get(existingView.id);
            if (window) {
                window.browserWindow.show();
            }
            return existingView.id;
        }

        this.debouncePopout = true;
        setTimeout(() => {
            this.debouncePopout = false;
        }, POPOUT_RATE_LIMIT);

        return ViewManager.createView(server, ViewType.WINDOW, path, view.id, props)?.id;
    };

    private handleCanUsePopoutOption = (_: IpcMainInvokeEvent, optionName: string) => {
        switch (optionName) {
        case 'titleTemplate':
        case 'isRHS':
            return true;
        default:
            return false;
        }
    };

    private handleSendToParent = (event: IpcMainEvent, channel: string, ...args: unknown[]) => {
        const webContentsView = WebContentsManager.getViewByWebContentsId(event.sender.id);
        if (!webContentsView) {
            log.warn('handleSendToParent: no webContentsView found', {webContentsId: event.sender.id});
            return;
        }
        const view = ViewManager.getView(webContentsView.id);
        if (!view?.parentViewId) {
            return;
        }
        const parentView = WebContentsManager.getView(view.parentViewId);
        if (!parentView) {
            log.warn('handleSendToParent: no parentView found', {parentViewId: view.parentViewId});
            return;
        }
        parentView.sendToRenderer(MESSAGE_FROM_POPOUT, view.id, channel, ...args);
    };

    private handleSendToPopout = (event: IpcMainEvent, id: string, channel: string, ...args: unknown[]) => {
        const senderView = this.getSenderView(event);
        const popout = ViewManager.getView(id);
        if (!senderView || popout?.type !== ViewType.WINDOW || popout.parentViewId !== senderView.id || popout.serverId !== senderView.serverId) {
            log.debug('handleSendToPopout: sender is not the parent of the popout', {id});
            return;
        }
        const view = WebContentsManager.getView(id);
        if (!view) {
            log.debug('handleSendToPopout: no view found', {id});
            return;
        }
        view.sendToRenderer(MESSAGE_FROM_PARENT, channel, ...args);
    };

    private getSenderView = (event: IpcMainEvent | IpcMainInvokeEvent) => {
        const callsViewId = CallsWidgetWindow.isCallsWidget(event.sender.id) && CallsWidgetWindow.mainViewId;
        return callsViewId ? WebContentsManager.getView(callsViewId) : WebContentsManager.getViewByWebContentsId(event.sender.id);
    };

    private handleWindowClose = (event: IpcMainEvent) => {
        const webContentsView = WebContentsManager.getViewByWebContentsId(event.sender.id);
        if (!webContentsView) {
            return;
        }

        const view = ViewManager.getView(webContentsView.id);
        if (!view || view.type !== ViewType.WINDOW) {
            return;
        }

        this.closeView(view.id);
    };

    private handleUpdatePopoutTitleTemplate = (event: IpcMainEvent, titleTemplate: string) => {
        if (typeof titleTemplate !== 'string') {
            return;
        }

        const webContentsView = WebContentsManager.getViewByWebContentsId(event.sender.id);
        if (!webContentsView) {
            return;
        }

        if (ViewManager.getView(webContentsView.id)?.type !== ViewType.WINDOW) {
            return;
        }

        ViewManager.updateViewTitleTemplate(webContentsView.id, titleTemplate);
    };

    private handleClearCacheAndReload = (event: IpcMainEvent) => {
        const viewId = this.getViewIdByWindowWebContentsId(event.sender.id);
        if (!viewId) {
            return;
        }
        WebContentsManager.clearCacheAndReloadView(viewId);
    };
}

const popoutManager = new PopoutManager();
export default popoutManager;
