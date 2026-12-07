// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents, BrowserWindow, WebContentsView} from 'electron';
import {ipcMain, app} from 'electron';

import {createInternalView} from 'app/views/internalView';
import {LOADING_SCREEN_ANIMATION_FINISHED, TOGGLE_LOADING_SCREEN_VISIBILITY} from 'common/communication';
import {Logger} from 'common/log';
import performanceMonitor from 'main/performanceMonitor';
import {getWindowBoundaries} from 'main/utils';

enum LoadingScreenState {
    VISIBLE = 1,
    FADING = 2,
    HIDDEN = 3,
}

// The renderer's fade-out sequence takes about 3 seconds at most
const FADE_FALLBACK_TIMEOUT_MS = 5000;

// The loading screen is only on screen while a server view loads, so the view exists only while
// it is needed and for a short time afterwards, in case it is needed again at once.
const RELEASE_AFTER_MS = 30000;

const log = new Logger('LoadingScreen');

export class LoadingScreen {
    private view?: WebContentsView;
    private releaseTimeout?: NodeJS.Timeout;
    private themeRegistrations: Array<(webContents: WebContents) => void> = [];
    private state: LoadingScreenState;
    private parent: BrowserWindow;
    private fadeFallbackTimeout?: NodeJS.Timeout;

    constructor(parent: BrowserWindow) {
        this.state = LoadingScreenState.HIDDEN;
        this.parent = parent;

        parent.contentView.on('bounds-changed', this.setBounds);
        ipcMain.on(LOADING_SCREEN_ANIMATION_FINISHED, this.handleAnimationFinished);
    }

    /**
     * Loading Screen
     */

    show = (condition?: () => boolean) => {
        this.clearFadeFallback();
        clearTimeout(this.releaseTimeout);
        delete this.releaseTimeout;
        this.state = LoadingScreenState.VISIBLE;
        this.ensureView().then((view) => {
            // Asked to go again, or gone, while the view was being made
            if (this.view !== view || this.state !== LoadingScreenState.VISIBLE || view.webContents.isDestroyed() || this.parent.isDestroyed()) {
                return;
            }

            // The view is handed over with its page loaded.
            view.webContents.send(TOGGLE_LOADING_SCREEN_VISIBILITY, true);

            // Electron does a weird thing where even if the index is undefined, it will not add the view on top properly
            if (condition?.()) {
                this.parent.contentView.addChildView(view, 1);
            } else {
                this.parent.contentView.addChildView(view);
            }
            this.setBounds();
        });
    };

    fade = () => {
        if (this.state === LoadingScreenState.VISIBLE) {
            log.debug('fade: fading loading screen');
            this.state = LoadingScreenState.FADING;
            const webContents = this.view?.webContents;
            if (webContents && !webContents.isDestroyed()) {
                webContents.send(TOGGLE_LOADING_SCREEN_VISIBILITY, false);
            }

            // The renderer only reports the end of the fade through a chain of one-shot CSS events,
            // so never leave the view on top of the window if one of them is missed
            this.fadeFallbackTimeout = setTimeout(() => {
                log.warn('fade: animation did not finish in time, removing loading screen');
                this.handleAnimationFinished();
            }, FADE_FALLBACK_TIMEOUT_MS);
        }
    };

    destroy = () => {
        this.destroyed = true;
        this.clearFadeFallback();
        ipcMain.off(LOADING_SCREEN_ANIMATION_FINISHED, this.handleAnimationFinished);
        this.release();
    };

    registerThemeManager = (register: (webContents: WebContents) => void) => {
        this.themeRegistrations.push(register);
        if (this.view) {
            register(this.view.webContents);
        }
    };

    // The view lives in the process of the window's own page (see internalView.ts). Making it
    // takes a moment, so whoever asks gets it later; two requests share one view.
    private ensureView = (): Promise<WebContentsView> => {
        if (this.view && !this.view.webContents?.isDestroyed?.()) {
            return Promise.resolve(this.view);
        }
        if (!this.making) {
            this.making = createInternalView(this.parent.isDestroyed() ? undefined : this.parent.webContents, 'loadingScreen.html', {transparent: true}).then((view) => {
                delete this.making;
                if (this.destroyed) {
                    // The window went away while the view was being made: nobody will release it.
                    view.webContents.close();
                    return view;
                }
                this.view = view;
                performanceMonitor.registerView(`LoadingScreen-${view.webContents.id}`, view.webContents);
                this.themeRegistrations.forEach((register) => register(view.webContents));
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
        const view = this.view;
        delete this.view;
        if (!view?.webContents || view.webContents.isDestroyed?.()) {
            return;
        }
        performanceMonitor.unregisterView(view.webContents.id);
        view.webContents.close();
    };

    private handleAnimationFinished = () => {
        log.debug('handleLoadingScreenAnimationFinished');
        this.clearFadeFallback();

        if (this.state !== LoadingScreenState.HIDDEN) {
            this.state = LoadingScreenState.HIDDEN;
            if (this.view) {
                this.parent.contentView.removeChildView(this.view);
            }
            clearTimeout(this.releaseTimeout);
            this.releaseTimeout = setTimeout(this.release, RELEASE_AFTER_MS);
        }

        if (process.env.NODE_ENV === 'test') {
            app.emit('e2e-app-loaded');
            this.parent.focus();
        }
    };

    private clearFadeFallback = () => {
        clearTimeout(this.fadeFallbackTimeout);
        delete this.fadeFallbackTimeout;
    };

    private setBounds = () => {
        this.view?.setBounds(getWindowBoundaries(this.parent));
    };
}
