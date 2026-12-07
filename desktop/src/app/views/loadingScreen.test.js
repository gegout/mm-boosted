// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import MainWindow from 'app/mainWindow/mainWindow';
import {createInternalView} from 'app/views/internalView';
import {TOGGLE_LOADING_SCREEN_VISIBILITY} from 'common/communication';

import {LoadingScreen} from './loadingScreen';

jest.mock('electron', () => {
    const EventEmitter = jest.requireActual('events');
    const mockIpcMain = new EventEmitter();
    mockIpcMain.on = jest.fn();

    return {
        app: {
            emit: jest.fn(),
        },
        ipcMain: mockIpcMain,
    };
});
jest.mock('app/views/internalView', () => ({
    createInternalView: jest.fn(),
}));
jest.mock('main/performanceMonitor', () => ({
    registerView: jest.fn(),
    unregisterView: jest.fn(),
}));
jest.mock('main/utils', () => ({
    getLocalPreload: jest.fn(),
    getWindowBoundaries: jest.fn(),
}));
jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
    on: jest.fn(),
}));

let viewId = 1000;
const makeView = () => {
    const {EventEmitter} = jest.requireActual('events');
    const mockWebContents = new EventEmitter();
    mockWebContents.id = ++viewId;
    mockWebContents.send = jest.fn();
    mockWebContents.isLoading = jest.fn(() => false);
    mockWebContents.isDestroyed = jest.fn(() => false);
    mockWebContents.close = jest.fn();

    return {
        webContents: mockWebContents,
        setBounds: jest.fn(),
    };
};

