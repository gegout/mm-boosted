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
        mockView.toUniqueView.mockReturnValue({id: 'main-view-id'});
        mockMainWindow.isFocused.mockReturnValue(true);

        MainWindow.get.mockReturnValue(mockMainWindow);
        ModalManager.isModalDisplayed.mockReturnValue(false);
        WebContentsManager.createView.mockReturnValue(mockWebContentsView);
        WebContentsManager.getView.mockReturnValue(mockWebContentsView);
        ServerManager.getCurrentServer.mockReturnValue(mockServer);
        ViewManager.getView.mockReturnValue(mockView);
        ViewManager.getMainView.mockReturnValue(mockView);
        ViewManager.isMainView.mockImplementation((id) => id === 'main-view-id');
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

        it('should focus when the main window is focused, the app menu opens or the downloads dropdown closes', () => {
            createInstance();

            MainWindow.mockMainWindow.emit(MAIN_WINDOW_FOCUSED);
            ipcMain.emit(OPEN_APP_MENU);
            ipcMain.emit(CLOSE_DOWNLOADS_DROPDOWN);

            expect(mockWebContentsView.focus).toHaveBeenCalledTimes(3);
        });
    });

    describe('reload', () => {
        it('should reload the view at its current URL', () => {
            const mainView = new MainView();
            mainView.reload();

            expect(mockWebContentsView.reload).toHaveBeenCalledWith('https://test.com');
        });

        it('should do nothing without a view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);
            const mainView = new MainView();
            mainView.reload();

            expect(mockWebContentsView.reload).not.toHaveBeenCalled();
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
