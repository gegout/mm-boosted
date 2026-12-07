// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {BrowserWindow, WebContentsView} from 'electron';

import {Logger} from 'common/log';
import {getLocalPreload} from 'main/utils';

const log = new Logger('InternalView');

const INTERNAL = 'mattermost-desktop://renderer/';
const NAME_PREFIX = 'mm-internal-view-';

// How long the window's page gets to open the view before a view with a process of its own is
// made instead. Opening normally takes a few milliseconds.
const OPEN_TIMEOUT_MS = 1500;

type Waiting = {page: string; build: (options: Electron.BrowserWindowConstructorOptions) => WebContents};
const waiting = new Map<string, Waiting>();
let sequence = 0;

/**
 * The small views of a window (the loading screen, the address of a link, the downloads list
 * and its menu, dialogs) each show a page of the application. A view made the usual way gets a
 * renderer process of its own: tens of MiB and a process start, for a page of a few lines.
 *
 * A view opened by the window's own page lives in that page's process instead. So the window's
 * page is asked to open it, and what it opens is put in a view. Nothing but the application's own
 * pages can be opened this way, and only on our request: every other attempt of the page to open
 * a window is refused, as before.
 *
 * Call once for the page of each window that hosts small views.
 */
export function hostInternalViews(host: WebContents) {
    host.setWindowOpenHandler((details) => {
        const request = waiting.get(details.frameName);
        if (!request || details.url !== INTERNAL + request.page) {
            return {action: 'deny'};
        }
        waiting.delete(details.frameName);
        return {
            action: 'allow',
            overrideBrowserWindowOptions: {webPreferences: {preload: getLocalPreload('internalAPI.js')}},
            createWindow: request.build,
        };
    });
}

function standalone(page: string, transparent: boolean) {
    const view = new WebContentsView({webPreferences: {preload: getLocalPreload('internalAPI.js'), transparent}});
    view.webContents.loadURL(INTERNAL + page);
    return view;
}

// Resolves once the view's page is there (or will never be).
function loaded(view: WebContentsView): Promise<WebContentsView> {
    return new Promise((resolve) => {
        const give = () => resolve(view);
        view.webContents.once('did-finish-load', give);
        view.webContents.once('did-fail-load', give);
        view.webContents.once('destroyed', give);
    });
}

/**
 * A view showing one of the application's pages, with its page loaded, in the process of the page of the window it
 * belongs to. When that page cannot open it (it is still loading, it crashed, the window is
 * going away), the view gets a process of its own, as it always did.
 */
export function createInternalView(host: WebContents | undefined, page: string, {transparent = false} = {}): Promise<WebContentsView> {
    if (process.env.MM_BOOSTED_OWN_PROCESS_VIEWS === '1' || !host || host.isDestroyed() || host.isCrashed() || host.isLoading() || !host.getURL().startsWith(INTERNAL)) {
        return loaded(standalone(page, transparent));
    }
    return new Promise((resolve) => {
        const name = `${NAME_PREFIX}${++sequence}`;
        let done = false;
        const finish = (view: WebContentsView) => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                waiting.delete(name);
                resolve(view);
            }
        };

        // A view opened by a page exists before its own page has started to load, and says
        // then that it is not loading: it is handed over once its page is there.
        const whenLoaded = (view: WebContentsView) => {
            clearTimeout(timer);
            const contents = view.webContents;
            const started = Date.now();
            const look = () => {
                if (done) {
                    return;
                }
                if (contents.isDestroyed() || (contents.getURL() && !contents.isLoading()) || Date.now() - started > OPEN_TIMEOUT_MS) {
                    finish(view);
                    return;
                }
                setTimeout(look, 10);
            };
            contents.once('did-finish-load', () => finish(view));
            look();
        };
        const fallback = (why: string) => {
            if (!done && waiting.has(name)) {
                log.warn('a small view got a process of its own', {page, why});
                waiting.delete(name);
                loaded(standalone(page, transparent)).then(finish);
            }
        };
        const timer = setTimeout(() => fallback('the window page did not open it in time'), OPEN_TIMEOUT_MS);
        waiting.set(name, {
            page,
            build: (options) => {
                const view = new WebContentsView(options as Electron.WebContentsViewConstructorOptions);
                if (transparent) {
                    view.setBackgroundColor('#00000000');
                }
                whenLoaded(view);
                return view.webContents;
            },
        });
        host.executeJavaScript(`void window.open(${JSON.stringify(INTERNAL + page)}, ${JSON.stringify(name)})`, true).catch((error) => fallback((error as Error).message));
    });
}

/**
 * The same for a whole window: asks the page of `host` to open one of the application's pages
 * and lets `build` make the window around it (with the options it is given, which carry the
 * page). The new window's page then lives in the process of the host's page. Resolves with
 * false, having built nothing, when the host cannot open it; the caller then makes the window
 * the usual way.
 */
export function openInternalWindow(host: WebContents | undefined, page: string, build: (options: Electron.BrowserWindowConstructorOptions) => WebContents): Promise<boolean> {
    if (process.env.MM_BOOSTED_OWN_PROCESS_VIEWS === '1' || !host || host.isDestroyed() || host.isCrashed() || host.isLoading() || !host.getURL().startsWith(INTERNAL)) {
        return Promise.resolve(false);
    }
    return new Promise((resolve) => {
        const name = `${NAME_PREFIX}${++sequence}`;
        let done = false;
        const finish = (opened: boolean) => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                waiting.delete(name);
                resolve(opened);
            }
        };
        const timer = setTimeout(() => finish(false), OPEN_TIMEOUT_MS);
        waiting.set(name, {
            page,
            build: (options) => {
                try {
                    const contents = build(options);
                    finish(true);
                    return contents;
                } catch (error) {
                    // Nothing was built around the page: it is let go and the caller told so
                    log.error('a window could not be built around its page', {page, message: (error as Error).message});
                    finish(false);
                    return discardOpenedPage(options);
                }
            },
        });
        host.executeJavaScript(`void window.open(${JSON.stringify(INTERNAL + page)}, ${JSON.stringify(name)})`, true).catch(() => finish(false));
    });
}

/**
 * Lets go of a page that was opened for a window nobody wants any more. It is given a hidden
 * window, destroyed at once: a page handed back without a window would be shown by the browser
 * in a window of its own, which the application does not know and could never close.
 */
export function discardOpenedPage(options: Electron.BrowserWindowConstructorOptions): WebContents {
    const window = new BrowserWindow({...options, show: false});
    setImmediate(() => !window.isDestroyed() && window.destroy());
    return window.webContents;
}