// The view is handed over through a promise: let what waits for it run
const flushPromises = async () => {
    for (let i = 0; i < 10; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
};

// A view that is made only when the test says so
const makeViewLater = () => {
    const view = makeView();
    let give;
    createInternalView.mockImplementationOnce(() => new Promise((resolve) => {
        give = () => resolve(view);
    }));
    return {view, give: () => give()};
};

describe('main/views/loadingScreen', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        createInternalView.mockReset();
        createInternalView.mockImplementation(() => Promise.resolve(makeView()));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('show', () => {
        const mainWindow = {
            contentView: {
                addChildView: jest.fn(),
                children: [],
                on: jest.fn(),
            },
            webContents: {
                id: 123,
            },
            isDestroyed: jest.fn(() => false),
        };
        let loadingScreen;

        beforeEach(() => {
            mainWindow.contentView.children = [];
            mainWindow.isDestroyed.mockReturnValue(false);
            MainWindow.get.mockReturnValue(mainWindow);
            loadingScreen = new LoadingScreen(mainWindow);
        });

        it('should ask for a view in the process of the window page', async () => {
            loadingScreen.show();
            await flushPromises();

            expect(createInternalView).toHaveBeenCalledWith(mainWindow.webContents, 'loadingScreen.html', {transparent: true});
        });

        it('should ask for a view with a process of its own when the window is destroyed', async () => {
            mainWindow.isDestroyed.mockReturnValue(true);
            loadingScreen.show();
            await flushPromises();

            expect(createInternalView).toHaveBeenCalledWith(undefined, 'loadingScreen.html', {transparent: true});
            expect(mainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should add the loading screen view to the window once the view is made', async () => {
            const {view, give} = makeViewLater();
            loadingScreen.show();
            await flushPromises();

            expect(loadingScreen.view).toBeUndefined();
            expect(mainWindow.contentView.addChildView).not.toHaveBeenCalled();

            give();
            await flushPromises();

            expect(loadingScreen.view).toBe(view);
            expect(view.webContents.send).toHaveBeenCalledWith(TOGGLE_LOADING_SCREEN_VISIBILITY, true);
            expect(mainWindow.contentView.addChildView).toHaveBeenCalledWith(view);
            expect(view.setBounds).toHaveBeenCalled();
        });

        it('should add the loading screen view above the first view when the condition holds', async () => {
            loadingScreen.show(() => true);
            await flushPromises();

            expect(mainWindow.contentView.addChildView).toHaveBeenCalledWith(loadingScreen.view, 1);
        });

        it('should show a view that already exists without making another', async () => {
            loadingScreen.show();
            await flushPromises();
            const view = loadingScreen.view;
            view.webContents.send.mockClear();
            mainWindow.contentView.addChildView.mockClear();

            loadingScreen.show();
            await flushPromises();

            expect(createInternalView).toHaveBeenCalledTimes(1);
            expect(view.webContents.send).toHaveBeenCalledWith(TOGGLE_LOADING_SCREEN_VISIBILITY, true);
            expect(mainWindow.contentView.addChildView).toHaveBeenCalledWith(view);
        });

        it('should make one view for two requests made at the same time', async () => {
            const {view, give} = makeViewLater();
            loadingScreen.show();
            loadingScreen.show();
            give();
            await flushPromises();

            expect(createInternalView).toHaveBeenCalledTimes(1);
            expect(loadingScreen.view).toBe(view);
        });

        it('should not show the loading screen if fade() is called while the view is being made', async () => {
            const {view, give} = makeViewLater();
            loadingScreen.show();
            loadingScreen.fade();
            give();
            await flushPromises();

            expect(view.webContents.send).not.toHaveBeenCalledWith(TOGGLE_LOADING_SCREEN_VISIBILITY, true);
            expect(mainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should not show the loading screen if the view is handed over destroyed', async () => {
            const {view, give} = makeViewLater();
            view.webContents.isDestroyed.mockReturnValue(true);
            loadingScreen.show();
            give();
            await flushPromises();

            expect(view.webContents.send).not.toHaveBeenCalled();
            expect(mainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });

        it('should not show the loading screen if the window was destroyed while the view was being made', async () => {
            const {view, give} = makeViewLater();
            loadingScreen.show();
            mainWindow.isDestroyed.mockReturnValue(true);
            give();
            await flushPromises();

            expect(view.webContents.send).not.toHaveBeenCalled();
            expect(mainWindow.contentView.addChildView).not.toHaveBeenCalled();
        });
    });

    describe('fade', () => {
        const mainWindow = {
            contentView: {
                addChildView: jest.fn(),
                on: jest.fn(),
            },
            webContents: {
                id: 123,
            },
            isDestroyed: jest.fn(() => false),
        };
        let loadingScreen;

        beforeEach(async () => {
            jest.clearAllMocks();
            loadingScreen = new LoadingScreen(mainWindow);
            loadingScreen.show();
            await flushPromises();
            loadingScreen.view.webContents.send.mockClear();
        });

        it('should send the fade event when webContents is alive', () => {
            loadingScreen.fade();

            expect(loadingScreen.view.webContents.send).toHaveBeenCalledWith(TOGGLE_LOADING_SCREEN_VISIBILITY, false);
        });

        it('should not send the fade event when webContents is destroyed', () => {
            loadingScreen.view.webContents.isDestroyed.mockReturnValue(true);

            loadingScreen.fade();

            expect(loadingScreen.view.webContents.send).not.toHaveBeenCalled();
        });

        it('should not throw when webContents is undefined during teardown', () => {
            loadingScreen.view.webContents = undefined;

            expect(() => loadingScreen.fade()).not.toThrow();
        });

        it('should still leave the visible state when webContents is undefined', () => {
            const webContents = loadingScreen.view.webContents;
            loadingScreen.view.webContents = undefined;
            loadingScreen.fade();

            loadingScreen.view.webContents = webContents;
            loadingScreen.fade();

            // The second fade is only a no-op if the first one advanced out of VISIBLE.
            expect(webContents.send).not.toHaveBeenCalled();
        });
    });

    describe('fade fallback', () => {
        const mainWindow = {
            contentView: {
                addChildView: jest.fn(),
                removeChildView: jest.fn(),
                on: jest.fn(),
            },
            webContents: {
                id: 123,
            },
            isDestroyed: jest.fn(() => false),
            focus: jest.fn(),
        };
        let loadingScreen;

        beforeEach(async () => {
            loadingScreen = new LoadingScreen(mainWindow);
            loadingScreen.show();
            await flushPromises();
        });

        it('should remove the loading screen if the renderer never reports the end of the fade', () => {
            loadingScreen.fade();

            jest.advanceTimersByTime(4999);
            expect(mainWindow.contentView.removeChildView).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            expect(mainWindow.contentView.removeChildView).toHaveBeenCalledWith(loadingScreen.view);
        });

        it('should not remove the loading screen when it is shown again during the fade', async () => {
            loadingScreen.fade();
            loadingScreen.show();
            expect(jest.getTimerCount()).toBe(0);
            await flushPromises();

            jest.advanceTimersByTime(5000);

            expect(mainWindow.contentView.removeChildView).not.toHaveBeenCalled();
        });

        it('should restart the fallback when a reload fades the loading screen again', async () => {
            loadingScreen.fade();
            jest.advanceTimersByTime(2000);
            loadingScreen.show();
            await flushPromises();
            loadingScreen.fade();

            jest.advanceTimersByTime(4999);
            expect(mainWindow.contentView.removeChildView).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            expect(mainWindow.contentView.removeChildView).toHaveBeenCalledTimes(1);
        });

        it('should cancel the fallback when the renderer reports the end of the fade', () => {
            loadingScreen.fade();
            loadingScreen.handleAnimationFinished();
            expect(jest.getTimerCount()).toBe(1); // only the timer that releases the view is left

            jest.advanceTimersByTime(5000);

            expect(mainWindow.contentView.removeChildView).toHaveBeenCalledTimes(1);
        });

        it('should not remove the loading screen after it has been destroyed', () => {
            loadingScreen.fade();
            loadingScreen.destroy();
            expect(jest.getTimerCount()).toBe(0);

            jest.advanceTimersByTime(5000);

            expect(mainWindow.contentView.removeChildView).not.toHaveBeenCalled();
        });
    });

    describe('release', () => {
        const mainWindow = {
            contentView: {
                addChildView: jest.fn(),
                removeChildView: jest.fn(),
                on: jest.fn(),
            },
            webContents: {id: 1},
            isDestroyed: jest.fn(() => false),
            focus: jest.fn(),
        };

        it('should not have a view before the loading screen is first shown', () => {
            const loadingScreen = new LoadingScreen(mainWindow);
            expect(loadingScreen.view).toBeUndefined();
            expect(createInternalView).not.toHaveBeenCalled();
        });

        it('should close the view a while after the loading screen has gone, and make a new one when shown again', async () => {
            const loadingScreen = new LoadingScreen(mainWindow);
            const register = jest.fn();
            loadingScreen.registerThemeManager(register);
            loadingScreen.show();
            await flushPromises();
            const first = loadingScreen.view;
            expect(register).toHaveBeenCalledWith(first.webContents);
            loadingScreen.fade();
            loadingScreen.handleAnimationFinished();
            expect(first.webContents.close).not.toHaveBeenCalled();
            jest.advanceTimersByTime(30000);
            expect(first.webContents.close).toHaveBeenCalled();
            expect(loadingScreen.view).toBeUndefined();

            loadingScreen.show();
            await flushPromises();
            expect(createInternalView).toHaveBeenCalledTimes(2);
            expect(loadingScreen.view).toBeDefined();
            expect(loadingScreen.view).not.toBe(first);
            expect(register).toHaveBeenCalledWith(loadingScreen.view.webContents);
        });

        it('should keep the view when the loading screen is shown again before it is released', async () => {
            const loadingScreen = new LoadingScreen(mainWindow);
            loadingScreen.show();
            await flushPromises();
            const first = loadingScreen.view;
            loadingScreen.fade();
            loadingScreen.handleAnimationFinished();
            jest.advanceTimersByTime(10000);
            loadingScreen.show();
            await flushPromises();
            jest.advanceTimersByTime(60000);
            expect(first.webContents.close).not.toHaveBeenCalled();
            expect(loadingScreen.view).toBe(first);
            expect(createInternalView).toHaveBeenCalledTimes(1);
        });
    });
});
