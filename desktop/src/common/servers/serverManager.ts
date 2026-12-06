// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import EventEmitter from 'events';

import type {Theme} from '@mattermost/desktop-api';

import {
    SERVER_ADDED,
    SERVER_REMOVED,
    SERVER_URL_CHANGED,
    SERVER_NAME_CHANGED,
    SERVER_LOGGED_IN_CHANGED,
    SERVER_PRE_AUTH_SECRET_CHANGED,
    SERVER_THEME_CHANGED,
} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import {MattermostServer} from 'common/servers/MattermostServer';
import {getFormattedPathName, isInternalURL, isValidURL, parseURL} from 'common/utils/url';

import type {Server} from 'types/config';
import type {RemoteInfo} from 'types/server';

const log = new Logger('ServerManager');

/**
 * mm-boosted works with one server. This class holds it (or nothing, before the first
 * server is configured) together with what the server reported about itself.
 */
export class ServerManager extends EventEmitter {
    private server?: MattermostServer;
    private remoteInfo?: RemoteInfo;

    hasServer = () => {
        return Boolean(this.server);
    };

    getServer = (id: string) => {
        return this.server?.id === id ? this.server : undefined;
    };

    getCurrentServer = () => {
        return this.server;
    };

    getCurrentServerId = () => {
        return this.server?.id;
    };

    getServerLog = (serverId: string, ...additionalPrefixes: string[]) => {
        const server = this.getServer(serverId);
        if (!server) {
            return new Logger(serverId);
        }
        return new Logger(...additionalPrefixes, serverId);
    };

    getRemoteInfo = (serverId: string) => {
        return this.server?.id === serverId ? this.remoteInfo : undefined;
    };

    lookupServerByURL = (inputURL: URL | string, ignoreScheme = false, allowWebSocketProtocol = false) => {
        log.silly('lookupViewByURL', {ignoreScheme});

        const parsedURL = parseURL(inputURL);
        const server = this.server;
        if (!parsedURL || !server) {
            return undefined;
        }
        const matches = isInternalURL(parsedURL, server.url, ignoreScheme, allowWebSocketProtocol) &&
            getFormattedPathName(parsedURL.pathname).startsWith(getFormattedPathName(server.url.pathname));
        return matches ? server : undefined;
    };

    /**
     * Makes this the server of the application. A server configured before is removed first.
     */
    setServer = (server: Server, initialLoadURL?: URL) => {
        log.debug('setServer');

        if (this.server) {
            this.removeServer(this.server.id, false);
        }
        const mattermostServer = new MattermostServer(server, false, initialLoadURL);
        this.attach(mattermostServer, true);
        return mattermostServer;
    };

    setLoggedIn = (serverId: string, loggedIn: boolean) => {
        const server = this.getServer(serverId);
        if (!server) {
            return;
        }
        if (server.isLoggedIn === loggedIn) {
            return;
        }
        if (!loggedIn) {
            server.theme = undefined;
        }
        server.isLoggedIn = loggedIn;
        this.emit(SERVER_LOGGED_IN_CHANGED, serverId, loggedIn);
        if (!loggedIn) {
            this.emit(SERVER_THEME_CHANGED, serverId);
        }
    };

    private attach = (newServer: MattermostServer, persist: boolean) => {
        // This is the only place where we log the server name
        log.debug('attach', newServer.id, newServer.name);

        this.server = newServer;
        this.remoteInfo = undefined;

        if (persist) {
            this.persistServer();
        }
        this.emit(SERVER_ADDED, newServer.id);
        return newServer;
    };

