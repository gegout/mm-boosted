// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {getDoNotDisturb as getDarwinDoNotDisturb} from 'macos-notification-state';

import MainWindow from 'app/mainWindow/mainWindow';
import {createInternalView} from 'app/views/internalView';
import {CLOSE_DOWNLOADS_DROPDOWN_MENU} from 'common/communication';
import {DOWNLOADS_DROPDOWN_FULL_WIDTH, DOWNLOADS_DROPDOWN_MENU_FULL_HEIGHT, DOWNLOADS_DROPDOWN_MENU_FULL_WIDTH, TAB_BAR_HEIGHT} from 'common/utils/constants';

import performanceMonitor from 'main/performanceMonitor';
import ThemeManager from 'main/themeManager';

import {DownloadsDropdownMenuView} from './downloadsDropdownMenuView';

jest.mock('main/utils', () => ({
    getLocalPreload: (file) => file,
}));
jest.mock('electron', () => {
    class NotificationMock {
        static isSupported = jest.fn();
        static didConstruct = jest.fn();
        constructor() {
            NotificationMock.didConstruct();
        }
        on = jest.fn();
        show = jest.fn();
        click = jest.fn();
        close = jest.fn();
    }
    return {
        app: {
            getAppPath: () => '',
            getPath: jest.fn(() => '/valid/downloads/path'),
        },
        ipcMain: {
            emit: jest.fn(),
            handle: jest.fn(),
            on: jest.fn(),
            removeHandler: jest.fn(),
            removeListener: jest.fn(),
        },
        Notification: NotificationMock,
    };
});
jest.mock('macos-notification-state', () => ({
    getDoNotDisturb: jest.fn(),
}));
jest.mock('main/downloadsManager', () => ({}));
jest.mock('app/mainWindow/modals/modalManager', () => ({
    on: jest.fn(),
}));
jest.mock('main/performanceMonitor', () => ({
    registerView: jest.fn(),
    unregisterView: jest.fn(),
}));
jest.mock('app/views/internalView', () => ({
    createInternalView: jest.fn(),
}));
jest.mock('app/mainWindow/mainWindow', () => ({
    on: jest.fn(),
    get: jest.fn(),
    getBounds: jest.fn(),
    sendToRenderer: jest.fn(),
}));
jest.mock('main/themeManager', () => ({
    registerMainWindowView: jest.fn(),
}));
jest.mock('fs', () => ({
    existsSync: jest.fn().mockReturnValue(false),
    readFileSync: jest.fn().mockImplementation((text) => text),
    writeFile: jest.fn(),
}));

let viewId = 1000;
const makeView = () => ({
    setBackgroundColor: jest.fn(),
    webContents: {
        id: ++viewId,
        focus: jest.fn(),
        send: jest.fn(),
        isDestroyed: jest.fn(() => false),
        close: jest.fn(),
    },
    setBounds: jest.fn(),
});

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

