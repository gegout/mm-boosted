// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {BrowserWindow, IpcMainEvent, WebContents} from 'electron';
import {ipcMain, WebContentsView} from 'electron';

import {SET_URL_FOR_URL_VIEW, UPDATE_URL_VIEW_WIDTH} from 'common/communication';
import {Logger} from 'common/log';
import {SECOND} from 'common/utils/constants';
import performanceMonitor from 'main/performanceMonitor';
import {getLocalPreload} from 'main/utils';

const log = new Logger('URLView');

const URL_VIEW_DURATION = 10 * SECOND;
const URL_VIEW_HEIGHT = 20;

// The page that shows a link's address has a renderer process of its own (about 16 MiB per window),
// so it exists only from the first link the pointer rests on until a while after the last one.
const RELEASE_AFTER_MS = 60 * SECOND;

export class URLView {
    private parent: BrowserWindow;
    private urlView?: WebContentsView;
    private releaseTimeout?: NodeJS.Timeout;
    private themeRegistrations: Array<(webContents: WebContents) => void> = [];
    private urlViewCancel?: () => void;

    constructor(parent: BrowserWindow) {
        this.parent = parent;
    }

    private ensureView = () => {
        clearTimeout(this.releaseTimeout);
        delete this.releaseTimeout;
        if (this.urlView && !this.urlView.webContents?.isDestroyed?.()) {
            return this.urlView;
        }
        const view = new WebContentsView({webPreferences: {preload: getLocalPreload('internalAPI.js')}});
        this.urlView = view;
        view.setBackgroundColor('#00000000');
        view.setVisible(false);
        performanceMonitor.registerView(`URLView-${this.parent.webContents.id}`, view.webContents);
        this.themeRegistrations.forEach((register) => register(view.webContents));
        view.webContents.loadURL('mattermost-desktop://renderer/urlView.html');
        this.parent.contentView.addChildView(view);
        return view;
    };

    private release = () => {
        clearTimeout(this.releaseTimeout);
        delete this.releaseTimeout;
        const view = this.urlView;
        delete this.urlView;
        if (!view?.webContents || view.webContents.isDestroyed?.()) {
            return;
        }
        if (!this.parent.isDestroyed?.()) {
            this.parent.contentView.removeChildView?.(view);
        }
        performanceMonitor.unregisterView(view.webContents.id);
        view.webContents.close();
    };

    show = (url: URL | string) => {
        log.silly('showURLView');

        if (this.urlViewCancel) {
            this.urlViewCancel();
        }

        if (url && url !== '') {
            const urlString = typeof url === 'string' ? url : url.toString();

            const view = this.ensureView();
            if (!this.isViewInFront(view)) {
                this.parent.contentView.addChildView(view);
            }

            if (view.webContents.isLoading?.()) {
                // A view made for this link: its page asks for the width once it has the address
                view.webContents.once('did-finish-load', () => {
                    if (this.urlView === view && this.urlViewCancel === cancel && !view.webContents.isDestroyed()) {
                        view.webContents.send(SET_URL_FOR_URL_VIEW, urlString);
                        view.setVisible(true);
                    }
                });
            } else {
                view.webContents.send(SET_URL_FOR_URL_VIEW, urlString);
                view.setVisible(true);
            }

            const boundaries = this.parent.getContentBounds();

            const hideView = () => {
                delete this.urlViewCancel;

                view.setVisible(false);
                clearTimeout(this.releaseTimeout);
                this.releaseTimeout = setTimeout(this.release, RELEASE_AFTER_MS);
            };

            const adjustWidth = (event: IpcMainEvent, width: number) => {
                log.silly('showURLView.adjustWidth', {width});

                if (!boundaries) {
                    return;
                }

                const bounds = {
                    x: 0,
                    y: boundaries.height - URL_VIEW_HEIGHT,
                    width: width + 5, // add some padding to ensure that we don't cut off the border
                    height: URL_VIEW_HEIGHT,
                };

                log.silly('showURLView.setBounds', boundaries, bounds);
                view.setBounds(bounds);
            };

            ipcMain.on(UPDATE_URL_VIEW_WIDTH, adjustWidth);

            const timeout = setTimeout(hideView,
                URL_VIEW_DURATION);

            const cancel = () => {
                clearTimeout(timeout);
                ipcMain.removeListener(UPDATE_URL_VIEW_WIDTH, adjustWidth);
                hideView();
            };
            this.urlViewCancel = cancel;
        }
    };

    destroy = () => {
        this.urlViewCancel?.();
        this.release();
    };

    registerThemeManager = (register: (webContents: WebContents) => void) => {
        this.themeRegistrations.push(register);
        if (this.urlView) {
            register(this.urlView.webContents);
        }
    };

    private isViewInFront = (view: WebContentsView) => {
        const index = this.parent.contentView.children.indexOf(view);
        const front = this.parent.contentView.children.length - 1;
        return index === front;
    };
}