    editServer = (serverId: string, server: Server) => {
        log.debug('editServer', {serverId});

        const existingServer = this.getServer(serverId);
        if (!existingServer) {
            log.warn('Server not found', {serverId});
            return undefined;
        }

        if (existingServer.isPredefined) {
            log.warn('Cannot edit predefined server', {serverId: existingServer.id});
            return existingServer;
        }

        const events: string[] = [];
        if (existingServer.url.toString() !== parseURL(server.url)?.toString()) {
            // Emit this event whenever we update a server URL to ensure remote info is fetched
            events.push(SERVER_URL_CHANGED);
        }
        if (existingServer.name !== server.name) {
            events.push(SERVER_NAME_CHANGED);
        }

        existingServer.name = server.name;
        existingServer.updateURL(server.url);

        this.persistServer();
        events.forEach((event) => this.emit(event, serverId));
        return existingServer;
    };

    updateRemoteInfo = (serverId: string, remoteInfo: RemoteInfo, isSiteURLValidated?: boolean) => {
        log.debug('updateRemoteInfo', {serverId});

        const server = this.getServer(serverId);
        if (!server) {
            return;
        }

        this.remoteInfo = remoteInfo;

        const siteURL = remoteInfo.siteURL && isValidURL(remoteInfo.siteURL) ? parseURL(remoteInfo.siteURL) : undefined;
        if (siteURL && server.url.toString() !== siteURL.toString() && isSiteURLValidated) {
            server.updateURL(siteURL);
            this.emit(SERVER_URL_CHANGED, serverId);
            this.persistServer();
        }
    };

    updatePreAuthSecret = (serverId: string, preAuthSecret: string) => {
        log.debug('updatePreAuthSecret', {serverId});
        const server = this.getServer(serverId);
        if (!server) {
            return;
        }
        server.preAuthSecret = preAuthSecret;
        this.emit(SERVER_PRE_AUTH_SECRET_CHANGED, serverId);
    };

    updateTheme = (serverId: string, theme: Theme) => {
        log.debug('updateTheme', {theme});
        const server = this.getServer(serverId);
        if (!server) {
            return;
        }
        if (!server.isLoggedIn) {
            return;
        }
        server.theme = {
            ...theme,
            isUsingSystemTheme: theme.isUsingSystemTheme ?? server.theme?.isUsingSystemTheme,
        };
        this.emit(SERVER_THEME_CHANGED, serverId);
    };

    removeServer = (serverId: string, persist = true) => {
        log.debug('removeServer', {serverId});

        const server = this.getServer(serverId);
        if (!server) {
            return;
        }

        this.server = undefined;
        this.remoteInfo = undefined;

        this.emit(SERVER_REMOVED, server);
        if (persist) {
            this.persistServer();
        }
    };

    /**
     * Takes the server away and puts it back, so that everything built on it (its views, its
     * session state) starts again. Nothing changes on disk.
     */
    reloadServer = (serverId: string) => {
        log.debug('reloadServer', {serverId});

        const server = this.getServer(serverId);
        if (!server) {
            return;
        }
        this.removeServer(serverId, false);
        this.attach(server, false);
    };

    init = () => {
        this.server = undefined;
        this.remoteInfo = undefined;

        // A server set by the build or by policy comes first. Otherwise the server of the
        // configuration file is used; a file written by a version with several servers may
        // hold more than one, and the one last in use is kept.
        const predefined = Config.predefinedServers[0];
        let initial: MattermostServer | undefined;
        if (predefined) {
            initial = new MattermostServer(predefined, true);
        } else if (Config.enableServerManagement) {
            const local = Config.localServers.
                filter((server) => !server.isPredefined).
                sort((a, b) => a.order - b.order);
            const chosen = local[Math.max(0, Math.min(Config.lastActiveServerOfOlderVersions ?? 0, local.length - 1))];
            if (chosen) {
                initial = new MattermostServer(chosen, false);
            }
        }

        if (initial) {
            this.attach(initial, false);
        }
        this.persistServer();
    };

    private persistServer = () => {
        const server = this.server;
        Config.setServers(server ? [{
            name: server.name,
            url: server.url.toString(),
            isPredefined: server.isPredefined,
            order: 0,
        }] : []);
    };
}

const serverManager = new ServerManager();
export default serverManager;