describe('main/views/DownloadsDropdownMenuView', () => {
    const mainWindow = {
        contentView: {addChildView: jest.fn(), removeChildView: jest.fn()},
        webContents: {id: 1},
    };

    beforeEach(() => {
        MainWindow.get.mockReturnValue(mainWindow);
        MainWindow.getBounds.mockReturnValue({width: 800, height: 600, x: 0, y: 0});
        getDarwinDoNotDisturb.mockReturnValue(false);
        createInternalView.mockReset();
        createInternalView.mockImplementation(() => Promise.resolve(makeView()));
    });

    describe('getBounds', () => {
        it('should be placed top-left inside the downloads dropdown if coordinates not used', () => {
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            expect(downloadsDropdownMenuView.getBounds(800, DOWNLOADS_DROPDOWN_MENU_FULL_WIDTH, DOWNLOADS_DROPDOWN_MENU_FULL_HEIGHT)).toStrictEqual({x: 800 - DOWNLOADS_DROPDOWN_FULL_WIDTH - DOWNLOADS_DROPDOWN_MENU_FULL_WIDTH, y: TAB_BAR_HEIGHT, width: DOWNLOADS_DROPDOWN_MENU_FULL_WIDTH, height: DOWNLOADS_DROPDOWN_MENU_FULL_HEIGHT});
        });
    });

    it('should change the view bounds based on open/closed state', async () => {
        const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
        downloadsDropdownMenuView.init();
        downloadsDropdownMenuView.bounds = {width: 400, height: 300};
        downloadsDropdownMenuView.handleOpen();
        await flushPromises();
        expect(downloadsDropdownMenuView.view.setBounds).toBeCalledWith(downloadsDropdownMenuView.bounds);
        expect(downloadsDropdownMenuView.view.webContents.focus).toBeCalled();
        downloadsDropdownMenuView.handleClose();
        expect(downloadsDropdownMenuView.view.setBounds).toHaveBeenLastCalledWith({width: 0, height: 0, x: expect.any(Number), y: expect.any(Number)});
    });

    describe('view', () => {
        it('should not have a view until the menu is opened', () => {
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            expect(downloadsDropdownMenuView.view).toBeUndefined();
            expect(createInternalView).not.toBeCalled();
        });

        it('should ask for a view in the process of the main window page, and show it once it is made', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            expect(createInternalView).toBeCalledWith(mainWindow.webContents, 'downloadsDropdownMenu.html', {transparent: true});
            expect(downloadsDropdownMenuView.open).toBe(true);
            expect(downloadsDropdownMenuView.view).toBeUndefined();

            give();
            await flushPromises();
            expect(downloadsDropdownMenuView.view).toBe(view);
            expect(view.setBackgroundColor).toBeCalledWith('#00000000');
            expect(performanceMonitor.registerView).toBeCalledWith('DownloadsDropdownMenuView', view.webContents);
            expect(ThemeManager.registerMainWindowView).toBeCalledWith(view.webContents);
            expect(mainWindow.contentView.addChildView).toBeCalledWith(view);
            expect(view.setBounds).toBeCalledWith(downloadsDropdownMenuView.bounds);
            expect(view.webContents.focus).toBeCalled();
        });

        it('should show nothing when the menu is closed while the view is being made', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            downloadsDropdownMenuView.handleClose();
            give();
            await flushPromises();

            expect(downloadsDropdownMenuView.open).toBe(false);
            expect(view.setBounds).toBeCalledTimes(1);
            expect(view.setBounds).toBeCalledWith({width: 0, height: 0, x: expect.any(Number), y: expect.any(Number)});
            expect(view.webContents.focus).not.toBeCalled();
            expect(view.webContents.send).not.toBeCalled();
        });

        it('should show nothing when the view is handed over destroyed', async () => {
            const {view, give} = makeViewLater();
            view.webContents.isDestroyed.mockReturnValue(true);
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            give();
            await flushPromises();

            expect(view.webContents.focus).not.toBeCalled();
            expect(view.webContents.send).not.toBeCalled();
        });

        it('should make one view for two requests made at the same time', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            downloadsDropdownMenuView.handleClose();
            downloadsDropdownMenuView.handleOpen();
            give();
            await flushPromises();

            expect(createInternalView).toBeCalledTimes(1);
            expect(downloadsDropdownMenuView.view).toBe(view);
            expect(view.setBounds).toHaveBeenLastCalledWith(downloadsDropdownMenuView.bounds);
            expect(view.webContents.focus).toBeCalled();
        });

        it('should not make another view when it is opened again', async () => {
            const downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            await flushPromises();
            const view = downloadsDropdownMenuView.view;
            downloadsDropdownMenuView.handleClose();
            downloadsDropdownMenuView.handleOpen();
            await flushPromises();

            expect(createInternalView).toBeCalledTimes(1);
            expect(downloadsDropdownMenuView.view).toBe(view);
            expect(view.setBounds).toHaveBeenLastCalledWith(downloadsDropdownMenuView.bounds);
        });
    });

    describe('handleModalOpen', () => {
        let downloadsDropdownMenuView;

        beforeEach(async () => {
            downloadsDropdownMenuView = new DownloadsDropdownMenuView();
            downloadsDropdownMenuView.init();
            downloadsDropdownMenuView.handleOpen();
            await flushPromises();
        });

        it('should close the menu when a server modal opens', () => {
            downloadsDropdownMenuView.handleModalOpen(true);
            expect(downloadsDropdownMenuView.open).toBe(false);
            expect(MainWindow.sendToRenderer).toBeCalledWith(CLOSE_DOWNLOADS_DROPDOWN_MENU);
        });

        it('should keep the menu open for a global modal', () => {
            downloadsDropdownMenuView.handleModalOpen(false);
            expect(downloadsDropdownMenuView.open).toBe(true);
        });
    });
});
