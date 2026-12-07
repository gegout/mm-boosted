// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {SIDEBAR_STOP_SCRIPT} from 'app/boosted/sidebarHider';
import CallsWidgetWindow from 'app/callsWidgetWindow';
import MainWindow from 'app/mainWindow/mainWindow';
import {openInternalWindow} from 'app/views/internalView';
import WebContentsManager from 'app/views/webContentsManager';
import BaseWindow from 'app/windows/baseWindow';
import {
    LOAD_FAILED,
    LOADSCREEN_END,
    POPOUT_CLOSED,
    RELOAD_VIEW,
    SERVER_LOGGED_IN_CHANGED,
    UPDATE_POPOUT_TITLE,
    VIEW_CREATED,
    VIEW_TITLE_UPDATED,
    VIEW_REMOVED,
} from 'common/communication';
import ServerManager from 'common/servers/serverManager';
import {TAB_BAR_HEIGHT, DEFAULT_RHS_WINDOW_WIDTH} from 'common/utils/constants';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import performanceMonitor from 'main/performanceMonitor';

import {PopoutManager} from './popoutManager';

jest.mock('electron', () => ({
    app: {
        name: 'Mattermost',
    },
    ipcMain: {
        handle: jest.fn(),
        on: jest.fn(),
    },
}));

jest.mock('app/views/webContentsManager', () => ({
    createView: jest.fn(),
    removeView: jest.fn(),
    getView: jest.fn(),
    getViewByWebContentsId: jest.fn(),
    clearCacheAndReloadView: jest.fn(),
}));
jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
}));
jest.mock('app/views/internalView', () => ({
    openInternalWindow: jest.fn(),
}));

jest.mock('app/windows/baseWindow', () => {
    const {EventEmitter} = jest.requireActual('events');
    const mockWebContents = new EventEmitter();
    mockWebContents.id = 123;
    mockWebContents.send = jest.fn();
    mockWebContents.focus = jest.fn();
    mockWebContents.on = jest.fn(mockWebContents.on);
    mockWebContents.once = jest.fn(mockWebContents.once);
    mockWebContents.emit = jest.fn(mockWebContents.emit);
    mockWebContents.isDestroyed = jest.fn(() => false);
    const mockBrowserWindow = {
        webContents: mockWebContents,
        contentView: {
            addChildView: jest.fn(),
            removeChildView: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
        },
        on: jest.fn(),
        off: jest.fn(),
        once: jest.fn(),
        show: jest.fn(),
        close: jest.fn(),
        setTitle: jest.fn(),
        loadURL: jest.fn(() => Promise.resolve()),
        isDestroyed: jest.fn(() => false),
    };

    return jest.fn(() => ({
        browserWindow: mockBrowserWindow,
        showLoadingScreen: jest.fn(),
        fadeLoadingScreen: jest.fn(),
    }));
});

jest.mock('common/servers/serverManager', () => {
    const EventEmitter = jest.requireActual('events');
    const mockServerManager = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockServerManager.on(event, handler)),
        emit: jest.fn((event, ...args) => mockServerManager.emit(event, ...args)),
        getServer: jest.fn(),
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
        createView: jest.fn(),
        removeView: jest.fn(),
        promoteToMain: jest.fn(),
        getViewTitle: jest.fn(),
        isViewLimitReached: jest.fn(),
        getViewsByServerId: jest.fn(),
        updateViewTitleTemplate: jest.fn(),
        mockViewManager,
    };
});

jest.mock('main/performanceMonitor', () => ({
    registerView: jest.fn(),
}));

jest.mock('main/themeManager', () => ({
    registerPopoutView: jest.fn(),
}));

jest.mock('main/utils', () => ({
    getWindowBoundaries: jest.fn(() => ({x: 0, y: 0, width: 800, height: 600})),
}));
jest.mock('main/app/utils', () => ({
    handleUpdateMenuEvent: jest.fn(),
}));

jest.mock('app/menus', () => ({
    refreshMenu: jest.fn(),
}));

jest.mock('app/callsWidgetWindow', () => ({
    isCallsWidget: jest.fn(),
    mainViewId: undefined,
}));

jest.mock('app/popoutMenu', () => ({
    createSetNativeTitleBar: jest.fn(),
}));

jest.mock('common/config', () => ({
    useNativeTitleBar: false,
}));

