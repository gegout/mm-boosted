// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {BrowserWindow, ipcMain} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import ModalManager from 'app/mainWindow/modals/modalManager';
import WebContentsManager from 'app/views/webContentsManager';
import {
    VIEW_CREATED,
    VIEW_REMOVED,
    VIEW_PROMOTED,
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
import ServerManager from 'common/servers/serverManager';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {getAdjustedWindowBoundaries, getWindowBoundaries} from 'main/utils';

import {MainView} from './mainView';

jest.mock('electron', () => {
    const EventEmitter = jest.requireActual('events');
    const mockIpcMain = new EventEmitter();
    mockIpcMain.handle = jest.fn();

    return {
        ipcMain: mockIpcMain,
        BrowserWindow: {
            getFocusedWindow: jest.fn(),
        },
        app: {
            name: 'Mattermost',
        },
    };
});

jest.mock('app/mainWindow/mainWindow', () => {
    const EventEmitter = jest.requireActual('events');
    const mockMainWindow = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockMainWindow.on(event, handler)),
        emit: jest.fn((event, ...args) => mockMainWindow.emit(event, ...args)),
        get: jest.fn(),
        window: {
            showLoadingScreen: jest.fn(),
            fadeLoadingScreen: jest.fn(),
            showURLView: jest.fn(),
            handleAltKeyPressed: jest.fn(),
        },
        mockMainWindow,
    };
});

jest.mock('app/mainWindow/modals/modalManager', () => ({
    isModalDisplayed: jest.fn(),
    focusCurrentModal: jest.fn(),
}));

jest.mock('app/views/webContentsManager', () => ({
    createView: jest.fn(),
    getView: jest.fn(),
    removeView: jest.fn(),
    clearCacheAndReloadView: jest.fn(),
}));

jest.mock('common/servers/serverManager', () => {
    const EventEmitter = jest.requireActual('events');
    const mockServerManager = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockServerManager.on(event, handler)),
        emit: jest.fn((event, ...args) => mockServerManager.emit(event, ...args)),
        getCurrentServer: jest.fn(),
        mockServerManager,
    };
});

jest.mock('common/views/viewManager', () => {
    const EventEmitter = jest.requireActual('events');
    const mockViewManager = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockViewManager.on(event, handler)),
        emit: jest.fn((event, ...args) => mockViewManager.emit(event, ...args)),
        getView: jest.fn(),
        getMainView: jest.fn(),
        getViewTitle: jest.fn(),
        isMainView: jest.fn(),
        getReportingView: jest.fn(),
        isReportingView: jest.fn(),
        setReportingView: jest.fn(),
        getViewsByServerId: jest.fn(),
        createView: jest.fn(),
        removeView: jest.fn(),
        getViewLog: jest.fn(() => ({
            debug: jest.fn(),
        })),
        mockViewManager,
    };
});

jest.mock('main/utils', () => ({
    getWindowBoundaries: jest.fn(),
    getAdjustedWindowBoundaries: jest.fn(),
}));

