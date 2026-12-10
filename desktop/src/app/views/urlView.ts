// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {BrowserWindow, IpcMainEvent, WebContents, WebContentsView} from 'electron';
import {ipcMain} from 'electron';

import {createInternalView} from 'app/views/internalView';
import {SET_URL_FOR_URL_VIEW, UPDATE_URL_VIEW_WIDTH} from 'common/communication';
import {Logger} from 'common/log';
import {SECOND} from 'common/utils/constants';
import performanceMonitor from 'main/performanceMonitor';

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

    // The view lives in the process of the window's own page (see internalView.ts). Making it
    // takes a moment, so whoever asks gets it later; two requests share one view.
    private ensureView = (): Promise<WebContentsView> => {
        clearTimeout(this.releaseTimeout);
        delete this.releaseTimeout;
        if (this.urlView && !this.urlView.webContents?.isDestroyed?.()) {
            return Promise.resolve(this.urlView);
        }
        if (!this.making) {
            this.making = createInternalView(this.parent.isDestroyed() ? undefined : this.parent.webContents, 'urlView.html', {transparent: true}).then((view) => {
                delete this.making;
                if (this.destroyed) {
                    // The window went away while the view was being made: nobody will release it.
                    view.webContents.close();
                    return view;
                }
                this.urlView = view;
                view.setVisible(false);
                performanceMonitor.registerView(`URLView-${view.webContents.id}`, view.webContents);
                this.themeRegistrations.forEach((register) => register(view.webContents));
                if (!this.parent.isDestroyed()) {
                    this.parent.contentView.addChildView(view);
                }
                return view;
            });
        }
        return this.making;
    };

    private making?: Promise<WebContentsView>;
    private destroyed = false;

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

            // What is on screen is decided by the latest request: one that was replaced or
            // cancelled while its view was being made does nothing.
            let view: WebContentsView | undefined;
            let cancelled = false;

            // Every way out of this request goes through here, so its listener never outlives
            // it: one left behind would be called for a later view, with this one long closed.
            const hideView = () => {
                delete this.urlViewCancel;
                ipcMain.removeListener(UPDATE_URL_VIEW_WIDTH, adjustWidth);

                view?.setVisible(false);
                clearTimeout(this.releaseTimeout);
                this.releaseTimeout = setTimeout(this.release, RELEASE_AFTER_MS);
            };

            const adjustWidth = (event: IpcMainEvent, width: number) => {
                log.silly('showURLView.adjustWidth', {width});

                const boundaries = this.parent.isDestroyed() ? undefined : this.parent.getContentBounds();
                if (!boundaries || !view?.webContents || view.webContents.isDestroyed() || event.sender?.id !== view.webContents.id) {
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
                cancelled = true;
                clearTimeout(timeout);
                hideView();
            };
            this.urlViewCancel = cancel;

            this.ensureView().then((made) => {
                if (cancelled || this.urlView !== made || made.webContents.isDestroyed() || this.parent.isDestroyed()) {
                    return;
                }
                view = made;
                if (!this.isViewInFront(made)) {
                    this.parent.contentView.addChildView(made);
                }

                // The view is handed over with its page loaded: the page asks for the width once
                // it has the address.
                made.webContents.send(SET_URL_FOR_URL_VIEW, urlString);
                made.setVisible(true);
            });
        }
    };

    destroy = () => {
        this.destroyed = true;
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
