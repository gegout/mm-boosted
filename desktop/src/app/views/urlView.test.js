// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {createInternalView} from 'app/views/internalView';
import {SET_URL_FOR_URL_VIEW, UPDATE_URL_VIEW_WIDTH} from 'common/communication';

import {URLView} from './urlView';

import {ipcMain} from 'electron';

jest.mock('electron', () => {
    const EventEmitter = jest.requireActual('events');
    const mockIpcMain = new EventEmitter();

    return {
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
        setBackgroundColor: jest.fn(),
        setBounds: jest.fn(),
        setVisible: jest.fn(),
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

describe('main/views/urlView', () => {
    const parent = {
        contentView: {
            addChildView: jest.fn(),
            removeChildView: jest.fn(),
            children: [],
        },
        webContents: {
            id: 123,
        },
        isDestroyed: jest.fn(() => false),
        getBounds: jest.fn(() => ({x: -7, y: -7, width: 1296, height: 688})),
        getContentBounds: jest.fn(() => ({x: 0, y: 0, width: 1280, height: 672})),
    };

    beforeEach(() => {
        parent.isDestroyed.mockReturnValue(false);
        createInternalView.mockReset();
        createInternalView.mockImplementation(() => Promise.resolve(makeView()));
    });

    it('should show the url and show the view', async () => {
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        await flushPromises();

        expect(createInternalView).toHaveBeenCalledWith(parent.webContents, 'urlView.html', {transparent: true});
        expect(parent.contentView.addChildView).toHaveBeenCalledWith(urlView.urlView);
        expect(urlView.urlView.webContents.send).toHaveBeenCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.com');
        expect(urlView.urlView.setVisible).toHaveBeenLastCalledWith(true);
        urlView.destroy();
    });

    it('should position the view using content bounds, not window bounds', async () => {
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        await flushPromises();

        ipcMain.emit(UPDATE_URL_VIEW_WIDTH, {sender: {id: urlView.urlView.webContents.id}}, 800);

        expect(urlView.urlView.setBounds).toHaveBeenCalledWith(expect.objectContaining({
            y: 652,
        }));
        urlView.destroy();
    });

    it('should ignore a width that does not come from its own view', async () => {
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        await flushPromises();

        ipcMain.emit(UPDATE_URL_VIEW_WIDTH, {sender: {id: parent.webContents.id}}, 800);

        expect(urlView.urlView.setBounds).not.toHaveBeenCalled();
        urlView.destroy();
    });

    it('should ignore a width that comes while the view is being made', async () => {
        const {view, give} = makeViewLater();
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        ipcMain.emit(UPDATE_URL_VIEW_WIDTH, {sender: {id: view.webContents.id}}, 800);
        expect(view.setBounds).not.toHaveBeenCalled();

        give();
        await flushPromises();
        urlView.destroy();
    });

    it('should not have a view until a link is shown', () => {
        const urlView = new URLView(parent);
        expect(urlView.urlView).toBeUndefined();
        expect(createInternalView).not.toHaveBeenCalled();
    });

    it('should send the url once the view is made', async () => {
        const {view, give} = makeViewLater();
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        await flushPromises();
        expect(urlView.urlView).toBeUndefined();
        expect(view.webContents.send).not.toHaveBeenCalled();

        give();
        await flushPromises();
        expect(urlView.urlView).toBe(view);
        expect(view.webContents.send).toHaveBeenCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.com');
        expect(view.setVisible).toHaveBeenLastCalledWith(true);
        urlView.destroy();
    });

    it('should show nothing when the link is left while the view is being made', async () => {
        const {view, give} = makeViewLater();
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        urlView.show('');
        give();
        await flushPromises();

        expect(view.webContents.send).not.toHaveBeenCalled();
        expect(view.setVisible).not.toHaveBeenCalledWith(true);
        urlView.destroy();
    });

    it('should make one view for two links shown at the same time, and show the latest', async () => {
        const {view, give} = makeViewLater();
        const urlView = new URLView(parent);

        urlView.show('https://example.com/first');
        urlView.show('https://example.com/second');
        give();
        await flushPromises();

        expect(createInternalView).toHaveBeenCalledTimes(1);
        expect(urlView.urlView).toBe(view);
        expect(view.webContents.send).toHaveBeenCalledTimes(1);
        expect(view.webContents.send).toHaveBeenCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.com/second');
        expect(view.setVisible).toHaveBeenLastCalledWith(true);
        urlView.destroy();
    });

    it('should show nothing when the view is handed over destroyed', async () => {
        const {view, give} = makeViewLater();
        view.webContents.isDestroyed.mockReturnValue(true);
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        give();
        await flushPromises();

        expect(view.webContents.send).not.toHaveBeenCalled();
        expect(view.setVisible).not.toHaveBeenCalledWith(true);
        urlView.destroy();
    });

    it('should show nothing when the window was destroyed while the view was being made', async () => {
        const {view, give} = makeViewLater();
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        parent.isDestroyed.mockReturnValue(true);
        give();
        await flushPromises();

        expect(parent.contentView.addChildView).not.toHaveBeenCalled();
        expect(view.webContents.send).not.toHaveBeenCalled();
        expect(view.setVisible).not.toHaveBeenCalledWith(true);
        urlView.destroy();
    });

    it('should ask for a view with a process of its own when the window is destroyed', async () => {
        parent.isDestroyed.mockReturnValue(true);
        const urlView = new URLView(parent);

        urlView.show('https://example.com');
        await flushPromises();

        expect(createInternalView).toHaveBeenCalledWith(undefined, 'urlView.html', {transparent: true});
        urlView.destroy();
    });

    it('should close the view a minute after the last link, and not before', async () => {
        jest.useFakeTimers();
        const urlView = new URLView(parent);
        const register = jest.fn();
        urlView.registerThemeManager(register);
        urlView.show('https://example.com');
        await flushPromises();
        const first = urlView.urlView;
        expect(register).toHaveBeenCalledWith(first.webContents);
        urlView.show('');
        jest.advanceTimersByTime(30000);
        urlView.show('https://example.com/again');
        await flushPromises();
        urlView.show('');
        jest.advanceTimersByTime(59000);
        expect(first.webContents.close).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1000);
        expect(first.webContents.close).toHaveBeenCalled();
        expect(urlView.urlView).toBeUndefined();
        expect(createInternalView).toHaveBeenCalledTimes(1);
        jest.useRealTimers();
    });

    it('should survive a width for a new view after an earlier link timed out and its view was closed', async () => {
        jest.useFakeTimers();
        const urlView = new URLView(parent);
        const before = ipcMain.listenerCount(UPDATE_URL_VIEW_WIDTH);
        urlView.show('https://example.com');
        await flushPromises();
        const first = urlView.urlView;

        // Nobody leaves the link: the view hides by itself, then is closed a minute later.
        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(first.webContents.close).toHaveBeenCalled();
        expect(ipcMain.listenerCount(UPDATE_URL_VIEW_WIDTH)).toBe(before);
        delete first.webContents;

        urlView.show('https://example.com/again');
        await flushPromises();
        const second = urlView.urlView;
        expect(second).not.toBe(first);
        expect(() => ipcMain.emit(UPDATE_URL_VIEW_WIDTH, {sender: {id: second.webContents.id}}, 800)).not.toThrow();
        expect(second.setBounds).toHaveBeenCalled();
        expect(ipcMain.listenerCount(UPDATE_URL_VIEW_WIDTH)).toBe(before + 1);
        urlView.destroy();
        expect(ipcMain.listenerCount(UPDATE_URL_VIEW_WIDTH)).toBe(before);
        jest.useRealTimers();
    });
});
