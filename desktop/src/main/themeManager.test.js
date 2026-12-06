// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {ipcMain} from 'electron';

import {
    DARK_MODE_CHANGE,
    RESET_THEME,
    SERVER_THEME_CHANGED,
    UPDATE_THEME,
} from 'common/communication';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';

import {ThemeManager} from './themeManager';

jest.mock('electron', () => {
    const EventEmitter = jest.requireActual('events');
    const mockIpcMain = new EventEmitter();
    mockIpcMain.handle = jest.fn((event, handler) => mockIpcMain.on(event, handler));

    return {
        ipcMain: mockIpcMain,
        mockIpcMain,
        nativeTheme: {
            themeSource: 'light',
        },
    };
});

jest.mock('common/config', () => ({
    themeSyncing: true,
}));

jest.mock('main/utils', () => ({
    isLightColor: jest.fn(),
}));

jest.mock('common/servers/serverManager', () => {
    const EventEmitter = jest.requireActual('events');
    const mockServerManager = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockServerManager.on(event, handler)),
        emit: jest.fn((event, ...args) => mockServerManager.emit(event, ...args)),
        getCurrentServer: jest.fn(),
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
        getViewsByServerId: jest.fn(),
        mockViewManager,
    };
});

describe('ThemeManager', () => {
    let themeManager;
    let mockWebContents;
    let mockWebContents2;

    beforeEach(() => {
        jest.clearAllMocks();

        const {EventEmitter} = jest.requireActual('events');

        mockWebContents = new EventEmitter();
        mockWebContents.send = jest.fn();
        mockWebContents.id = 1;

        mockWebContents2 = new EventEmitter();
        mockWebContents2.send = jest.fn();
        mockWebContents2.id = 2;

        // Mock ViewManager.getViewsByServerId to return empty array by default
        ViewManager.getViewsByServerId.mockReturnValue([]);

        themeManager = new ThemeManager();
    });

    afterEach(() => {
        // Clean up event listeners to avoid memory leaks
        ipcMain.removeAllListeners();
        ServerManager.mockServerManager.removeAllListeners();
        ViewManager.mockViewManager.removeAllListeners();
        jest.resetAllMocks();
    });

    describe('constructor', () => {
        it('should listen to theme changes of the server only', () => {
            expect(ServerManager.on).toHaveBeenCalledTimes(1);
            expect(ServerManager.on).toHaveBeenCalledWith(SERVER_THEME_CHANGED, themeManager.handleServerThemeChanged);
        });
    });

    describe('registerMainWindowView', () => {
        it('should add webContents to mainWindowViews', () => {
            themeManager.registerMainWindowView(mockWebContents);

            expect(themeManager.mainWindowViews.has(mockWebContents)).toBe(true);
        });

        it('should remove webContents from mainWindowViews when destroyed', () => {
            themeManager.registerMainWindowView(mockWebContents);

            // Emit the destroyed event
            mockWebContents.emit('destroyed');

            expect(themeManager.mainWindowViews.has(mockWebContents)).toBe(false);
        });
    });

    describe('registerPopoutView', () => {
        it('should add webContents to popoutViews for viewId', () => {
            const viewId = 'test-view-id';
            themeManager.registerPopoutView(mockWebContents, viewId);

            expect(themeManager.popoutViews.has(viewId)).toBe(true);
            expect(themeManager.popoutViews.get(viewId).has(mockWebContents)).toBe(true);
        });

        it('should remove webContents from popoutViews when destroyed', () => {
            const viewId = 'test-view-id';
            themeManager.registerPopoutView(mockWebContents, viewId);

            // Emit the destroyed event
            mockWebContents.emit('destroyed');

            expect(themeManager.popoutViews.get(viewId).has(mockWebContents)).toBe(false);
        });
    });

    describe('handleEmitConfiguration', () => {
        it('should send DARK_MODE_CHANGE to all main window views', () => {
            themeManager.registerMainWindowView(mockWebContents);
            themeManager.registerMainWindowView(mockWebContents2);

            const config = {darkMode: true};
            themeManager.handleEmitConfiguration({}, config);

            expect(mockWebContents.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, true);
            expect(mockWebContents2.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, true);
        });

        it('should send DARK_MODE_CHANGE to all popout views', () => {
            const viewId = 'test-view-id';
            themeManager.registerPopoutView(mockWebContents, viewId);
            themeManager.registerPopoutView(mockWebContents2, viewId);

            const config = {darkMode: false};
            themeManager.handleEmitConfiguration({}, config);

            expect(mockWebContents.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, false);
            expect(mockWebContents2.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, false);
        });

        it('should sync the server when themeSyncing is enabled', () => {
            ServerManager.getCurrentServer.mockReturnValue({id: 'server-1', theme: {primary: '#111111'}});
            const handleServerThemeChangedSpy = jest.spyOn(themeManager, 'handleServerThemeChanged');

            const config = {darkMode: true};
            themeManager.handleEmitConfiguration({}, config);

            expect(handleServerThemeChangedSpy).toHaveBeenCalledTimes(1);
            expect(handleServerThemeChangedSpy).toHaveBeenCalledWith('server-1');
        });

        it('should sync nothing when themeSyncing is enabled and there is no server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);
            const handleServerThemeChangedSpy = jest.spyOn(themeManager, 'handleServerThemeChanged');
            themeManager.registerMainWindowView(mockWebContents);

            const config = {darkMode: true};
            themeManager.handleEmitConfiguration({}, config);

            expect(handleServerThemeChangedSpy).not.toHaveBeenCalled();
            expect(mockWebContents.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, true);
        });

        it('should reset all themes when themeSyncing is disabled', () => {
            // Mock Config.themeSyncing to be false
            const Config = require('common/config');
            const originalThemeSyncing = Config.themeSyncing;
            Config.themeSyncing = false;

            try {
                themeManager.registerMainWindowView(mockWebContents);
                themeManager.registerPopoutView(mockWebContents2, 'test-view-id');

                const config = {darkMode: true};
                themeManager.handleEmitConfiguration({}, config);

                expect(mockWebContents.send).toHaveBeenCalledWith(RESET_THEME);
                expect(mockWebContents2.send).toHaveBeenCalledWith(RESET_THEME);
            } finally {
                // Restore original value
                Config.themeSyncing = originalThemeSyncing;
            }
        });

        it('should still send dark mode changes when themeSyncing is disabled', () => {
            // Mock Config.themeSyncing to be false
            const Config = require('common/config');
            const originalThemeSyncing = Config.themeSyncing;
            Config.themeSyncing = false;

            try {
                themeManager.registerMainWindowView(mockWebContents);
                themeManager.registerPopoutView(mockWebContents2, 'test-view-id');

                const config = {darkMode: false};
                themeManager.handleEmitConfiguration({}, config);

                expect(mockWebContents.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, false);
                expect(mockWebContents2.send).toHaveBeenCalledWith(DARK_MODE_CHANGE, false);
            } finally {
                // Restore original value
                Config.themeSyncing = originalThemeSyncing;
            }
        });
    });

    describe('handleServerThemeChanged', () => {
        beforeEach(() => {
            themeManager.registerMainWindowView(mockWebContents);
            themeManager.registerPopoutView(mockWebContents2, 'test-view-id');
        });

        it('should update main views when server theme changes', () => {
            const updateMainViewsSpy = jest.spyOn(themeManager, 'updateMainViews');
            const mockViews = [{id: 'test-view-id', type: 'window'}];
            ViewManager.getViewsByServerId.mockReturnValue(mockViews);

            themeManager.handleServerThemeChanged('test-server-id');

            expect(updateMainViewsSpy).toHaveBeenCalled();
        });

        it('should send UPDATE_THEME to popout views when server has theme', () => {
            const mockServer = {theme: {primary: '#123456'}};
            ServerManager.getServer.mockReturnValue(mockServer);
            const mockViews = [{id: 'test-view-id', type: 'window'}];
            ViewManager.getViewsByServerId.mockReturnValue(mockViews);

            themeManager.handleServerThemeChanged('test-server-id');

            expect(mockWebContents2.send).toHaveBeenCalledWith(UPDATE_THEME, mockServer.theme);
        });

        it('should send RESET_THEME to popout views when server has no theme', () => {
            ServerManager.getServer.mockReturnValue({theme: null});
            const mockViews = [{id: 'test-view-id', type: 'window'}];
            ViewManager.getViewsByServerId.mockReturnValue(mockViews);

            themeManager.handleServerThemeChanged('test-server-id');

            expect(mockWebContents2.send).toHaveBeenCalledWith(RESET_THEME);
        });

        it('should send RESET_THEME to popout views when server does not exist', () => {
            ServerManager.getServer.mockReturnValue(null);
            const mockViews = [{id: 'test-view-id', type: 'window'}];
            ViewManager.getViewsByServerId.mockReturnValue(mockViews);

            themeManager.handleServerThemeChanged('test-server-id');

            expect(mockWebContents2.send).toHaveBeenCalledWith(RESET_THEME);
        });

        it('should not send to popout views for different server', () => {
            const mockServer = {theme: {primary: '#123456'}};
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.getViewsByServerId.mockReturnValue([]);

            themeManager.handleServerThemeChanged('different-server-id');

            expect(mockWebContents2.send).not.toHaveBeenCalled();
        });
    });

    describe('updateMainViews', () => {
        beforeEach(() => {
            themeManager.registerMainWindowView(mockWebContents);
            themeManager.registerMainWindowView(mockWebContents2);
        });

        it('should send RESET_THEME when no current server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);

            themeManager.updateMainViews();

            expect(mockWebContents.send).toHaveBeenCalledWith(RESET_THEME);
            expect(mockWebContents2.send).toHaveBeenCalledWith(RESET_THEME);
        });

        it('should send RESET_THEME when server has no theme', () => {
            ServerManager.getCurrentServer.mockReturnValue({id: 'test-server-id', theme: null});

            themeManager.updateMainViews();

            expect(mockWebContents.send).toHaveBeenCalledWith(RESET_THEME);
            expect(mockWebContents2.send).toHaveBeenCalledWith(RESET_THEME);
        });

        it('should send UPDATE_THEME when server has theme', () => {
            const mockTheme = {primary: '#123456'};
            ServerManager.getCurrentServer.mockReturnValue({id: 'test-server-id', theme: mockTheme});

            themeManager.updateMainViews();

            expect(mockWebContents.send).toHaveBeenCalledWith(UPDATE_THEME, mockTheme);
            expect(mockWebContents2.send).toHaveBeenCalledWith(UPDATE_THEME, mockTheme);
        });
    });

    describe('handleGetTheme', () => {
        it('should return theme for popout view', () => {
            const viewId = 'test-view-id';
            const mockTheme = {primary: '#123456'};
            const mockServer = {theme: mockTheme};

            themeManager.registerPopoutView(mockWebContents, viewId);
            ServerManager.getServer.mockReturnValue(mockServer);

            const event = {sender: mockWebContents};
            const result = themeManager.handleGetTheme(event);

            expect(result).toBe(mockTheme);
        });

        it('should return undefined for popout view when server does not exist', () => {
            const viewId = 'test-view-id';

            themeManager.registerPopoutView(mockWebContents, viewId);
            ServerManager.getServer.mockReturnValue(null);

            const event = {sender: mockWebContents};
            const result = themeManager.handleGetTheme(event);

            expect(result).toBeUndefined();
        });

        it('should return theme for main window view', () => {
            const mockTheme = {primary: '#123456'};
            const mockServer = {theme: mockTheme};

            ServerManager.getCurrentServer.mockReturnValue(mockServer);

            const event = {sender: mockWebContents};
            const result = themeManager.handleGetTheme(event);

            expect(result).toBe(mockTheme);
        });

        it('should return undefined for main window when no current server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);

            const event = {sender: mockWebContents};
            const result = themeManager.handleGetTheme(event);

            expect(result).toBeUndefined();
        });

        it('should return undefined for main window when the server has no theme', () => {
            ServerManager.getCurrentServer.mockReturnValue({id: 'test-server-id'});

            const event = {sender: mockWebContents};
            const result = themeManager.handleGetTheme(event);

            expect(result).toBeUndefined();
        });
    });
});
