// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserWindow, session} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import {COOKIE_NAME_AUTH_TOKEN} from 'common/constants';
import {Logger} from 'common/log';

const log = new Logger('BoostedLogin');

let current: BrowserWindow | undefined;

/** Single sign-on entry points of a Mattermost server: OAuth/OpenID providers and SAML. */
export function isSingleSignOnURL(serverURL: URL, url: URL): boolean {
    if (url.origin !== serverURL.origin) {
        return false;
    }
    const base = serverURL.pathname.replace(/\/+$/, '');
    const path = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : url.pathname;
    return (/^\/oauth\/[^/]+\/(login|signup)\/?$/).test(path) || (/^\/login\/sso\/saml\/?$/).test(path);
}

/**
 * Signs in through the organisation's identity provider in a window of this application.
 *
 * Upstream hands single sign-on to the system browser and waits to be called back through the
 * `mattermost://` link. That link belongs to whichever Mattermost application registered it,
 * which on a machine with Mattermost Desktop installed is not this one. Here the same pages
 * open in a child window of the main window instead. It shares the browser session with the
 * server view, so when the identity provider sends the user back, the session cookie is
 * already where it needs to be and the server view only has to reload.
 */
export function openEmbeddedLogin(serverURL: URL, url: URL, onSignedIn: () => void) {
    if (current && !current.isDestroyed()) {
        current.focus();
        return;
    }

    // Without the desktop token the server finishes with an ordinary session cookie instead of
    // the hand-over link for an external browser.
    const target = new URL(url.toString());
    target.searchParams.delete('desktop_token');

    const parent = MainWindow.get();
    const win = new BrowserWindow({
        parent: parent ?? undefined,
        width: 960,
        height: 760,
        title: 'Sign in',
        autoHideMenuBar: true,
        webPreferences: {
            session: session.defaultSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    current = win;
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));

    let finished = false;
    const finish = () => {
        if (finished) {
            return;
        }
        finished = true;
        log.info('signed in through the embedded window');
        onSignedIn();
        if (!win.isDestroyed()) {
            win.close();
        }
    };

    const check = async (raw: string) => {
        let at: URL;
        try {
            at = new URL(raw);
        } catch {
            return;
        }

        // The hand-over link, should a server still produce it: finish inside the application.
        if (at.protocol !== 'http:' && at.protocol !== 'https:') {
            return;
        }
        if (at.origin !== serverURL.origin || isSingleSignOnURL(serverURL, at) || at.pathname.includes('/api/')) {
            return;
        }
        const cookies = await session.defaultSession.cookies.get({url: serverURL.toString(), name: COOKIE_NAME_AUTH_TOKEN});
        if (cookies.length) {
            finish();
        }
    };
    win.webContents.on('did-navigate', (_, to) => check(to));
    win.webContents.on('did-redirect-navigation', (_, to) => check(to));
    win.webContents.on('will-navigate', (event, to) => {
        if (!(/^https?:/).test(to)) {
            event.preventDefault();
        }
    });
    win.on('closed', () => {
        if (current === win) {
            current = undefined;
        }
    });
    win.loadURL(target.toString()).catch((error) => log.warn('could not load the sign-in page', {message: error?.message}));
}
