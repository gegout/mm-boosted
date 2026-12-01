// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {SET_URL_FOR_URL_VIEW, UPDATE_URL_VIEW_WIDTH} from 'common/communication';
import {HELPER_VIEW_IDLE_DESTROY_MS} from 'common/utils/constants';

import {URLView} from './urlView';

import {ipcMain} from 'electron';

jest.mock('electron', () => {
    const EventEmitter = jest.requireActual('events');
    const mockIpcMain = new EventEmitter();

    return {
        ipcMain: mockIpcMain,
        WebContentsView: jest.fn().mockImplementation(() => {
            const {EventEmitter} = jest.requireActual('events');
            const mockWebContents = new EventEmitter();
            mockWebContents.send = jest.fn();
            mockWebContents.loadURL = jest.fn();
            mockWebContents.close = jest.fn();
            mockWebContents.isLoading = jest.fn(() => false);
            mockWebContents.isDestroyed = jest.fn(() => false);

            return {
                webContents: mockWebContents,
                setBackgroundColor: jest.fn(),
                setBounds: jest.fn(),
                setVisible: jest.fn(),
            };
        }),
    };
});

jest.mock('main/performanceMonitor', () => ({
    registerView: jest.fn(),
    unregisterView: jest.fn(),
}));
jest.mock('main/utils', () => ({
    getLocalPreload: jest.fn(),
    getWindowBoundaries: jest.fn(),
}));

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
        getBounds: jest.fn(() => ({x: -7, y: -7, width: 1296, height: 688})),
        getContentBounds: jest.fn(() => ({x: 0, y: 0, width: 1280, height: 672})),
    };

    it('should show the url and show the view', () => {
        const urlView = new URLView(parent);

        urlView.show('https://example.com');

        expect(urlView.urlView.webContents.send).toHaveBeenCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.com');
        expect(urlView.urlView.setVisible).toHaveBeenCalledWith(true);
    });

    it('should not create a renderer until a link is hovered', () => {
        const urlView = new URLView(parent);
        expect(urlView.urlView).toBeUndefined();

        urlView.show('');
        expect(urlView.urlView).toBeUndefined();
    });

    it('should send the url once a freshly created renderer has loaded', () => {
        const urlView = new URLView(parent);
        const {WebContentsView} = jest.requireMock('electron');
        WebContentsView.mockImplementationOnce(() => {
            const {EventEmitter} = jest.requireActual('events');
            const webContents = new EventEmitter();
            webContents.send = jest.fn();
            webContents.loadURL = jest.fn();
            webContents.close = jest.fn();
            webContents.isLoading = jest.fn(() => true);
            webContents.isDestroyed = jest.fn(() => false);
            return {webContents, setBackgroundColor: jest.fn(), setBounds: jest.fn(), setVisible: jest.fn()};
        });

        urlView.show('https://example.com');
        expect(urlView.urlView.webContents.send).not.toHaveBeenCalled();

        urlView.urlView.webContents.emit('did-finish-load');
        expect(urlView.urlView.webContents.send).toHaveBeenCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.com');
    });

    describe('idle release', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('should free the renderer once the preview has been hidden for a while', () => {
            const urlView = new URLView(parent);
            urlView.show('https://example.com');
            const view = urlView.urlView;

            // The link is no longer hovered: the preview hides, then its renderer is freed.
            urlView.show('');
            expect(view.setVisible).toHaveBeenLastCalledWith(false);
            jest.advanceTimersByTime(HELPER_VIEW_IDLE_DESTROY_MS - 1);
            expect(urlView.urlView).toBe(view);

            jest.advanceTimersByTime(1);
            expect(view.webContents.close).toHaveBeenCalled();
            expect(parent.contentView.removeChildView).toHaveBeenCalledWith(view);
            expect(urlView.urlView).toBeUndefined();
        });

        it('should reuse the renderer when another link is hovered before the release', () => {
            const urlView = new URLView(parent);
            urlView.show('https://example.com');
            const view = urlView.urlView;
            urlView.show('');
            jest.advanceTimersByTime(HELPER_VIEW_IDLE_DESTROY_MS - 1);

            urlView.show('https://example.org');
            jest.advanceTimersByTime(5000);
            expect(urlView.urlView).toBe(view);
            expect(view.webContents.close).not.toHaveBeenCalled();
            expect(view.webContents.send).toHaveBeenLastCalledWith(SET_URL_FOR_URL_VIEW, 'https://example.org');
        });
    });

    it('should position the view using content bounds, not window bounds', () => {
        const urlView = new URLView(parent);

        urlView.show('https://example.com');

        ipcMain.emit(UPDATE_URL_VIEW_WIDTH, {}, 800);

        expect(urlView.urlView.setBounds).toHaveBeenCalledWith(expect.objectContaining({
            y: 652,
        }));
    });
});