describe('MainView', () => {
    const windowBounds = {x: 0, y: 0, width: 800, height: 600};
    const mockNativeView = {
        webContents: {
            on: jest.fn(),
            off: jest.fn(),
        },
        setBounds: jest.fn(),
    };
    const mockWebContentsView = {
        id: 'main-view-id',
        on: jest.fn(),
        off: jest.fn(),
        getWebContentsView: jest.fn(),
        focus: jest.fn(),
        setBounds: jest.fn(),
        reload: jest.fn(),
        currentURL: 'https://test.com',
        isErrored: jest.fn(),
        needsLoadingScreen: jest.fn(),
        isReady: jest.fn(),
    };

    // The view of a list window, and its web contents
    const mockListView = {
        id: 'list-view-id',
        serverId: 'test-server-id',
        type: ViewType.WINDOW,
        boostedKind: 'dms',
        toUniqueView: jest.fn(),
    };
    const mockListNativeView = {
        webContents: {
            on: jest.fn(),
            off: jest.fn(),
        },
        setBounds: jest.fn(),
    };
    const mockListWebContentsView = {
        id: 'list-view-id',
        on: jest.fn(),
        off: jest.fn(),
        getWebContentsView: jest.fn(),
        focus: jest.fn(),
        setBounds: jest.fn(),
        reload: jest.fn(),
        currentURL: 'https://test.com/team/messages',
        isErrored: jest.fn(),
        needsLoadingScreen: jest.fn(),
        isReady: jest.fn(),
        updateParentWindow: jest.fn(),
        leftInset: 320,
    };
    const mockView = {
        id: 'main-view-id',
        serverId: 'test-server-id',
        type: ViewType.MAIN,
        toUniqueView: jest.fn(),
    };
    const mockMainWindow = {
        id: 1,
        contentView: {
            addChildView: jest.fn(),
            removeChildView: jest.fn(),
        },
        webContents: {
            send: jest.fn(),
            focus: jest.fn(),
        },
        isFocused: jest.fn(),
        setTitle: jest.fn(),
    };
    const mockServer = {
        id: 'test-server-id',
        name: 'Test Server',
        isLoggedIn: false,
    };

    // The handler the main view registered on the web contents view for an event
    const viewHandler = (event) => mockWebContentsView.on.mock.calls.find((call) => call[0] === event)[1];

    // An instance whose view has not been created yet
    const createInstance = () => new MainView();

    // An instance whose view has been created
    const createMainView = () => {
        const mainView = createInstance();
        ViewManager.mockViewManager.emit(VIEW_CREATED, 'main-view-id');
        return mainView;
    };

    beforeEach(() => {
        // Each test has its own instance: forget the listeners of the previous one, and of the singleton
        ViewManager.mockViewManager.removeAllListeners();
        ServerManager.mockServerManager.removeAllListeners();
        MainWindow.mockMainWindow.removeAllListeners();
        ipcMain.removeAllListeners();

        jest.clearAllMocks();

        mockServer.isLoggedIn = false;
        mockWebContentsView.currentURL = 'https://test.com';
        mockWebContentsView.getWebContentsView.mockReturnValue(mockNativeView);
        mockWebContentsView.isErrored.mockReturnValue(false);
        mockWebContentsView.needsLoadingScreen.mockReturnValue(false);
        mockWebContentsView.isReady.mockReturnValue(true);
        mockListWebContentsView.getWebContentsView.mockReturnValue(mockListNativeView);
        mockListWebContentsView.isErrored.mockReturnValue(false);
        mockListWebContentsView.needsLoadingScreen.mockReturnValue(false);
        mockListWebContentsView.isReady.mockReturnValue(true);
        mockListWebContentsView.leftInset = 320;
        mockView.toUniqueView.mockReturnValue({id: 'main-view-id'});
        MainWindow.window.browserWindow = mockMainWindow;
        mockMainWindow.isFocused.mockReturnValue(true);

        MainWindow.get.mockReturnValue(mockMainWindow);
        ModalManager.isModalDisplayed.mockReturnValue(false);
        WebContentsManager.createView.mockReturnValue(mockWebContentsView);
        WebContentsManager.getView.mockReturnValue(mockWebContentsView);
        ServerManager.getCurrentServer.mockReturnValue(mockServer);
        ViewManager.getView.mockReturnValue(mockView);
        ViewManager.getMainView.mockReturnValue(mockView);
        ViewManager.isMainView.mockImplementation((id) => id === 'main-view-id');
        ViewManager.getReportingView.mockReturnValue(mockView);
        ViewManager.isReportingView.mockImplementation((id) => id === 'main-view-id');
        ViewManager.getViewsByServerId.mockReturnValue([mockView]);
        ViewManager.createView.mockReturnValue(undefined);
        ViewManager.getViewTitle.mockReturnValue('Town Square');
        getWindowBoundaries.mockReturnValue(windowBounds);
        getAdjustedWindowBoundaries.mockReturnValue(windowBounds);
        BrowserWindow.getFocusedWindow.mockReturnValue(mockMainWindow);
    });

    describe('constructor', () => {
        it('should listen to the main window, the renderer, the view manager and the server manager', () => {
            const mainView = new MainView();

            expect(MainWindow.on).toHaveBeenCalledWith(MAIN_WINDOW_RESIZED, expect.any(Function));
            expect(MainWindow.on).toHaveBeenCalledWith(MAIN_WINDOW_FOCUSED, mainView.focus);
            expect(ipcMain.listeners(CLOSE_DOWNLOADS_DROPDOWN)).toEqual([mainView.focus]);
            expect(ipcMain.listeners(OPEN_APP_MENU)).toEqual([mainView.focus]);
            expect(ipcMain.listenerCount(CLEAR_CACHE_AND_RELOAD)).toBe(1);
            expect(ipcMain.handle).toHaveBeenCalledWith(GET_MAIN_VIEW, expect.any(Function));
            expect(ViewManager.on).toHaveBeenCalledWith(VIEW_CREATED, expect.any(Function));
            expect(ViewManager.on).toHaveBeenCalledWith(VIEW_REMOVED, expect.any(Function));
            expect(ViewManager.on).toHaveBeenCalledWith(VIEW_PROMOTED, expect.any(Function));
            expect(ViewManager.on).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, expect.any(Function));
            expect(ServerManager.on).toHaveBeenCalledWith(SERVER_LOGGED_IN_CHANGED, expect.any(Function));
        });

        it('should answer GET_MAIN_VIEW with the unique view of the main view', () => {
            createInstance();
            const handler = ipcMain.handle.mock.calls.find((call) => call[0] === GET_MAIN_VIEW)[1];

            expect(handler()).toEqual({id: 'main-view-id'});

            ViewManager.getMainView.mockReturnValue(undefined);
            expect(handler()).toBeUndefined();
        });
    });

    describe('get and getWebContentsView', () => {
        it('should return the main view of the view manager and its web contents', () => {
            const mainView = new MainView();

            expect(mainView.get()).toBe(mockView);
            expect(mainView.getWebContentsView()).toBe(mockWebContentsView);
            expect(WebContentsManager.getView).toHaveBeenCalledWith('main-view-id');
        });

        it('should return nothing when there is no main view', () => {
            const mainView = new MainView();
            ViewManager.getMainView.mockReturnValue(undefined);

            expect(mainView.get()).toBeUndefined();
            expect(mainView.getWebContentsView()).toBeUndefined();
            expect(WebContentsManager.getView).not.toHaveBeenCalled();
        });
    });

    describe('handleViewCreated', () => {
        it('should create the web contents view, attach listeners and show it for the main view', () => {
            createMainView();

            expect(WebContentsManager.createView).toHaveBeenCalledWith(mockView, MainWindow.window);
            expect(mockWebContentsView.on).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(mockWebContentsView.on).toHaveBeenCalledWith(LOAD_FAILED, expect.any(Function));
            expect(mockWebContentsView.on).toHaveBeenCalledWith(RELOAD_VIEW, expect.any(Function));
            expect(mockWebContentsView.on).toHaveBeenCalledWith(UPDATE_TARGET_URL, expect.any(Function));
            expect(mockNativeView.webContents.on).toHaveBeenCalledWith('before-input-event', MainWindow.window.handleAltKeyPressed);

            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockMainWindow.setTitle).toHaveBeenCalledWith('Town Square - Mattermost');
        });

        it('should ignore views that are not the main view', () => {
            createInstance();
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'other-view-id');

            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(mockWebContentsView.on).not.toHaveBeenCalled();
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should do nothing when the view manager does not know the view', () => {
            ViewManager.getView.mockReturnValue(undefined);
            createMainView();

            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(mockWebContentsView.on).not.toHaveBeenCalled();
        });
    });

    describe('show', () => {
        it('should attach the view to the window when signed out', () => {
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(MAIN_VIEW_CHANGED, 'main-view-id');
            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockWebContentsView.focus).toHaveBeenCalled();
            expect(getWindowBoundaries).toHaveBeenCalledWith(mockMainWindow);
            expect(mockNativeView.setBounds).toHaveBeenCalledWith(windowBounds);
            expect(MainWindow.window.showLoadingScreen).not.toHaveBeenCalled();
        });

        it('should attach the view below a displayed modal', () => {
            ModalManager.isModalDisplayed.mockReturnValue(true);
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView, 1);
        });

        it('should show the loading screen when the view needs it', () => {
            mockWebContentsView.needsLoadingScreen.mockReturnValue(true);
            const mainView = new MainView();
            mainView.show();

            expect(MainWindow.window.showLoadingScreen).toHaveBeenCalledWith(expect.any(Function));

            // The loading screen goes under a modal when one is displayed
            const condition = MainWindow.window.showLoadingScreen.mock.calls[0][0];
            expect(condition()).toBe(false);
            ModalManager.isModalDisplayed.mockReturnValue(true);
            expect(condition()).toBe(true);
        });

        it('should detach the view and focus the main page when the server is logged in', () => {
            const mainView = new MainView();
            mainView.show();
            mockMainWindow.contentView.addChildView.mockClear();
            mockWebContentsView.focus.mockClear();

            mockServer.isLoggedIn = true;
            mainView.show();

            expect(mockMainWindow.webContents.send).toHaveBeenLastCalledWith(MAIN_VIEW_CHANGED, 'main-view-id');
            expect(mockMainWindow.contentView.removeChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(mockWebContentsView.focus).not.toHaveBeenCalled();
            expect(MainWindow.window.fadeLoadingScreen).toHaveBeenCalled();
            expect(mockMainWindow.webContents.focus).toHaveBeenCalled();
        });

        it('should not remove a view that was never attached when the server is logged in', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.contentView.removeChildView).not.toHaveBeenCalled();
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should not focus the main page when covered while the main window is in the background', () => {
            mockServer.isLoggedIn = true;
            mockMainWindow.isFocused.mockReturnValue(false);
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
        });

        it('should not focus the main page when covered while a modal is displayed', () => {
            mockServer.isLoggedIn = true;
            ModalManager.isModalDisplayed.mockReturnValue(true);
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
        });

        it('should not attach a view in error state', () => {
            const mainView = new MainView();
            mainView.show();
            mockMainWindow.contentView.addChildView.mockClear();

            mockWebContentsView.isErrored.mockReturnValue(true);
            mainView.show();

            expect(mockMainWindow.webContents.send).toHaveBeenLastCalledWith(MAIN_VIEW_CHANGED, 'main-view-id');
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(mockMainWindow.contentView.removeChildView).toHaveBeenCalledWith(mockNativeView);
            expect(MainWindow.window.fadeLoadingScreen).toHaveBeenCalled();
        });

        it('should do nothing without a main window', () => {
            MainWindow.get.mockReturnValue(undefined);
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should do nothing without a view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            const mainView = new MainView();
            mainView.show();

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });
    });

    describe('setEmbedded', () => {
        const rect = {x: 10, y: 20, width: 300, height: 400};

        it('should refuse while signed out', () => {
            const mainView = new MainView();

            expect(mainView.setEmbedded(rect)).toBe(false);
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(mockNativeView.setBounds).not.toHaveBeenCalled();
        });

        it('should refuse without a view or without a main window', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();

            ViewManager.getMainView.mockReturnValue(undefined);
            expect(mainView.setEmbedded(rect)).toBe(false);

            ViewManager.getMainView.mockReturnValue(mockView);
            MainWindow.get.mockReturnValue(undefined);
            expect(mainView.setEmbedded(rect)).toBe(false);

            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should place the view in the rectangle while logged in', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();

            expect(mainView.setEmbedded(rect)).toBe(true);
            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockNativeView.setBounds).toHaveBeenCalledWith(rect);
            expect(mockWebContentsView.focus).toHaveBeenCalled();
        });

        it('should put the view back in the background without a rectangle', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();
            mainView.setEmbedded(rect);

            expect(mainView.setEmbedded()).toBe(true);
            expect(mockMainWindow.contentView.removeChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockMainWindow.webContents.focus).toHaveBeenCalled();
        });

        it('should change nothing without a rectangle when the view is not embedded', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();

            expect(mainView.setEmbedded()).toBe(true);
            expect(mockMainWindow.contentView.removeChildView).not.toHaveBeenCalled();
            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
        });
    });

    describe('focus', () => {
        it('should focus the displayed modal first', () => {
            ModalManager.isModalDisplayed.mockReturnValue(true);
            const mainView = new MainView();
            mainView.focus();

            expect(ModalManager.focusCurrentModal).toHaveBeenCalled();
            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
            expect(mockWebContentsView.focus).not.toHaveBeenCalled();
        });

        it('should focus the main page when the view is covered', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();
            mainView.focus();

            expect(ModalManager.focusCurrentModal).not.toHaveBeenCalled();
            expect(mockMainWindow.webContents.focus).toHaveBeenCalled();
            expect(mockWebContentsView.focus).not.toHaveBeenCalled();
        });

        it('should not focus the main page of a window in the background', () => {
            mockServer.isLoggedIn = true;
            mockMainWindow.isFocused.mockReturnValue(false);
            const mainView = new MainView();
            mainView.focus();

            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
            expect(mockWebContentsView.focus).not.toHaveBeenCalled();
        });

        it('should focus the view when signed out', () => {
            const mainView = new MainView();
            mainView.focus();

            expect(mockWebContentsView.focus).toHaveBeenCalled();
            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
        });

        it('should not fail without a view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            const mainView = new MainView();

            expect(() => mainView.focus()).not.toThrow();
            expect(mockMainWindow.webContents.focus).not.toHaveBeenCalled();
        });

        it('should focus the main page when signed in without a view', () => {
            mockServer.isLoggedIn = true;
            ViewManager.getMainView.mockReturnValue(undefined);
            const mainView = new MainView();
            mainView.focus();

            expect(mockMainWindow.webContents.focus).toHaveBeenCalled();
            expect(mockWebContentsView.focus).not.toHaveBeenCalled();
        });

        it('should focus when the main window is focused, the app menu opens or the downloads dropdown closes', () => {
            createInstance();

            MainWindow.mockMainWindow.emit(MAIN_WINDOW_FOCUSED);
            ipcMain.emit(OPEN_APP_MENU);
            ipcMain.emit(CLOSE_DOWNLOADS_DROPDOWN);

            expect(mockWebContentsView.focus).toHaveBeenCalledTimes(3);
        });
    });

    describe('reload', () => {
        it('should reload the reporting view at its current URL', () => {
            const mainView = new MainView();
            mainView.reload();

            expect(WebContentsManager.getView).toHaveBeenCalledWith('main-view-id');
            expect(mockWebContentsView.reload).toHaveBeenCalledWith('https://test.com');
        });

        it('should reload a list view that reports while the main view is released', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.getReportingView.mockReturnValue(mockListView);
            WebContentsManager.getView.mockImplementation((id) => (id === 'list-view-id' ? mockListWebContentsView : undefined));
            const mainView = new MainView();
            mainView.reload();

            expect(mockListWebContentsView.reload).toHaveBeenCalledWith('https://test.com/team/messages');
            expect(mockWebContentsView.reload).not.toHaveBeenCalled();
        });

        it('should reload the reporting view, not the main view, when they differ', () => {
            ViewManager.getReportingView.mockReturnValue(mockListView);
            WebContentsManager.getView.mockImplementation((id) => (id === 'list-view-id' ? mockListWebContentsView : mockWebContentsView));
            const mainView = new MainView();
            mainView.reload();

            expect(mockListWebContentsView.reload).toHaveBeenCalledTimes(1);
            expect(mockWebContentsView.reload).not.toHaveBeenCalled();
        });

        it('should do nothing without a reporting view', () => {
            ViewManager.getReportingView.mockReturnValue(undefined);
            const mainView = new MainView();
            mainView.reload();

            expect(mockWebContentsView.reload).not.toHaveBeenCalled();
        });

        it('should do nothing when the reporting view has no web contents view', () => {
            WebContentsManager.getView.mockReturnValue(undefined);
            const mainView = new MainView();

            expect(() => mainView.reload()).not.toThrow();
            expect(mockWebContentsView.reload).not.toHaveBeenCalled();
        });
    });

    describe('release', () => {
        // Everything release() asks for: signed in, in the background, a list view that is loaded
        beforeEach(() => {
            mockServer.isLoggedIn = true;
            ViewManager.getViewsByServerId.mockReturnValue([mockView, mockListView]);
            WebContentsManager.getView.mockImplementation((id) => (id === 'list-view-id' ? mockListWebContentsView : mockWebContentsView));
        });

        it('should remove the main view and hand the reporting role to the list view first', () => {
            const mainView = new MainView();

            expect(mainView.release()).toBe(true);
            expect(ViewManager.getViewsByServerId).toHaveBeenCalledWith('test-server-id');
            expect(ViewManager.setReportingView).toHaveBeenCalledWith('list-view-id');
            expect(ViewManager.removeView).toHaveBeenCalledWith('main-view-id');
            expect(ViewManager.setReportingView.mock.invocationCallOrder[0]).toBeLessThan(ViewManager.removeView.mock.invocationCallOrder[0]);
        });

        it('should leave the reporting role where it is when the main view does not hold it', () => {
            ViewManager.isReportingView.mockReturnValue(false);
            const mainView = new MainView();

            expect(mainView.release()).toBe(true);
            expect(ViewManager.setReportingView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('main-view-id');
        });

        it('should hand the reporting role to the first list view that is loaded', () => {
            const otherListView = {id: 'other-list-view-id', serverId: 'test-server-id', type: ViewType.WINDOW, boostedKind: 'channels'};
            const popoutView = {id: 'popout-view-id', serverId: 'test-server-id', type: ViewType.WINDOW};
            const notReady = {isReady: jest.fn(() => false)};
            const ready = {isReady: jest.fn(() => true)};
            ViewManager.getViewsByServerId.mockReturnValue([mockView, popoutView, mockListView, otherListView]);
            WebContentsManager.getView.mockImplementation((id) => ({
                'main-view-id': mockWebContentsView,
                'popout-view-id': ready,
                'list-view-id': notReady,
                'other-list-view-id': ready,
            }[id]));
            const mainView = new MainView();

            expect(mainView.release()).toBe(true);
            expect(ViewManager.setReportingView).toHaveBeenCalledWith('other-list-view-id');
        });

        it('should do nothing without a main view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should do nothing while signed out', () => {
            mockServer.isLoggedIn = false;
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.setReportingView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should do nothing while the view is lent to the main page', () => {
            const mainView = new MainView();
            mainView.setEmbedded({x: 10, y: 20, width: 300, height: 400});

            expect(mainView.release()).toBe(false);
            expect(ViewManager.removeView).not.toHaveBeenCalled();

            mainView.setEmbedded();
            expect(mainView.release()).toBe(true);
            expect(ViewManager.removeView).toHaveBeenCalledWith('main-view-id');
        });

        it('should do nothing while a modal is displayed', () => {
            ModalManager.isModalDisplayed.mockReturnValue(true);
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.setReportingView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should do nothing when no list view exists', () => {
            ViewManager.getViewsByServerId.mockReturnValue([mockView, {id: 'popout-view-id', serverId: 'test-server-id', type: ViewType.WINDOW}]);
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.setReportingView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should do nothing when the list view is not loaded yet', () => {
            mockListWebContentsView.isReady.mockReturnValue(false);
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.setReportingView).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should do nothing when the list view has no web contents view', () => {
            WebContentsManager.getView.mockImplementation((id) => (id === 'main-view-id' ? mockWebContentsView : undefined));
            const mainView = new MainView();

            expect(mainView.release()).toBe(false);
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });
    });

    describe('ensure', () => {
        // The handler ensure() registered on the view to learn that it has loaded
        const loadedHandler = () => mockWebContentsView.on.mock.calls.find((call) => call[0] === LOADSCREEN_END)[1];
        const settle = async (promise) => {
            let result = 'pending';
            promise.then((value) => {
                result = value;
            });
            for (let i = 0; i < 5; i++) {
                await Promise.resolve(); // eslint-disable-line no-await-in-loop
            }
            return result;
        };

        // The view manager makes the main view when asked
        const createOnDemand = () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.createView.mockImplementation(() => {
                ViewManager.getMainView.mockReturnValue(mockView);
                return mockView;
            });
        };

        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('should resolve with the view that exists and is loaded', async () => {
            const mainView = new MainView();

            await expect(mainView.ensure()).resolves.toBe(mockWebContentsView);
            expect(ViewManager.createView).not.toHaveBeenCalled();
            expect(mockWebContentsView.on).not.toHaveBeenCalled();
        });

        it('should make the main view again when it had been released', async () => {
            createOnDemand();
            const mainView = new MainView();

            await expect(mainView.ensure()).resolves.toBe(mockWebContentsView);
            expect(ViewManager.createView).toHaveBeenCalledTimes(1);
            expect(ViewManager.createView).toHaveBeenCalledWith(mockServer, ViewType.MAIN);
        });

        it('should resolve with nothing when there is no server', async () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            ServerManager.getCurrentServer.mockReturnValue(undefined);
            const mainView = new MainView();

            await expect(mainView.ensure()).resolves.toBeUndefined();
            expect(ViewManager.createView).not.toHaveBeenCalled();
        });

        it('should resolve with nothing when the view cannot be made', async () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.createView.mockReturnValue(undefined);
            const mainView = new MainView();

            await expect(mainView.ensure()).resolves.toBeUndefined();
            expect(ViewManager.createView).toHaveBeenCalledWith(mockServer, ViewType.MAIN);
        });

        it('should resolve with nothing when the view was made without web contents', async () => {
            createOnDemand();
            WebContentsManager.getView.mockReturnValue(undefined);
            const mainView = new MainView();

            await expect(mainView.ensure()).resolves.toBeUndefined();
        });

        it('should wait for a view that is loading until it has loaded', async () => {
            createOnDemand();
            mockWebContentsView.isReady.mockReturnValue(false);
            const mainView = new MainView();
            const promise = mainView.ensure();

            expect(await settle(promise)).toBe('pending');
            jest.advanceTimersByTime(5000);
            expect(await settle(promise)).toBe('pending');

            const handler = loadedHandler();
            handler('main-view-id');

            expect(await settle(promise)).toBe(mockWebContentsView);
            expect(mockWebContentsView.off).toHaveBeenCalledWith(LOADSCREEN_END, handler);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('should wait for a view that exists but is still loading', async () => {
            mockWebContentsView.isReady.mockReturnValue(false);
            const mainView = new MainView();
            const promise = mainView.ensure();

            expect(await settle(promise)).toBe('pending');
            expect(ViewManager.createView).not.toHaveBeenCalled();

            loadedHandler()('main-view-id');

            expect(await settle(promise)).toBe(mockWebContentsView);
        });

        it('should stop waiting after 20 seconds', async () => {
            mockWebContentsView.isReady.mockReturnValue(false);
            const mainView = new MainView();
            const promise = mainView.ensure();
            const handler = loadedHandler();

            jest.advanceTimersByTime(19999);
            expect(await settle(promise)).toBe('pending');

            jest.advanceTimersByTime(1);
            expect(await settle(promise)).toBe(mockWebContentsView);
            expect(mockWebContentsView.off).toHaveBeenCalledWith(LOADSCREEN_END, handler);
        });

        it('should resolve with nothing when the view went away while it loaded', async () => {
            mockWebContentsView.isReady.mockReturnValue(false);
            const mainView = new MainView();
            const promise = mainView.ensure();

            ViewManager.getMainView.mockReturnValue(undefined);
            jest.advanceTimersByTime(20000);

            expect(await settle(promise)).toBeUndefined();
        });
    });

    describe('handleViewPromoted', () => {
        // The view manager has made the list view the main view
        const promote = () => {
            ViewManager.getMainView.mockReturnValue(mockListView);
            ViewManager.isMainView.mockImplementation((id) => id === 'list-view-id');
            WebContentsManager.getView.mockImplementation((id) => (id === 'list-view-id' ? mockListWebContentsView : undefined));
            ViewManager.mockViewManager.emit(VIEW_PROMOTED, 'list-view-id', 'dms');
        };

        it('should take the web contents view over as it is, for the main window', () => {
            createInstance();
            promote();

            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(mockListWebContentsView.updateParentWindow).toHaveBeenCalledWith(mockMainWindow);
            expect(mockListWebContentsView.leftInset).toBe(0);
            expect(mockListWebContentsView.on).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(mockListWebContentsView.on).toHaveBeenCalledWith(LOAD_FAILED, expect.any(Function));
            expect(mockListWebContentsView.on).toHaveBeenCalledWith(RELOAD_VIEW, expect.any(Function));
            expect(mockListWebContentsView.on).toHaveBeenCalledWith(UPDATE_TARGET_URL, expect.any(Function));
            expect(mockListNativeView.webContents.on).toHaveBeenCalledWith('before-input-event', MainWindow.window.handleAltKeyPressed);
        });

        it('should show the promoted view in the window while signed out', () => {
            createInstance();
            promote();

            expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(MAIN_VIEW_CHANGED, 'list-view-id');
            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockListNativeView);
            expect(mockListNativeView.setBounds).toHaveBeenCalledWith(windowBounds);
            expect(mockMainWindow.setTitle).toHaveBeenCalledWith('Town Square - Mattermost');
        });

        it('should keep the promoted view in the background while signed in', () => {
            mockServer.isLoggedIn = true;
            createInstance();
            promote();

            expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(MAIN_VIEW_CHANGED, 'list-view-id');
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(mockMainWindow.setTitle).toHaveBeenCalledWith('Town Square - Test Server - Mattermost');
        });

        it('should stop listening to the view it had before', () => {
            createMainView();
            promote();

            expect(mockWebContentsView.off).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(mockWebContentsView.off).toHaveBeenCalledWith(LOAD_FAILED, expect.any(Function));
            expect(mockWebContentsView.off).toHaveBeenCalledWith(RELOAD_VIEW, expect.any(Function));
            expect(mockWebContentsView.off).toHaveBeenCalledWith(UPDATE_TARGET_URL, expect.any(Function));
            expect(mockNativeView.webContents.off).toHaveBeenCalledWith('before-input-event', MainWindow.window.handleAltKeyPressed);
        });

        it('should stop listening to the promoted view when it is removed', () => {
            createInstance();
            promote();

            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'list-view-id', 'test-server-id');

            expect(mockListWebContentsView.off).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('list-view-id');
        });

        it('should do nothing when the view has no web contents view', () => {
            createInstance();
            ViewManager.getMainView.mockReturnValue(mockListView);
            WebContentsManager.getView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_PROMOTED, 'list-view-id', 'dms');

            expect(mockListWebContentsView.updateParentWindow).not.toHaveBeenCalled();
            expect(mockListWebContentsView.on).not.toHaveBeenCalled();
            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
        });

        it('should do nothing without a main window', () => {
            const window = MainWindow.window;
            MainWindow.window = undefined;
            try {
                createInstance();
                promote();
            } finally {
                MainWindow.window = window;
            }

            expect(mockListWebContentsView.updateParentWindow).not.toHaveBeenCalled();
            expect(mockListWebContentsView.leftInset).toBe(320);
            expect(mockListWebContentsView.on).not.toHaveBeenCalled();
        });
    });

    describe('handleWindowResized', () => {
        const newBounds = {x: 0, y: 0, width: 1024, height: 768};

        it('should set the bounds of the view', () => {
            createInstance();
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, newBounds);

            expect(getAdjustedWindowBoundaries).toHaveBeenCalledWith(1024, 768);
            expect(mockWebContentsView.setBounds).toHaveBeenCalledWith(windowBounds);
        });

        it('should not set the bounds of an embedded view', () => {
            mockServer.isLoggedIn = true;
            const mainView = new MainView();
            mainView.setEmbedded({x: 10, y: 20, width: 300, height: 400});
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, newBounds);

            expect(mockWebContentsView.setBounds).not.toHaveBeenCalled();

            mainView.setEmbedded();
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, newBounds);

            expect(mockWebContentsView.setBounds).toHaveBeenCalledWith(windowBounds);
        });

        it('should not set the bounds of a view that has no URL yet', () => {
            mockWebContentsView.currentURL = undefined;
            createInstance();
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, newBounds);

            expect(mockWebContentsView.setBounds).not.toHaveBeenCalled();
        });

        it('should do nothing without a view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            createInstance();
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, newBounds);

            expect(mockWebContentsView.setBounds).not.toHaveBeenCalled();
        });
    });

    describe('handleViewRemoved', () => {
        it('should remove listeners and tell the renderer when the main view is removed', () => {
            createMainView();
            const handlers = [LOADSCREEN_END, LOAD_FAILED, RELOAD_VIEW, UPDATE_TARGET_URL].map((event) => [event, viewHandler(event)]);
            mockMainWindow.webContents.send.mockClear();

            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'main-view-id');

            handlers.forEach(([event, handler]) => {
                expect(mockWebContentsView.off).toHaveBeenCalledWith(event, handler);
            });
            expect(mockNativeView.webContents.off).toHaveBeenCalledWith('before-input-event', MainWindow.window.handleAltKeyPressed);
            expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(MAIN_VIEW_CHANGED, undefined);
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('main-view-id');
        });

        it('should remove listeners only once', () => {
            createMainView();
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'main-view-id');
            mockWebContentsView.off.mockClear();
            mockMainWindow.webContents.send.mockClear();

            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'main-view-id');

            expect(mockWebContentsView.off).not.toHaveBeenCalled();
            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(WebContentsManager.removeView).toHaveBeenCalledTimes(2);
        });

        it('should only remove the web contents of another view while the main view is left', () => {
            createMainView();
            mockMainWindow.webContents.send.mockClear();

            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'other-view-id');

            expect(mockWebContentsView.off).not.toHaveBeenCalled();
            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('other-view-id');
        });

        it('should still remove the web contents when no main view was ever created', () => {
            createInstance();
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'some-view-id');

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('some-view-id');
        });

        it('should not try to detach the removed view afterwards', () => {
            createMainView();
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'main-view-id');

            // A new view comes and the server is logged in: nothing is attached, nothing to remove
            ViewManager.getMainView.mockReturnValue(mockView);
            mockServer.isLoggedIn = true;
            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', true);

            expect(mockMainWindow.contentView.removeChildView).not.toHaveBeenCalled();
        });
    });

    describe('handleServerLoggedInChanged', () => {
        it('should put the view in the background and update the title after a login', () => {
            createMainView();
            mockMainWindow.contentView.addChildView.mockClear();

            mockServer.isLoggedIn = true;
            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', true);

            expect(mockMainWindow.contentView.removeChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(mockMainWindow.setTitle).toHaveBeenLastCalledWith('Town Square - Test Server - Mattermost');
        });

        it('should show the view again after a logout', () => {
            mockServer.isLoggedIn = true;
            createMainView();
            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();

            mockServer.isLoggedIn = false;
            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', false);

            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView);
            expect(mockNativeView.setBounds).toHaveBeenCalledWith(windowBounds);
            expect(mockMainWindow.setTitle).toHaveBeenLastCalledWith('Town Square - Mattermost');
        });

        it('should take an embedded view back to the whole window after a logout', () => {
            mockServer.isLoggedIn = true;
            const mainView = createMainView();
            mainView.setEmbedded({x: 10, y: 20, width: 300, height: 400});

            mockServer.isLoggedIn = false;
            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', false);
            expect(mockNativeView.setBounds).toHaveBeenLastCalledWith(windowBounds);

            // No longer embedded: a resize applies again
            MainWindow.mockMainWindow.emit(MAIN_WINDOW_RESIZED, {x: 0, y: 0, width: 1024, height: 768});
            expect(mockWebContentsView.setBounds).toHaveBeenCalled();
        });
    });

    describe('view events', () => {
        it('should fade the loading screen when loading ends', () => {
            createMainView();
            viewHandler(LOADSCREEN_END)('main-view-id');

            expect(MainWindow.window.fadeLoadingScreen).toHaveBeenCalled();
            expect(mockMainWindow.contentView.removeChildView).not.toHaveBeenCalled();
        });

        it('should detach the view and fade the loading screen when loading fails', () => {
            createMainView();
            viewHandler(LOAD_FAILED)('main-view-id');

            expect(mockMainWindow.contentView.removeChildView).toHaveBeenCalledWith(mockNativeView);
            expect(MainWindow.window.fadeLoadingScreen).toHaveBeenCalled();
        });

        it('should show the view again when a detached view reloads', () => {
            createMainView();
            viewHandler(LOAD_FAILED)('main-view-id');
            mockMainWindow.contentView.addChildView.mockClear();

            viewHandler(RELOAD_VIEW)();

            expect(mockMainWindow.contentView.addChildView).toHaveBeenCalledWith(mockNativeView);
            expect(MainWindow.window.showLoadingScreen).not.toHaveBeenCalled();
        });

        it('should show the loading screen when an attached view reloads', () => {
            createMainView();
            mockMainWindow.contentView.addChildView.mockClear();

            viewHandler(RELOAD_VIEW)();

            expect(mockMainWindow.contentView.addChildView).not.toHaveBeenCalled();
            expect(MainWindow.window.showLoadingScreen).toHaveBeenCalledWith(expect.any(Function));
        });

        it('should show the URL the view points at', () => {
            createMainView();
            viewHandler(UPDATE_TARGET_URL)('https://test.com/link');

            expect(MainWindow.window.showURLView).toHaveBeenCalledWith('https://test.com/link');
        });
    });

    describe('handleClearCacheAndReload', () => {
        it('should clear the cache and reload the view when the main window is focused', () => {
            createInstance();
            ipcMain.emit(CLEAR_CACHE_AND_RELOAD);

            expect(WebContentsManager.clearCacheAndReloadView).toHaveBeenCalledWith('main-view-id');
        });

        it('should do nothing when another window is focused', () => {
            BrowserWindow.getFocusedWindow.mockReturnValue({id: 2});
            createInstance();
            ipcMain.emit(CLEAR_CACHE_AND_RELOAD);

            expect(WebContentsManager.clearCacheAndReloadView).not.toHaveBeenCalled();
        });

        it('should do nothing when no window is focused', () => {
            BrowserWindow.getFocusedWindow.mockReturnValue(null);
            createInstance();
            ipcMain.emit(CLEAR_CACHE_AND_RELOAD);

            expect(WebContentsManager.clearCacheAndReloadView).not.toHaveBeenCalled();
        });

        it('should do nothing without a view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            createInstance();
            ipcMain.emit(CLEAR_CACHE_AND_RELOAD);

            expect(WebContentsManager.clearCacheAndReloadView).not.toHaveBeenCalled();
        });
    });

    describe('window title', () => {
        it('should be the view title and the app name when signed out', () => {
            createInstance();
            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'main-view-id');

            expect(ViewManager.getViewTitle).toHaveBeenCalledWith('main-view-id');
            expect(mockMainWindow.setTitle).toHaveBeenCalledWith('Town Square - Mattermost');
        });

        it('should include the server name when logged in', () => {
            mockServer.isLoggedIn = true;
            createInstance();
            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'main-view-id');

            expect(mockMainWindow.setTitle).toHaveBeenCalledWith('Town Square - Test Server - Mattermost');
        });

        it('should not change for the title of another view', () => {
            createInstance();
            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'other-view-id');

            expect(mockMainWindow.setTitle).not.toHaveBeenCalled();
        });

        it('should not change without a server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);
            createInstance();
            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'main-view-id');

            expect(mockMainWindow.setTitle).not.toHaveBeenCalled();
        });
    });
});
