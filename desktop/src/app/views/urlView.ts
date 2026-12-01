// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {BrowserWindow, IpcMainEvent, WebContents} from 'electron';
import {ipcMain, WebContentsView} from 'electron';

import {SET_URL_FOR_URL_VIEW, UPDATE_URL_VIEW_WIDTH} from 'common/communication';
import {Logger} from 'common/log';
import {HELPER_VIEW_IDLE_DESTROY_MS, SECOND} from 'common/utils/constants';
import performanceMonitor from 'main/performanceMonitor';
import {getLocalPreload} from 'main/utils';

const log = new Logger('URLView');

const URL_VIEW_DURATION = 10 * SECOND;
const URL_VIEW_HEIGHT = 20;

export class URLView {
    private parent: BrowserWindow;
    private urlView?: WebContentsView;
    private urlViewCancel?: () => void;
    private releaseTimeout?: NodeJS.Timeout;
    private themeRegister?: (webContents: WebContents) => void;

    constructor(parent: BrowserWindow) {
        this.parent = parent;

        // The renderer for the address preview is created the first time a link
        // is hovered (ensureView) and freed once the preview has been hidden for
        // a while, instead of living for the whole session.
    }

    private ensureView = () => {
        if (this.urlView && !this.urlView.webContents.isDestroyed?.()) {
            return this.urlView;
        }
        log.debug('ensureView: creating address preview renderer');
        const view = new WebContentsView({webPreferences: {preload: getLocalPreload('internalAPI.js')}});
        view.setBackgroundColor('#00000000');
        this.themeRegister?.(view.webContents);
        view.webContents.loadURL('mattermost-desktop://renderer/urlView.html');

        this.parent.contentView.addChildView(view);
        performanceMonitor.registerView(`URLView-${this.parent.webContents.id}`, view.webContents);
        this.urlView = view;
        return view;
    };

    private scheduleRelease = () => {
        clearTimeout(this.releaseTimeout);
        this.releaseTimeout = setTimeout(this.release, HELPER_VIEW_IDLE_DESTROY_MS);
        this.releaseTimeout.unref?.();
    };

    private release = () => {
        delete this.releaseTimeout;
        if (!this.urlView || this.urlViewCancel) {
            return;
        }
        log.debug('release: freeing idle address preview renderer');
        const view = this.urlView;
        this.urlView = undefined;
        if (!this.parent.isDestroyed?.()) {
            this.parent.contentView.removeChildView(view);
        }
        if (!view.webContents.isDestroyed?.()) {
            performanceMonitor.unregisterView(view.webContents.id);
            view.webContents.close();
        }
    };

    show = (url: URL | string) => {
        log.silly('showURLView');

        if (this.urlViewCancel) {
            this.urlViewCancel();
        }

        if (url && url !== '') {
            const urlString = typeof url === 'string' ? url : url.toString();

            clearTimeout(this.releaseTimeout);
            const view = this.ensureView();
            if (!this.isViewInFront(view)) {
                this.parent.contentView.addChildView(view);
            }

            // A freshly created renderer cannot take the address until its page has loaded.
            if (view.webContents.isLoading?.()) {
                view.webContents.once('did-finish-load', () => {
                    if (this.urlView === view && this.urlViewCancel && !view.webContents.isDestroyed?.()) {
                        view.webContents.send(SET_URL_FOR_URL_VIEW, urlString);
                    }
                });
            } else {
                view.webContents.send(SET_URL_FOR_URL_VIEW, urlString);
            }
            view.setVisible(true);

            const boundaries = this.parent.getContentBounds();

            const hideView = () => {
                delete this.urlViewCancel;

                this.urlView?.setVisible(false);
                this.scheduleRelease();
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
                this.urlView?.setBounds(bounds);
            };

            ipcMain.on(UPDATE_URL_VIEW_WIDTH, adjustWidth);

            const timeout = setTimeout(hideView,
                URL_VIEW_DURATION);

            this.urlViewCancel = () => {
                clearTimeout(timeout);
                ipcMain.removeListener(UPDATE_URL_VIEW_WIDTH, adjustWidth);
                hideView();
            };
        }
    };

    destroy = () => {
        clearTimeout(this.releaseTimeout);
        if (this.urlView) {
            performanceMonitor.unregisterView(this.urlView.webContents.id);
            this.urlView.webContents.close();
        }
    };

    registerThemeManager = (register: (webContents: WebContents) => void) => {
        this.themeRegister = register;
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
