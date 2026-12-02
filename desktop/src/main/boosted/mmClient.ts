// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {session} from 'electron';

import {COOKIE_NAME_AUTH_TOKEN, COOKIE_NAME_CSRF} from 'common/constants';

export class MMError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export const isMattermostId = (value: unknown): value is string => typeof value === 'string' && (/^[a-z0-9]{26}$/).test(value);

/**
 * Calls the Mattermost REST API of the one configured server as the signed-in user, through
 * the same browser session the web app uses. The session cookie never reaches this code's
 * callers; the server decides what the user may read.
 */
export class MMClient {
    private getServerURL: () => URL | undefined;

    constructor(getServerURL: () => URL | undefined) {
        this.getServerURL = getServerURL;
    }

    private base = () => {
        const url = this.getServerURL();
        if (!url) {
            throw new MMError(0, 'No server configured');
        }
        return url;
    };

    hasSession = async (): Promise<boolean> => {
        const url = this.getServerURL();
        if (!url) {
            return false;
        }
        const cookies = await session.defaultSession.cookies.get({url: url.toString(), name: COOKIE_NAME_AUTH_TOKEN});
        return cookies.length > 0;
    };

    /** The session token, for the websocket handshake only. */
    token = async (): Promise<string | undefined> => {
        const cookies = await session.defaultSession.cookies.get({url: this.base().toString(), name: COOKIE_NAME_AUTH_TOKEN});
        return cookies[0]?.value;
    };

    websocketURL = (): string => {
        const url = new URL(this.base().toString().replace(/\/+$/, '') + '/api/v4/websocket');
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        return url.toString();
    };

    api = async <T>(path: string, options: {method?: string; body?: unknown} = {}): Promise<T> => {
        const base = this.base();
        const url = base.toString().replace(/\/+$/, '') + '/api/v4' + path;
        const method = options.method ?? 'GET';
        const headers: Record<string, string> = {'X-Requested-With': 'XMLHttpRequest'};
        if (method !== 'GET') {
            const csrf = await session.defaultSession.cookies.get({url: base.toString(), name: COOKIE_NAME_CSRF});
            if (csrf[0]) {
                headers['X-CSRF-Token'] = csrf[0].value;
            }
            headers['Content-Type'] = 'application/json';
        }
        let response: Response;
        try {
            response = await session.defaultSession.fetch(url, {
                method,
                headers,
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: AbortSignal.timeout(30 * 1000),
            });
        } catch {
            throw new MMError(0, 'The Mattermost server could not be reached');
        }
        if (!response.ok) {
            let message = `The server answered ${response.status}`;
            try {
                const body = await response.json();
                if (typeof body?.message === 'string') {
                    message = body.message;
                }
            } catch {
                // keep the generic message
            }
            throw new MMError(response.status, message);
        }
        return response.json() as Promise<T>;
    };
}
