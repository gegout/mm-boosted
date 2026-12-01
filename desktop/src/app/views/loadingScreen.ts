// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {type WebContents, ipcMain, type BrowserWindow, WebContentsView, app} from 'electron';

import {LOADING_SCREEN_ANIMATION_FINISHED, TOGGLE_LOADING_SCREEN_VISIBILITY} from 'common/communication';
import {Logger} from 'common/log';
import {HELPER_VIEW_IDLE_DESTROY_MS} from 'common/utils/constants';
import performanceMonitor from 'main/performanceMonitor';
import {getLocalPreload, getWindowBoundaries} from 'main/utils';

enum LoadingScreenState {
    VISIBLE = 1,
    FADING = 2,
    HIDDEN = 3,
}

// The renderer's fade-out sequence takes about 3 seconds at most
const FADE_FALLBACK_TIMEOUT_MS = 5000;

const log = new Logger('LoadingScreen');

export class LoadingScreen {
    private view?: WebContentsView;
    private state: LoadingScreenState;
    private parent: BrowserWindow;
    private fadeFallbackTimeout?: NodeJS.Timeout;
    private releaseTimeout?: NodeJS.Timeout;
    private themeRegister?: (webContents: WebContents) => void;

    constructor(parent: BrowserWindow) {
        this.state = LoadingScreenState.HIDDEN;
        this.parent = parent;

        // Needed straight away at startup. Once hidden for a while its renderer is
        // freed (see scheduleRelease) and created again by the next show().
        this.ensureView();

        parent.contentView.on('bounds-changed', this.setBounds);
        ipcMain.on(LOADING_SCREEN_ANIMATION_FINISHED, this.handleAnimationFinished);
    }

    private ensureView = () => {
        if (this.view && !this.view.webContents?.isDestroyed?.()) {
            return this.view;
        }
        const view = new WebContentsView({
            webPreferences: {
                preload: getLocalPreload('internalAPI.js'),

                // For some reason this is required to make the background transparent
                // for the loading screen, even though the docs say it's the default.
                // See: https://www.electronjs.org/docs/latest/api/structures/web-preferences
                transparent: true,
            }},
        );
        performanceMonitor.registerView(`LoadingScreen-${this.parent.webContents.id}`, view.webContents);
        this.themeRegister?.(view.webContents);
        view.webContents.loadURL('mattermost-desktop://renderer/loadingScreen.html');
        this.view = view;
        return view;
    };

    private scheduleRelease = () => {
        clearTimeout(this.releaseTimeout);
        this.releaseTimeout = setTimeout(this.release, HELPER_VIEW_IDLE_DESTROY_MS);
        this.releaseTimeout.unref?.();
    };

    private cancelRelease = () => {
        clearTimeout(this.releaseTimeout);
        delete this.releaseTimeout;
    };

    // Frees the renderer while the loading screen is out of sight.
    private release = () => {
        delete this.releaseTimeout;
        if (this.state !== LoadingScreenState.HIDDEN || !this.view) {
            return;
        }
        log.debug('release: freeing idle loading screen renderer');
        const view = this.view;
        this.view = undefined;
        if (view.webContents && !view.webContents.isDestroyed()) {
            performanceMonitor.unregisterView(view.webContents.id);
            view.webContents.close();
        }
    };

    /**
     * Loading Screen
     */

    show = (condition?: () => boolean) => {
        this.clearFadeFallback();
        this.cancelRelease();
        this.state = LoadingScreenState.VISIBLE;
        const view = this.ensureView();

        if (view.webContents.isLoading()) {
            view.webContents.once('did-finish-load', () => {
                if (view.webContents.isDestroyed() || this.parent.isDestroyed()) {
                    return;
                }
                if (this.state !== LoadingScreenState.VISIBLE || this.view !== view) {
                    return;
                }

                view.webContents.send(TOGGLE_LOADING_SCREEN_VISIBILITY, true);

                log.debug('show: did-finish-load fired, adding loading screen view');

                // Electron does a weird thing where even if the index is undefined, it will not add the view on top properly
                if (condition?.()) {
                    this.parent.contentView.addChildView(view, 1);
                } else {
                    this.parent.contentView.addChildView(view);
                }
            });
        } else {
            if (view.webContents.isDestroyed() || this.parent.isDestroyed()) {
                return;
            }
            view.webContents.send(TOGGLE_LOADING_SCREEN_VISIBILITY, true);
            log.debug('show: not loading, adding loading screen view');
            if (condition?.()) {
                this.parent.contentView.addChildView(view, 1);
            } else {
                this.parent.contentView.addChildView(view);
            }
        }

        this.setBounds();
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
        this.clearFadeFallback();
        this.cancelRelease();
        ipcMain.off(LOADING_SCREEN_ANIMATION_FINISHED, this.handleAnimationFinished);
        if (this.view) {
            performanceMonitor.unregisterView(this.view.webContents.id);
            this.view.webContents.close();
        }
    };

    registerThemeManager = (register: (webContents: WebContents) => void) => {
        this.themeRegister = register;
        if (this.view) {
            register(this.view.webContents);
        }
    };

    private handleAnimationFinished = () => {
        log.debug('handleLoadingScreenAnimationFinished');
        this.clearFadeFallback();

        if (this.state !== LoadingScreenState.HIDDEN) {
            this.state = LoadingScreenState.HIDDEN;
            if (this.view) {
                this.parent.contentView.removeChildView(this.view);
            }
            this.scheduleRelease();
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