describe('PopoutManager', () => {
    const {EventEmitter} = jest.requireActual('events');
    const mockWebContents = new EventEmitter();
    mockWebContents.id = 123;
    mockWebContents.send = jest.fn();
    mockWebContents.focus = jest.fn();
    mockWebContents.on = jest.fn(mockWebContents.on);
    mockWebContents.once = jest.fn(mockWebContents.once);
    mockWebContents.emit = jest.fn(mockWebContents.emit);
    mockWebContents.isDestroyed = jest.fn(() => false);
    const mockBaseWindow = {
        browserWindow: {
            webContents: mockWebContents,
            contentView: {
                addChildView: jest.fn(),
                removeChildView: jest.fn(),
                on: jest.fn(),
                off: jest.fn(),
            },
            on: jest.fn(),
            off: jest.fn(),
            once: jest.fn(),
            show: jest.fn(),
            close: jest.fn(),
            setTitle: jest.fn(),
            loadURL: jest.fn(() => Promise.resolve()),
            isDestroyed: jest.fn(() => false),
        },
        showLoadingScreen: jest.fn(),
        fadeLoadingScreen: jest.fn(),
        registerThemeManager: jest.fn(),
        showURLView: jest.fn(),
    };

    const mockWebContentsView = {
        on: jest.fn(),
        getWebContentsView: jest.fn(() => ({
            webContents: {
                focus: jest.fn(),
                on: jest.fn(),
            },
            setBounds: jest.fn(),
        })),
        needsLoadingScreen: jest.fn(() => false),
    };

    const mockView = {
        id: 'test-view-id',
        serverId: 'test-server-id',
        title: 'Test Window',
        type: ViewType.WINDOW,
    };

    const mockServer = {
        id: 'test-server-id',
        name: 'Test Server',
    };

    beforeEach(() => {
        // Clear all mock calls
        jest.clearAllMocks();

        BaseWindow.mockImplementation(() => mockBaseWindow);
        WebContentsManager.createView.mockReturnValue(mockWebContentsView);
        ViewManager.getView.mockReturnValue(mockView);
        ViewManager.getViewsByServerId.mockReturnValue([mockView]);
        ServerManager.getServer.mockReturnValue(mockServer);

        // Unless a test says otherwise, the main window's page opens nothing
        openInternalWindow.mockResolvedValue(false);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    const flush = async () => {
        for (let i = 0; i < 5; i++) {
            await Promise.resolve(); // eslint-disable-line no-await-in-loop
        }
    };

    // Every PopoutManager of this file listens to the same managers: what follows silences those
    // made so far, and returns what gives them their listeners back
    const silenceOtherManagers = () => {
        const saved = [ViewManager.mockViewManager, ServerManager.mockServerManager].map((emitter) => {
            const listeners = emitter.eventNames().map((name) => [name, emitter.rawListeners(name)]);
            emitter.removeAllListeners();
            return [emitter, listeners];
        });
        return () => saved.forEach(([emitter, listeners]) => {
            emitter.removeAllListeners();
            listeners.forEach(([name, handlers]) => handlers.forEach((handler) => emitter.on(name, handler)));
        });
    };

    describe('createNewWindow', () => {
        const popoutManager = new PopoutManager();

        it('should call handleCreateNewWindow with serverId', () => {
            const mockNewView = {
                id: 'new-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
            };

            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.createView.mockReturnValue(mockNewView);

            popoutManager.createNewWindow('test-server-id');

            expect(ViewManager.createView).toHaveBeenCalledWith(mockServer, ViewType.WINDOW);
        });
    });

    describe('getWindow', () => {
        const popoutManager = new PopoutManager();

        it('should return window for existing viewId', () => {
            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);

            const result = popoutManager.getWindow('test-view-id');

            expect(result).toBe(mockBaseWindow);
        });

        it('should return undefined for non-existing viewId', () => {
            const result = popoutManager.getWindow('non-existing-view-id');

            expect(result).toBeUndefined();
        });
    });

    describe('getViewIdByWindowWebContentsId', () => {
        const popoutManager = new PopoutManager();

        it('should return viewId for matching webContentsId', () => {
            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);

            const result = popoutManager.getViewIdByWindowWebContentsId(123);

            expect(result).toBe('test-view-id');
        });

        it('should return undefined for non-matching webContentsId', () => {
            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);

            const result = popoutManager.getViewIdByWindowWebContentsId(456);

            expect(result).toBeUndefined();
        });
    });

    describe('handleViewCreated', () => {
        const popoutManager = new PopoutManager();

        afterEach(() => {
            MainWindow.get.mockReset();
        });

        it('should create new window for WINDOW type view', () => {
            const mockWindowView = {
                id: 'new-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
            };

            MainWindow.get.mockReturnValue({getPosition: jest.fn(() => [500, 500])});
            ViewManager.getView.mockReturnValue(mockWindowView);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'new-window-id');

            // Trigger the did-finish-load event to call show()
            mockBaseWindow.browserWindow.webContents.emit('did-finish-load');

            expect(BaseWindow).toHaveBeenCalledWith({x: 540, y: 540});
            expect(performanceMonitor.registerView).toHaveBeenCalledWith('PopoutWindow-new-window-id', mockBaseWindow.browserWindow.webContents);
            expect(mockBaseWindow.browserWindow.loadURL).toHaveBeenCalledWith('mattermost-desktop://renderer/popout.html');
            expect(WebContentsManager.createView).toHaveBeenCalledWith(mockWindowView, mockBaseWindow);
            expect(popoutManager.popoutWindows.get('new-window-id')).toBe(mockBaseWindow);
            expect(mockBaseWindow.browserWindow.show).toHaveBeenCalled();
        });

        it('should create new window with correct size and position for RHS view', () => {
            const mockWindowView = {
                id: 'rhs-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
                props: {isRHS: true},
            };

            // Main window position and size
            MainWindow.get.mockReturnValue({
                getPosition: jest.fn(() => [100, 200]),
                getSize: jest.fn(() => [800, 600]),
            });
            ViewManager.getView.mockReturnValue(mockWindowView);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'rhs-window-id');

            // Trigger the did-finish-load event to call show()
            mockBaseWindow.browserWindow.webContents.emit('did-finish-load');

            expect(BaseWindow).toHaveBeenCalledWith({
                x: (100 + 800) - DEFAULT_RHS_WINDOW_WIDTH,
                y: 200 + TAB_BAR_HEIGHT,
                width: DEFAULT_RHS_WINDOW_WIDTH,
                height: 600 - TAB_BAR_HEIGHT,
            });
        });

        it('should not create window for non-WINDOW type view', () => {
            const mockMainView = {
                id: 'main-view-id',
                serverId: 'test-server-id',
                type: ViewType.MAIN,
            };

            ViewManager.getView.mockReturnValue(mockMainView);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'main-view-id');

            expect(BaseWindow).not.toHaveBeenCalled();
            expect(popoutManager.popoutWindows.has('main-view-id')).toBe(false);
        });

        it('should set up event listeners for window view', () => {
            const mockWindowView = {
                id: 'new-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
            };

            ViewManager.getView.mockReturnValue(mockWindowView);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'new-window-id');

            expect(mockWebContentsView.on).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(mockWebContentsView.on).toHaveBeenCalledWith(LOAD_FAILED, expect.any(Function));
            expect(mockWebContentsView.on).toHaveBeenCalledWith(RELOAD_VIEW, expect.any(Function));
            expect(mockBaseWindow.browserWindow.contentView.on).toHaveBeenCalledWith('bounds-changed', expect.any(Function));
            expect(mockBaseWindow.browserWindow.on).toHaveBeenCalledWith('focus', expect.any(Function));
            expect(mockBaseWindow.browserWindow.once).toHaveBeenCalledWith('show', expect.any(Function));
        });

        it('should show loading screen if needed', () => {
            const mockWindowView = {
                id: 'new-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
            };

            ViewManager.getView.mockReturnValue(mockWindowView);
            mockWebContentsView.needsLoadingScreen.mockReturnValue(true);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'new-window-id');

            expect(mockBaseWindow.showLoadingScreen).toHaveBeenCalled();
        });

        it('should handle loadURL failure', () => {
            const mockWindowView = {
                id: 'new-window-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
            };

            const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
            mockBaseWindow.browserWindow.loadURL.mockRejectedValue(new Error('Load failed'));

            ViewManager.getView.mockReturnValue(mockWindowView);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'new-window-id');

            expect(mockBaseWindow.browserWindow.loadURL).toHaveBeenCalled();
            consoleErrorSpy.mockRestore();
        });
    });

    describe('handleViewUpdated', () => {
        const popoutManager = new PopoutManager();

        it('should update window title for WINDOW type view', () => {
            const mockWindowView = {
                id: 'test-view-id',
                serverId: 'test-server-id',
                title: 'Updated Title',
                type: ViewType.WINDOW,
            };

            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);
            ViewManager.getView.mockReturnValue(mockWindowView);
            ViewManager.getViewTitle.mockReturnValue('Test Server - Updated Title');

            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'test-view-id');

            expect(mockBaseWindow.browserWindow.setTitle).toHaveBeenCalledWith('Test Server - Updated Title');
            expect(mockBaseWindow.browserWindow.webContents.send).toHaveBeenCalledWith(UPDATE_POPOUT_TITLE, 'test-view-id', 'Test Server - Updated Title');
        });

        it('should not update title for non-WINDOW type view', () => {
            const mockMainView = {
                id: 'test-view-id',
                serverId: 'test-server-id',
                title: 'Updated Title',
                type: ViewType.MAIN,
            };

            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);
            ViewManager.getView.mockReturnValue(mockMainView);

            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'test-view-id');

            expect(mockBaseWindow.browserWindow.setTitle).not.toHaveBeenCalled();
        });

        it('should not update title for non-existing window', () => {
            const mockWindowView = {
                id: 'test-view-id',
                serverId: 'test-server-id',
                title: 'Updated Title',
                type: ViewType.WINDOW,
            };

            ViewManager.getView.mockReturnValue(mockWindowView);

            // Create a fresh mock for this test to avoid interference from other tests
            const freshMockBaseWindow = {
                browserWindow: {
                    setTitle: jest.fn(),
                },
            };

            // Mock BaseWindow to return our fresh mock
            BaseWindow.mockImplementation(() => freshMockBaseWindow);

            // Don't add the window to popoutWindows, so it should not exist
            ViewManager.mockViewManager.emit(VIEW_TITLE_UPDATED, 'test-view-id');

            // The setTitle should not be called because the window doesn't exist in popoutWindows
            expect(freshMockBaseWindow.browserWindow.setTitle).not.toHaveBeenCalled();
        });
    });

    describe('handleViewRemoved', () => {
        const popoutManager = new PopoutManager();

        it('should close and remove window for existing viewId', () => {
            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);

            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'test-view-id');

            expect(WebContentsManager.removeView).toHaveBeenCalledWith('test-view-id');
            expect(mockBaseWindow.browserWindow.close).toHaveBeenCalled();
            expect(popoutManager.popoutWindows.has('test-view-id')).toBe(false);
        });

        it('should handle removal of non-existing window gracefully', () => {
            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'non-existing-view-id');

            expect(WebContentsManager.removeView).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.close).not.toHaveBeenCalled();
        });
    });

    describe('handleCanPopout', () => {
        const popoutManager = new PopoutManager();

        it('should return true when view limit is not reached', () => {
            ViewManager.isViewLimitReached.mockReturnValue(false);
            const result = popoutManager.handleCanPopout();
            expect(result).toBe(true);
        });

        it('should return false when view limit is reached', () => {
            ViewManager.isViewLimitReached.mockReturnValue(true);
            const result = popoutManager.handleCanPopout();
            expect(result).toBe(false);
        });
    });

    describe('handleOpenPopout', () => {
        const popoutManager = new PopoutManager();
        const mockEvent = {
            sender: {
                id: 123,
            },
        };
        const mockView = {
            id: 'test-view-id',
            serverId: 'test-server-id',
        };
        const mockServer = {
            id: 'test-server-id',
            name: 'Test Server',
        };
        const mockNewView = {
            id: 'new-popout-id',
            initialPath: '/test/path',
            serverId: 'test-server-id',
            type: ViewType.WINDOW,
        };

        beforeEach(() => {
            popoutManager.debouncePopout = false;
            jest.clearAllMocks();
        });

        afterAll(() => {
            jest.useRealTimers();
        });

        it('should create new popout view with path and props', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.createView.mockReturnValue(mockNewView);
            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {isRHS: true});
            expect(WebContentsManager.getViewByWebContentsId).toHaveBeenCalledWith(123);
            expect(ServerManager.getServer).toHaveBeenCalledWith('test-server-id');
            expect(ViewManager.createView).toHaveBeenCalledWith(mockServer, ViewType.WINDOW, '/test/path', 'test-view-id', {isRHS: true});
            expect(result).toBe('new-popout-id');
        });

        it('should return undefined when view not found', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);
            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(result).toBeUndefined();
            expect(ViewManager.createView).not.toHaveBeenCalled();
        });

        it('should return undefined when server not found', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(null);
            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(result).toBeUndefined();
            expect(ViewManager.createView).not.toHaveBeenCalled();
        });

        it('should return undefined when createView returns undefined', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.createView.mockReturnValue(undefined);
            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(result).toBeUndefined();
        });

        it('should return existing view id when view already exists', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.getViewsByServerId.mockReturnValue([mockNewView]);
            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(result).toBe('new-popout-id');
        });

        it('should debounce rapid popout requests using timeout', () => {
            jest.useFakeTimers();

            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.createView.mockReturnValue(mockNewView);

            // First call should succeed
            const firstResult = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(firstResult).toBe('new-popout-id');
            expect(ViewManager.createView).toHaveBeenCalledTimes(1);

            // Second call immediately after should be debounced
            const secondResult = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(secondResult).toBeUndefined();
            expect(ViewManager.createView).toHaveBeenCalledTimes(1);

            // Fast-forward past the timeout
            jest.advanceTimersByTime(1000);

            // Third call after timeout should succeed
            const thirdResult = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});
            expect(thirdResult).toBe('new-popout-id');
            expect(ViewManager.createView).toHaveBeenCalledTimes(2);
        });

        it('should use calls widget main view when calls widget requests popout', () => {
            const mainViewId = 'main-view-id';
            const mockMainView = {
                id: mainViewId,
                serverId: 'test-server-id',
            };

            CallsWidgetWindow.isCallsWidget.mockReturnValue(true);
            CallsWidgetWindow.mainViewId = mainViewId;
            WebContentsManager.getView.mockReturnValue(mockMainView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.createView.mockReturnValue(mockNewView);

            const result = popoutManager.handleOpenPopout(mockEvent, '/test/path', {});

            expect(CallsWidgetWindow.isCallsWidget).toHaveBeenCalledWith(123);
            expect(WebContentsManager.getView).toHaveBeenCalledWith(mainViewId);
            expect(WebContentsManager.getViewByWebContentsId).not.toHaveBeenCalled();
            expect(ServerManager.getServer).toHaveBeenCalledWith('test-server-id');
            expect(ViewManager.createView).toHaveBeenCalledWith(mockServer, ViewType.WINDOW, '/test/path', mainViewId, {});
            expect(result).toBe('new-popout-id');
        });
    });

    describe('handleSendToParent', () => {
        const popoutManager = new PopoutManager();
        const mockEvent = {
            sender: {
                id: 123,
            },
        };
        const mockWebContentsView = {
            id: 'test-view-id',
            serverId: 'test-server-id',
        };
        const mockView = {
            id: 'test-view-id',
            parentViewId: 'parent-view-id',
        };
        const mockParentView = {
            id: 'parent-view-id',
            sendToRenderer: jest.fn(),
        };

        beforeEach(() => {
            jest.clearAllMocks();
        });

        it('should send message to parent view', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockWebContentsView);
            ViewManager.getView.mockReturnValue(mockView);
            WebContentsManager.getView.mockReturnValue(mockParentView);
            popoutManager.handleSendToParent(mockEvent, 'test-channel', 'arg1', 'arg2');
            expect(WebContentsManager.getViewByWebContentsId).toHaveBeenCalledWith(123);
            expect(ViewManager.getView).toHaveBeenCalledWith('test-view-id');
            expect(WebContentsManager.getView).toHaveBeenCalledWith('parent-view-id');
            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith('message-from-popout', 'test-view-id', 'test-channel', 'arg1', 'arg2');
        });

        it('should not send message when webContentsView not found', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);
            popoutManager.handleSendToParent(mockEvent, 'test-channel', 'arg1');
            expect(ViewManager.getView).not.toHaveBeenCalled();
            expect(WebContentsManager.getView).not.toHaveBeenCalled();
        });

        it('should not send message when view has no parentViewId', () => {
            const mockViewWithoutParent = {
                ...mockView,
                parentViewId: undefined,
            };

            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockWebContentsView);
            ViewManager.getView.mockReturnValue(mockViewWithoutParent);
            popoutManager.handleSendToParent(mockEvent, 'test-channel', 'arg1');
            expect(WebContentsManager.getView).not.toHaveBeenCalled();
        });

        it('should not send message when parent view not found', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockWebContentsView);
            ViewManager.getView.mockReturnValue(mockView);
            WebContentsManager.getView.mockReturnValue(null);
            popoutManager.handleSendToParent(mockEvent, 'test-channel', 'arg1');
            expect(mockParentView.sendToRenderer).not.toHaveBeenCalled();
        });
    });

    describe('handleSendToPopout', () => {
        const popoutManager = new PopoutManager();
        const mockEvent = {
            sender: {
                id: 123,
            },
        };
        const mockSenderView = {
            id: 'parent-view-id',
            serverId: 'test-server-id',
        };
        const mockPopout = {
            id: 'popout-view-id',
            serverId: 'test-server-id',
            type: ViewType.WINDOW,
            parentViewId: 'parent-view-id',
        };
        const mockView = {
            id: 'popout-view-id',
            sendToRenderer: jest.fn(),
        };

        beforeEach(() => {
            CallsWidgetWindow.isCallsWidget.mockReturnValue(false);
            CallsWidgetWindow.mainViewId = undefined;
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockSenderView);
            ViewManager.getView.mockReturnValue(mockPopout);
            WebContentsManager.getView.mockReturnValue(mockView);
        });

        it('should send message to popout view from its parent', () => {
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1', 'arg2');
            expect(WebContentsManager.getViewByWebContentsId).toHaveBeenCalledWith(123);
            expect(ViewManager.getView).toHaveBeenCalledWith('popout-view-id');
            expect(WebContentsManager.getView).toHaveBeenCalledWith('popout-view-id');
            expect(mockView.sendToRenderer).toHaveBeenCalledWith('message-from-parent', 'test-channel', 'arg1', 'arg2');
        });

        it('should send message when calls widget is the sender for its main view', () => {
            CallsWidgetWindow.isCallsWidget.mockReturnValue(true);
            CallsWidgetWindow.mainViewId = 'parent-view-id';
            WebContentsManager.getView.mockImplementation((id) => (id === 'parent-view-id' ? mockSenderView : mockView));
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1');
            expect(WebContentsManager.getViewByWebContentsId).not.toHaveBeenCalled();
            expect(mockView.sendToRenderer).toHaveBeenCalledWith('message-from-parent', 'test-channel', 'arg1');
        });

        it('should not send message when sender is unknown', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(undefined);
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1');
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should not send message when sender is not the parent', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue({id: 'other-view-id', serverId: 'test-server-id'});
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1');
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should not send message when popout belongs to another server', () => {
            ViewManager.getView.mockReturnValue({...mockPopout, serverId: 'other-server-id'});
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1');
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should not send message when target is not a popout', () => {
            ViewManager.getView.mockReturnValue({...mockPopout, type: ViewType.MAIN});
            popoutManager.handleSendToPopout(mockEvent, 'popout-view-id', 'test-channel', 'arg1');
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should not send message when view not found', () => {
            ViewManager.getView.mockReturnValue(undefined);
            popoutManager.handleSendToPopout(mockEvent, 'non-existent-id', 'test-channel', 'arg1');
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
        });
    });

    describe('handleWindowClose', () => {
        it('should close the popout and notify the parent view', () => {
            const popoutManager = new PopoutManager();
            const mockParentView = {
                id: 'parent-view-id',
                sendToRenderer: jest.fn(),
            };
            const mockWindowView = {
                id: 'popout-view-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
                parentViewId: 'parent-view-id',
            };

            WebContentsManager.getViewByWebContentsId.mockReturnValue({id: 'popout-view-id'});
            ViewManager.getView.mockReturnValue(mockWindowView);
            WebContentsManager.getView.mockReturnValue(mockParentView);

            popoutManager.handleWindowClose({sender: {id: 100}});

            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith(POPOUT_CLOSED, 'popout-view-id');
            expect(ViewManager.removeView).toHaveBeenCalledWith('popout-view-id');
        });

        it('should do nothing when view is not a WINDOW type', () => {
            const popoutManager = new PopoutManager();

            WebContentsManager.getViewByWebContentsId.mockReturnValue({id: 'main-view-id'});
            ViewManager.getView.mockReturnValue({
                id: 'main-view-id',
                serverId: 'test-server-id',
                type: ViewType.MAIN,
            });

            popoutManager.handleWindowClose({sender: {id: 100}});

            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });
    });

    describe('handleUpdatePopoutTitleTemplate', () => {
        const popoutManager = new PopoutManager();

        beforeEach(() => {
            jest.clearAllMocks();
        });

        it('should call updateViewTitleTemplate when view is a popout', () => {
            const mockWebContentsView = {
                id: 'popout-view-id',
            };
            const mockEvent = {
                sender: {id: 456},
            };

            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockWebContentsView);
            ViewManager.getView.mockReturnValue({type: ViewType.WINDOW});

            popoutManager.handleUpdatePopoutTitleTemplate(mockEvent, '{channelName} - {teamName}');

            expect(WebContentsManager.getViewByWebContentsId).toHaveBeenCalledWith(456);
            expect(ViewManager.updateViewTitleTemplate).toHaveBeenCalledWith('popout-view-id', '{channelName} - {teamName}');
        });

        it('should not call updateViewTitleTemplate when view is not found', () => {
            const mockEvent = {
                sender: {id: 999},
            };

            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);

            popoutManager.handleUpdatePopoutTitleTemplate(mockEvent, '{channelName}');

            expect(ViewManager.updateViewTitleTemplate).not.toHaveBeenCalled();
        });

        it('should not call updateViewTitleTemplate when titleTemplate is not a string', () => {
            const mockEvent = {
                sender: {id: 456},
            };

            popoutManager.handleUpdatePopoutTitleTemplate(mockEvent, 123);

            expect(WebContentsManager.getViewByWebContentsId).not.toHaveBeenCalled();
            expect(ViewManager.updateViewTitleTemplate).not.toHaveBeenCalled();
        });

        it('should not call updateViewTitleTemplate when view is the main view', () => {
            const mockWebContentsView = {
                id: 'main-view-id',
            };
            const mockEvent = {
                sender: {id: 456},
            };

            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockWebContentsView);
            ViewManager.getView.mockReturnValue({type: ViewType.MAIN});

            popoutManager.handleUpdatePopoutTitleTemplate(mockEvent, '{channelName}');

            expect(ViewManager.updateViewTitleTemplate).not.toHaveBeenCalled();
        });
    });

    describe('handleClearCacheAndReload', () => {
        const popoutManager = new PopoutManager();

        beforeEach(() => {
            jest.clearAllMocks();
        });

        it('should call clearCacheAndReloadView when viewId is found', () => {
            const mockEvent = {
                sender: {
                    id: 123,
                },
            };

            popoutManager.popoutWindows.set('test-view-id', mockBaseWindow);

            const getViewIdSpy = jest.spyOn(popoutManager, 'getViewIdByWindowWebContentsId');
            getViewIdSpy.mockReturnValue('test-view-id');

            popoutManager.handleClearCacheAndReload(mockEvent);

            expect(WebContentsManager.clearCacheAndReloadView).toHaveBeenCalledWith('test-view-id');
        });

        it('should not call clearCacheAndReloadView when viewId is not found', () => {
            const mockEvent = {
                sender: {
                    id: 123,
                },
            };

            const getViewIdSpy = jest.spyOn(popoutManager, 'getViewIdByWindowWebContentsId');
            getViewIdSpy.mockReturnValue(undefined);

            popoutManager.handleClearCacheAndReload(mockEvent);

            expect(WebContentsManager.clearCacheAndReloadView).not.toHaveBeenCalled();
        });

        it('should not call clearCacheAndReloadView when viewId is null', () => {
            const mockEvent = {
                sender: {
                    id: 123,
                },
            };

            const getViewIdSpy = jest.spyOn(popoutManager, 'getViewIdByWindowWebContentsId');
            getViewIdSpy.mockReturnValue(null);

            popoutManager.handleClearCacheAndReload(mockEvent);

            expect(WebContentsManager.clearCacheAndReloadView).not.toHaveBeenCalled();
        });
    });

    describe('closeView', () => {
        const popoutManager = new PopoutManager();
        const mockParentView = {
            id: 'parent-view-id',
            sendToRenderer: jest.fn(),
        };

        it('should tell the parent view, then remove the view', () => {
            ViewManager.getView.mockReturnValue({
                id: 'popout-view-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
                parentViewId: 'parent-view-id',
            });
            WebContentsManager.getView.mockImplementation((id) => (id === 'parent-view-id' ? mockParentView : undefined));

            popoutManager.closeView('popout-view-id');

            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith(POPOUT_CLOSED, 'popout-view-id');
            expect(ViewManager.removeView).toHaveBeenCalledWith('popout-view-id');
            expect(mockParentView.sendToRenderer.mock.invocationCallOrder[0]).toBeLessThan(ViewManager.removeView.mock.invocationCallOrder[0]);
            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            WebContentsManager.getView.mockReset();
        });

        it('should remove a view that has no parent', () => {
            ViewManager.getView.mockReturnValue({id: 'popout-view-id', serverId: 'test-server-id', type: ViewType.WINDOW});
            WebContentsManager.getView.mockReturnValue(mockParentView);

            popoutManager.closeView('popout-view-id');

            expect(mockParentView.sendToRenderer).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('popout-view-id');
            WebContentsManager.getView.mockReset();
        });

        it('should remove a view whose parent is gone', () => {
            ViewManager.getView.mockReturnValue({
                id: 'popout-view-id',
                serverId: 'test-server-id',
                type: ViewType.WINDOW,
                parentViewId: 'parent-view-id',
            });
            WebContentsManager.getView.mockReturnValue(undefined);

            popoutManager.closeView('popout-view-id');

            expect(ViewManager.removeView).toHaveBeenCalledWith('popout-view-id');
        });
    });

    describe('the window of a list view', () => {
        let popoutManager;
        let views;
        let restoreOtherManagers;
        let build;
        let answer;

        const mainWebContents = {id: 1};
        const listView = {id: 'list-view-id', serverId: 'test-server-id', type: ViewType.WINDOW, boostedKind: 'dms'};

        // What the main window's page opened, as the window open handler passes it on
        const makeOpened = () => ({
            webContents: {isDestroyed: jest.fn(() => false), close: jest.fn()},
            webPreferences: {preload: '/preload/internalAPI.js'},
        });

        beforeEach(() => {
            restoreOtherManagers = silenceOtherManagers();

            views = [listView];
            ViewManager.getView.mockImplementation((id) => views.find((view) => view.id === id));
            MainWindow.get.mockReturnValue({webContents: mainWebContents, getPosition: jest.fn(() => [500, 500])});

            // The main window's page is asked, and answers when the test says so
            build = undefined;
            openInternalWindow.mockImplementation((host, page, callback) => {
                build = callback;
                return new Promise((resolve) => {
                    answer = resolve;
                });
            });

            popoutManager = new PopoutManager();
            popoutManager.onViewFurnished = jest.fn();
        });

        afterEach(() => {
            restoreOtherManagers();
            ViewManager.getView.mockReset();
            MainWindow.get.mockReset();
        });

        it('should be asked of the main window page, and not made before it answers', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            await flush();

            expect(openInternalWindow).toHaveBeenCalledTimes(1);
            expect(openInternalWindow).toHaveBeenCalledWith(mainWebContents, 'boosted.html?view=dms', expect.any(Function));
            expect(BaseWindow).not.toHaveBeenCalled();
            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(popoutManager.onViewFurnished).not.toHaveBeenCalled();
            expect(popoutManager.getWindow('list-view-id')).toBeUndefined();
        });

        it('should be asked for even without a main window, for the answer to say no', () => {
            MainWindow.get.mockReturnValue(undefined);

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');

            expect(openInternalWindow).toHaveBeenCalledWith(undefined, 'boosted.html?view=dms', expect.any(Function));
        });

        it('should be made around the page that the main window page opened, and not loaded again', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            const opened = makeOpened();

            const contents = build({...opened, show: true, width: 100});

            expect(BaseWindow).toHaveBeenCalledTimes(1);
            expect(BaseWindow).toHaveBeenCalledWith({
                x: 540,
                y: 540,
                width: 1180,
                height: 760,
                minWidth: 760,
                webContents: opened.webContents,
                webPreferences: opened.webPreferences,
            });
            expect(contents).toBe(mockBaseWindow.browserWindow.webContents);
            expect(popoutManager.getWindow('list-view-id')).toBe(mockBaseWindow);
            expect(performanceMonitor.registerView).toHaveBeenCalledWith('PopoutWindow-list-view-id', mockBaseWindow.browserWindow.webContents);
            expect(WebContentsManager.createView).toHaveBeenCalledWith(listView, mockBaseWindow);
            expect(mockWebContentsView.on).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(mockBaseWindow.browserWindow.loadURL).not.toHaveBeenCalled();
            expect(opened.webContents.close).not.toHaveBeenCalled();
            expect(popoutManager.onViewFurnished).toHaveBeenCalledTimes(1);
            expect(popoutManager.onViewFurnished).toHaveBeenCalledWith('list-view-id');

            // The answer that follows makes nothing more
            answer(true);
            await flush();
            expect(BaseWindow).toHaveBeenCalledTimes(1);
            expect(WebContentsManager.createView).toHaveBeenCalledTimes(1);
            expect(popoutManager.onViewFurnished).toHaveBeenCalledTimes(1);
            expect(mockBaseWindow.browserWindow.loadURL).not.toHaveBeenCalled();
        });

        it('should be shown once the page that was opened has loaded', () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            build(makeOpened());
            expect(mockBaseWindow.browserWindow.show).not.toHaveBeenCalled();

            mockBaseWindow.browserWindow.webContents.emit('did-finish-load');

            expect(mockBaseWindow.browserWindow.setTitle).toHaveBeenCalledWith('Direct messages - Mattermost');
            expect(mockBaseWindow.browserWindow.show).toHaveBeenCalled();
        });

        it('should show the loading screen if needed when made around the page that was opened', () => {
            mockWebContentsView.needsLoadingScreen.mockReturnValueOnce(true);
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');

            build(makeOpened());

            expect(mockBaseWindow.showLoadingScreen).toHaveBeenCalled();
        });

        it('should be made without a view furnished callback', () => {
            popoutManager.onViewFurnished = undefined;
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');

            expect(() => build(makeOpened())).not.toThrow();
            expect(popoutManager.getWindow('list-view-id')).toBe(mockBaseWindow);
        });

        it('should be made the usual way, and load its page, when the main window page did not open it', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            expect(BaseWindow).not.toHaveBeenCalled();

            answer(false);
            await flush();

            expect(BaseWindow).toHaveBeenCalledTimes(1);
            expect(BaseWindow).toHaveBeenCalledWith({x: 540, y: 540, width: 1180, height: 760, minWidth: 760});
            expect(popoutManager.getWindow('list-view-id')).toBe(mockBaseWindow);
            expect(WebContentsManager.createView).toHaveBeenCalledWith(listView, mockBaseWindow);
            expect(mockBaseWindow.browserWindow.loadURL).toHaveBeenCalledTimes(1);
            expect(mockBaseWindow.browserWindow.loadURL).toHaveBeenCalledWith('mattermost-desktop://renderer/boosted.html?view=dms');
            expect(popoutManager.onViewFurnished).toHaveBeenCalledTimes(1);
            expect(popoutManager.onViewFurnished).toHaveBeenCalledWith('list-view-id');

            mockBaseWindow.browserWindow.webContents.emit('did-finish-load');
            expect(mockBaseWindow.browserWindow.show).toHaveBeenCalled();
        });

        it('should not be made the usual way when its view was removed before the answer', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            views = [];

            answer(false);
            await flush();

            expect(BaseWindow).not.toHaveBeenCalled();
            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(popoutManager.onViewFurnished).not.toHaveBeenCalled();
        });

        it('should not be made at all when its view was removed before the page opened: the page is closed', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            views = [];
            const opened = makeOpened();

            const contents = build(opened);

            // The window open handler still gets the page it opened, which goes right after
            expect(contents).toBe(opened.webContents);
            expect(opened.webContents.close).not.toHaveBeenCalled();
            await new Promise((resolve) => setImmediate(resolve));
            expect(opened.webContents.close).toHaveBeenCalledTimes(1);

            answer(true);
            await flush();
            expect(BaseWindow).not.toHaveBeenCalled();
            expect(WebContentsManager.createView).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.loadURL).not.toHaveBeenCalled();
            expect(popoutManager.onViewFurnished).not.toHaveBeenCalled();
            expect(popoutManager.getWindow('list-view-id')).toBeUndefined();
        });

        it('should not close a page that is already gone when its view was removed before it opened', async () => {
            ViewManager.mockViewManager.emit(VIEW_CREATED, 'list-view-id');
            views = [];
            const opened = makeOpened();
            opened.webContents.isDestroyed.mockReturnValue(true);

            build(opened);
            await new Promise((resolve) => setImmediate(resolve));

            expect(opened.webContents.close).not.toHaveBeenCalled();
            expect(BaseWindow).not.toHaveBeenCalled();
        });

        it('should not concern an ordinary window, which is made at once and loads its own page', () => {
            const popout = {id: 'popout-view-id', serverId: 'test-server-id', type: ViewType.WINDOW};
            views = [popout];

            ViewManager.mockViewManager.emit(VIEW_CREATED, 'popout-view-id');

            expect(openInternalWindow).not.toHaveBeenCalled();
            expect(BaseWindow).toHaveBeenCalledTimes(1);
            expect(BaseWindow).toHaveBeenCalledWith({x: 540, y: 540});
            expect(popoutManager.getWindow('popout-view-id')).toBe(mockBaseWindow);
            expect(WebContentsManager.createView).toHaveBeenCalledWith(popout, mockBaseWindow);
            expect(mockBaseWindow.browserWindow.loadURL).toHaveBeenCalledWith('mattermost-desktop://renderer/popout.html');
            expect(popoutManager.onViewFurnished).toHaveBeenCalledWith('popout-view-id');
        });
    });

    describe('the last list view', () => {
        let popoutManager;
        let views;
        let webContentsViews;
        let restoreOtherManagers;

        // Opens the window of a view, as the view manager announces it, and returns what was made for it
        const open = (view) => {
            const webContents = {
                on: jest.fn(),
                off: jest.fn(),
                focus: jest.fn(),
                insertCSS: jest.fn(() => Promise.resolve('css-key')),
                removeInsertedCSS: jest.fn(() => Promise.resolve()),
                executeJavaScript: jest.fn(() => Promise.resolve()),
                isDestroyed: jest.fn(() => false),
            };
            const nativeView = {webContents, setBounds: jest.fn()};
            const webContentsView = {
                id: view.id,
                on: jest.fn(),
                off: jest.fn(),
                focus: jest.fn(),
                getWebContentsView: jest.fn(() => nativeView),
                needsLoadingScreen: jest.fn(() => false),
                isDestroyed: jest.fn(() => false),
            };
            views.push(view);
            webContentsViews.set(view.id, webContentsView);
            WebContentsManager.createView.mockReturnValue(webContentsView);
            const closeHandlers = mockBaseWindow.browserWindow.once.mock.calls.filter((call) => call[0] === 'close').length;
            ViewManager.mockViewManager.emit(VIEW_CREATED, view.id);
            const close = mockBaseWindow.browserWindow.once.mock.calls.filter((call) => call[0] === 'close')[closeHandlers][1];
            const handler = (event) => webContents.on.mock.calls.find((call) => call[0] === event)?.[1];
            return {webContents, nativeView, webContentsView, close, handler};
        };
        const listView = (id, boostedKind) => ({id, serverId: 'test-server-id', type: ViewType.WINDOW, boostedKind});

        beforeEach(() => {
            // Only this PopoutManager may answer here
            restoreOtherManagers = silenceOtherManagers();

            // The main window's page opens the page of a list window at once
            openInternalWindow.mockImplementation((host, page, build) => {
                build({webContents: {isDestroyed: jest.fn(() => false), close: jest.fn()}, webPreferences: {}});
                return Promise.resolve(true);
            });

            views = [];
            webContentsViews = new Map();
            ViewManager.getView.mockImplementation((id) => views.find((view) => view.id === id));
            ViewManager.getViewsByServerId.mockImplementation((serverId) => views.filter((view) => view.serverId === serverId));
            ViewManager.getMainView.mockReturnValue(undefined);
            ViewManager.promoteToMain.mockReturnValue(true);

            // As the view manager does: the view is forgotten, then announced as removed
            ViewManager.removeView.mockImplementation((id) => {
                views = views.filter((view) => view.id !== id);
                ViewManager.mockViewManager.emit(VIEW_REMOVED, id, 'test-server-id');
            });
            WebContentsManager.getView.mockImplementation((id) => webContentsViews.get(id));

            popoutManager = new PopoutManager();
        });

        afterEach(() => {
            restoreOtherManagers();
            ViewManager.getView.mockReset();
            ViewManager.getViewsByServerId.mockReset();
            ViewManager.getMainView.mockReset();
            ViewManager.promoteToMain.mockReset();
            ViewManager.removeView.mockReset();
            WebContentsManager.getView.mockReset();
            global.willAppQuit = false;
        });

        it('should become the main view when the application closes its window, which is closed', () => {
            const list = open(listView('list-view-id', 'dms'));

            popoutManager.closeView('list-view-id');

            expect(ViewManager.promoteToMain).toHaveBeenCalledWith('list-view-id');
            expect(ViewManager.removeView).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.contentView.removeChildView).toHaveBeenCalledWith(list.nativeView);
            expect(mockBaseWindow.browserWindow.close).toHaveBeenCalledTimes(1);
            expect(popoutManager.getWindow('list-view-id')).toBeUndefined();
        });

        it('should become the main view when its window closes and no main view exists', () => {
            const list = open(listView('list-view-id', 'dms'));

            list.close();

            expect(ViewManager.promoteToMain).toHaveBeenCalledWith('list-view-id');
            expect(ViewManager.removeView).not.toHaveBeenCalled();
            expect(WebContentsManager.removeView).not.toHaveBeenCalled();
        });

        it('should leave its window, which is forgotten and left to close by itself', () => {
            const list = open(listView('list-view-id', 'dms'));
            expect(popoutManager.getWindow('list-view-id')).toBe(mockBaseWindow);

            list.close();

            expect(mockBaseWindow.browserWindow.contentView.removeChildView).toHaveBeenCalledWith(list.nativeView);
            expect(popoutManager.getWindow('list-view-id')).toBeUndefined();
            expect(mockBaseWindow.browserWindow.close).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.contentView.removeChildView.mock.invocationCallOrder[0]).toBeLessThan(ViewManager.promoteToMain.mock.invocationCallOrder[0]);
        });

        it('should no longer be listened to for its window', () => {
            const list = open(listView('list-view-id', 'dms'));

            list.close();

            expect(list.webContentsView.off).toHaveBeenCalledWith(LOADSCREEN_END, expect.any(Function));
            expect(list.webContentsView.off).toHaveBeenCalledWith(LOAD_FAILED, expect.any(Function));
            expect(list.webContentsView.off).toHaveBeenCalledWith(RELOAD_VIEW, expect.any(Function));
            expect(mockBaseWindow.browserWindow.off).toHaveBeenCalledWith('focus', expect.any(Function));
            expect(mockBaseWindow.browserWindow.off).toHaveBeenCalledWith('close', list.close);
            expect(mockBaseWindow.browserWindow.contentView.off).toHaveBeenCalledWith('bounds-changed', expect.any(Function));
        });

        it('should be undressed: what its page got for the list window is taken off, now and for later pages', async () => {
            const list = open(listView('list-view-id', 'dms'));
            const dress = list.handler('dom-ready');
            const settle = list.handler('did-finish-load');
            dress();
            await flush();
            expect(list.webContents.insertCSS).toHaveBeenCalledTimes(1);

            list.close();

            expect(list.webContents.off).toHaveBeenCalledWith('dom-ready', dress);
            expect(list.webContents.off).toHaveBeenCalledWith('did-finish-load', settle);
            expect(list.webContents.removeInsertedCSS).toHaveBeenCalledWith('css-key');
            expect(list.webContents.executeJavaScript).toHaveBeenLastCalledWith(SIDEBAR_STOP_SCRIPT);
        });

        it('should be undressed without removing a style sheet that was never inserted', () => {
            const list = open(listView('list-view-id', 'channels'));

            list.close();

            expect(list.webContents.removeInsertedCSS).not.toHaveBeenCalled();
            expect(list.webContents.executeJavaScript).toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
        });

        it('should be undressed once only: a promoted view that is removed later has nothing left here', () => {
            const list = open(listView('list-view-id', 'dms'));
            list.close();
            list.webContents.executeJavaScript.mockClear();
            mockBaseWindow.browserWindow.close.mockClear();

            ViewManager.mockViewManager.emit(VIEW_REMOVED, 'list-view-id', 'test-server-id');

            expect(list.webContents.executeJavaScript).not.toHaveBeenCalled();
            expect(WebContentsManager.removeView).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.close).not.toHaveBeenCalled();
        });

        it('should become the main view on logout, and its window is closed', () => {
            const list = open(listView('list-view-id', 'dms'));

            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', false);

            expect(ViewManager.promoteToMain).toHaveBeenCalledWith('list-view-id');
            expect(ViewManager.removeView).not.toHaveBeenCalled();
            expect(mockBaseWindow.browserWindow.contentView.removeChildView).toHaveBeenCalledWith(list.nativeView);
            expect(mockBaseWindow.browserWindow.close).toHaveBeenCalledTimes(1);
            expect(list.webContents.executeJavaScript).toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
            expect(popoutManager.getWindow('list-view-id')).toBeUndefined();
        });

        it('should be the only one kept on logout: the list views before it are removed', () => {
            const dms = open(listView('dms-view-id', 'dms'));
            const channels = open(listView('channels-view-id', 'channels'));

            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', false);

            expect(ViewManager.removeView).toHaveBeenCalledTimes(1);
            expect(ViewManager.removeView).toHaveBeenCalledWith('dms-view-id');
            expect(WebContentsManager.removeView).toHaveBeenCalledWith('dms-view-id');
            expect(ViewManager.promoteToMain).toHaveBeenCalledTimes(1);
            expect(ViewManager.promoteToMain).toHaveBeenCalledWith('channels-view-id');
            expect(dms.webContents.executeJavaScript).not.toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
            expect(channels.webContents.executeJavaScript).toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
        });

        it('should not be touched by the logout of another server or by a login', () => {
            open(listView('list-view-id', 'dms'));

            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'other-server-id', false);
            ServerManager.mockServerManager.emit(SERVER_LOGGED_IN_CHANGED, 'test-server-id', true);

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should be removed, not promoted, when another list view exists', () => {
            const dms = open(listView('dms-view-id', 'dms'));
            open(listView('channels-view-id', 'channels'));

            dms.close();

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('dms-view-id');
            expect(dms.webContents.executeJavaScript).not.toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
        });

        it('should be promoted even when an ordinary window is still open', () => {
            const list = open(listView('list-view-id', 'dms'));
            open(listView('popout-view-id'));

            list.close();

            expect(ViewManager.promoteToMain).toHaveBeenCalledWith('list-view-id');
            expect(ViewManager.removeView).not.toHaveBeenCalled();
        });

        it('should be removed, not promoted, when a main view exists', () => {
            const list = open(listView('list-view-id', 'dms'));
            ViewManager.getMainView.mockReturnValue({id: 'main-view-id', serverId: 'test-server-id', type: ViewType.MAIN});

            list.close();

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('list-view-id');
            expect(list.webContents.executeJavaScript).not.toHaveBeenCalledWith(SIDEBAR_STOP_SCRIPT);
        });

        it('should be removed, not promoted, when the app is quitting', () => {
            const list = open(listView('list-view-id', 'dms'));
            global.willAppQuit = true;

            list.close();

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('list-view-id');
        });

        it('should be removed, not promoted, when its page is destroyed', () => {
            const list = open(listView('list-view-id', 'dms'));
            list.webContentsView.isDestroyed.mockReturnValue(true);

            list.close();

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('list-view-id');
        });

        it('should not concern an ordinary window, which is removed with its view', () => {
            const popout = open(listView('popout-view-id'));

            popout.close();

            expect(ViewManager.promoteToMain).not.toHaveBeenCalled();
            expect(ViewManager.removeView).toHaveBeenCalledWith('popout-view-id');
            expect(popout.webContents.executeJavaScript).not.toHaveBeenCalled();
        });
    });
});
