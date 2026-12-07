// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {getDoNotDisturb as getDarwinDoNotDisturb} from 'macos-notification-state';

import MainWindow from 'app/mainWindow/mainWindow';
import {createInternalView} from 'app/views/internalView';
import {DOWNLOADS_DROPDOWN_FULL_WIDTH, DOWNLOADS_DROPDOWN_HEIGHT, DROPDOWN_PREPARED_DESTROY_MS, TAB_BAR_HEIGHT} from 'common/utils/constants';
import downloadsManager from 'main/downloadsManager';

import performanceMonitor from 'main/performanceMonitor';
import ThemeManager from 'main/themeManager';

import {DownloadsDropdownView} from './downloadsDropdownView';

jest.mock('main/utils', () => ({
    getLocalPreload: (file) => file,
}));
jest.mock('fs', () => ({
    existsSync: jest.fn().mockReturnValue(false),
    readFileSync: jest.fn().mockImplementation((text) => text),
    writeFile: jest.fn(),
}));
jest.mock('macos-notification-state', () => ({
    getDoNotDisturb: jest.fn(),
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
jest.mock('main/downloadsManager', () => ({
    getDownloads: jest.fn(),
    getIsOpen: jest.fn(),
    onOpen: jest.fn(),
    onClose: jest.fn(),
}));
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

describe('main/views/DownloadsDropdownView', () => {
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

        // The downloads manager is what knows whether the dropdown is open
        downloadsManager.getIsOpen.mockReturnValue(false);
        downloadsManager.onOpen.mockImplementation(() => downloadsManager.getIsOpen.mockReturnValue(true));
        downloadsManager.onClose.mockImplementation(() => downloadsManager.getIsOpen.mockReturnValue(false));
    });
    describe('getBounds', () => {
        it('should be placed far right when window is large enough', () => {
            const downloadsDropdownView = new DownloadsDropdownView();
            expect(downloadsDropdownView.getBounds(800, DOWNLOADS_DROPDOWN_FULL_WIDTH, DOWNLOADS_DROPDOWN_HEIGHT)).toStrictEqual({x: 800 - DOWNLOADS_DROPDOWN_FULL_WIDTH, y: TAB_BAR_HEIGHT, width: DOWNLOADS_DROPDOWN_FULL_WIDTH, height: DOWNLOADS_DROPDOWN_HEIGHT});
        });
        it('should be placed left if window is very small', () => {
            const downloadsDropdownView = new DownloadsDropdownView();
            expect(downloadsDropdownView.getBounds(500, DOWNLOADS_DROPDOWN_FULL_WIDTH, DOWNLOADS_DROPDOWN_HEIGHT)).toStrictEqual({x: 0, y: TAB_BAR_HEIGHT, width: DOWNLOADS_DROPDOWN_FULL_WIDTH, height: DOWNLOADS_DROPDOWN_HEIGHT});
        });
    });

    it('should change the view bounds based on open/closed state', async () => {
        const downloadsDropdownView = new DownloadsDropdownView();
        downloadsDropdownView.init();
        downloadsDropdownView.bounds = {width: 400, height: 300};
        downloadsDropdownView.handleOpen();
        await flushPromises();
        expect(downloadsDropdownView.view.setBounds).toHaveBeenLastCalledWith(downloadsDropdownView.bounds);
        expect(downloadsDropdownView.view.webContents.focus).toBeCalled();
        downloadsDropdownView.handleClose();
        expect(downloadsDropdownView.view.setBounds).toHaveBeenLastCalledWith({width: 0, height: 0, x: expect.any(Number), y: expect.any(Number)});
    });

    describe('view', () => {
        it('should not have a view until the dropdown is opened', () => {
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            expect(downloadsDropdownView.view).toBeUndefined();
            expect(createInternalView).not.toBeCalled();
        });

        it('should ask for a view in the process of the main window page, hidden until it is shown', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handlePrepare();
            expect(createInternalView).toBeCalledWith(mainWindow.webContents, 'downloadsDropdown.html', {transparent: true});
            expect(downloadsDropdownView.view).toBeUndefined();

            give();
            await flushPromises();
            expect(downloadsDropdownView.view).toBe(view);
            expect(view.setBackgroundColor).toBeCalledWith('#00000000');
            expect(performanceMonitor.registerView).toBeCalledWith('DownloadsDropdownView', view.webContents);
            expect(ThemeManager.registerMainWindowView).toBeCalledWith(view.webContents);
            expect(view.setBounds).toBeCalledTimes(1);
            expect(view.setBounds).toBeCalledWith({width: 0, height: 0, x: expect.any(Number), y: expect.any(Number)});
            expect(mainWindow.contentView.addChildView).toBeCalledWith(view);
            expect(view.webContents.focus).not.toBeCalled();
        });

        it('should show nothing when the dropdown is closed while the view is being made', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handleOpen();
            downloadsDropdownView.handleClose();
            give();
            await flushPromises();

            expect(view.setBounds).toBeCalledTimes(1);
            expect(view.setBounds).toBeCalledWith({width: 0, height: 0, x: expect.any(Number), y: expect.any(Number)});
            expect(view.webContents.focus).not.toBeCalled();
            expect(view.webContents.send).not.toBeCalled();
        });

        it('should show nothing when the view is handed over destroyed', async () => {
            const {view, give} = makeViewLater();
            view.webContents.isDestroyed.mockReturnValue(true);
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handleOpen();
            give();
            await flushPromises();

            expect(view.webContents.focus).not.toBeCalled();
            expect(view.webContents.send).not.toBeCalled();
        });

        it('should make one view when the dropdown is prepared and opened at the same time', async () => {
            const {view, give} = makeViewLater();
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handlePrepare();
            downloadsDropdownView.handleOpen();
            downloadsDropdownView.handleOpen();
            give();
            await flushPromises();

            expect(createInternalView).toBeCalledTimes(1);
            expect(downloadsDropdownView.view).toBe(view);
            expect(view.setBounds).toHaveBeenLastCalledWith(downloadsDropdownView.bounds);
            expect(view.webContents.focus).toBeCalled();
        });

        it('should not make another view when it is opened again', async () => {
            const downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handleOpen();
            await flushPromises();
            const view = downloadsDropdownView.view;
            downloadsDropdownView.handleClose();
            downloadsDropdownView.handleOpen();
            await flushPromises();

            expect(createInternalView).toBeCalledTimes(1);
            expect(downloadsDropdownView.view).toBe(view);
            expect(view.setBounds).toHaveBeenLastCalledWith(downloadsDropdownView.bounds);
        });

        describe('prepared', () => {
            beforeEach(() => {
                jest.useFakeTimers();
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it('should free a prepared view that is never opened', async () => {
                const downloadsDropdownView = new DownloadsDropdownView();
                downloadsDropdownView.init();
                downloadsDropdownView.handlePrepare();
                await flushPromises();
                const view = downloadsDropdownView.view;
                expect(view).toBeDefined();

                jest.advanceTimersByTime(DROPDOWN_PREPARED_DESTROY_MS - 1);
                expect(view.webContents.close).not.toBeCalled();
                jest.advanceTimersByTime(1);
                expect(view.webContents.close).toBeCalled();
                expect(downloadsDropdownView.view).toBeUndefined();
            });

            it('should keep a prepared view that was opened while it was being made', async () => {
                const {view, give} = makeViewLater();
                const downloadsDropdownView = new DownloadsDropdownView();
                downloadsDropdownView.init();
                downloadsDropdownView.handlePrepare();
                downloadsDropdownView.handleOpen();
                give();
                await flushPromises();

                expect(jest.getTimerCount()).toBe(0);
                jest.advanceTimersByTime(DROPDOWN_PREPARED_DESTROY_MS);
                expect(view.webContents.close).not.toBeCalled();
                expect(downloadsDropdownView.view).toBe(view);
            });
        });
    });

    describe('handleModalOpen', () => {
        let downloadsDropdownView;

        beforeEach(async () => {
            downloadsDropdownView = new DownloadsDropdownView();
            downloadsDropdownView.init();
            downloadsDropdownView.handleOpen();
            await flushPromises();
            mainWindow.contentView.addChildView.mockClear();
        });

        it('should move the dropdown back on top when a server modal opens while it is open', () => {
            downloadsManager.getIsOpen.mockReturnValue(true);
            downloadsDropdownView.handleModalOpen(true);
            expect(mainWindow.contentView.addChildView).toBeCalledWith(downloadsDropdownView.view);
        });

        it('should not move the dropdown when it is closed', () => {
            downloadsManager.getIsOpen.mockReturnValue(false);
            downloadsDropdownView.handleModalOpen(true);
            expect(mainWindow.contentView.addChildView).not.toBeCalled();
        });

        it('should not move the dropdown for a global modal', () => {
            downloadsManager.getIsOpen.mockReturnValue(true);
            downloadsDropdownView.handleModalOpen(false);
            expect(mainWindow.contentView.addChildView).not.toBeCalled();
        });
    });
});
