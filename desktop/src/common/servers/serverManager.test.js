// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import Config from 'common/config';
import {parseURL, isInternalURL} from 'common/utils/url';
import Utils from 'common/utils/util';

import {ServerManager} from './serverManager';

jest.mock('common/config', () => {
    const mock = {
        set: jest.fn(),
        predefinedServers: [],
        localServers: [],
        lastActiveServerOfOlderVersions: undefined,
        enableServerManagement: true,
        setServers: jest.fn(),
    };
    return {
        __esModule: true,
        default: mock,
    };
});
jest.mock('common/utils/url', () => ({
    parseURL: jest.fn(),
    isInternalURL: jest.fn(),
    isValidURL: jest.requireActual('common/utils/url').isValidURL,
    getFormattedPathName: (pathname) => (pathname.endsWith('/') ? pathname : `${pathname}/`),
}));
jest.mock('common/utils/util', () => ({
    isVersionGreaterThanOrEqualTo: jest.fn(),
}));
jest.mock('main/server/serverInfo', () => ({
    ServerInfo: jest.fn(),
}));

describe('common/servers/serverManager', () => {
    describe('updateRemoteInfos', () => {
        const serverManager = new ServerManager();

        beforeEach(() => {
            const server = {id: 'server-1', url: new URL('http://server-1.com'), name: 'server-1'};
            server.updateURL = (url) => {
                server.url = new URL(url);
            };
            serverManager.server = server;
            serverManager.persistServer = jest.fn();
            Utils.isVersionGreaterThanOrEqualTo.mockImplementation((version) => version === '6.0.0');
            parseURL.mockImplementation((url) => {
                try {
                    return new URL(url);
                } catch (e) {
                    return undefined;
                }
            });
        });

        it('should not save when there is nothing to update', () => {
            serverManager.updateRemoteInfo('server-1', {
                siteURL: 'http://server-1.com',
                serverVersion: '6.0.0',
                hasPlaybooks: false,
                hasFocalboard: false,
            });

            expect(serverManager.persistServer).not.toHaveBeenCalled();
        });

        it('should update server URL using site URL when validated', async () => {
            serverManager.updateRemoteInfo('server-1', {
                siteURL: 'http://server-2.com',
                serverVersion: '6.0.0',
                hasPlaybooks: true,
                hasFocalboard: true,
            }, true);

            expect(serverManager.getServer('server-1').url.toString()).toBe('http://server-2.com/');
        });

        it('should not update server URL when site URL is not validated', async () => {
            serverManager.updateRemoteInfo('server-1', {
                siteURL: 'http://server-2.com',
                serverVersion: '6.0.0',
                hasPlaybooks: true,
                hasFocalboard: true,
            }, false);

            expect(serverManager.getServer('server-1').url.toString()).toBe('http://server-1.com/');
            expect(serverManager.persistServer).not.toHaveBeenCalled();
        });

        it('should not throw or update server URL when the site URL cannot be parsed', () => {
            expect(() => serverManager.updateRemoteInfo('server-1', {
                siteURL: 'not-a-url',
                serverVersion: '6.0.0',
                hasPlaybooks: true,
                hasFocalboard: true,
            }, true)).not.toThrow();

            expect(serverManager.getServer('server-1').url.toString()).toBe('http://server-1.com/');
            expect(serverManager.persistServer).not.toHaveBeenCalled();
        });

        // Checks that a remote site url is not written over the saved server url.
        it.each([
            {label: 'a comma', siteURL: 'https://a,b.example'},
            {label: 'a semicolon', siteURL: 'https://a;b.example'},
            {label: 'an asterisk', siteURL: 'https://a*.example'},
            {label: 'a leading dot', siteURL: 'https://.example.com'},
            {label: 'a percent-encoded asterisk', siteURL: 'https://a%2A.example'},
            {label: 'a percent-encoded comma', siteURL: 'https://a%2C.example'},
            {label: 'a percent-encoded semicolon', siteURL: 'https://a%3B.example'},
            {label: 'a percent-encoded leading dot', siteURL: 'https://%2Eexample.com'},
            {label: 'only an asterisk', siteURL: 'https://*'},
            {label: 'only a comma', siteURL: 'https://,'},
            {label: 'only a semicolon', siteURL: 'https://;'},
            {label: 'only a dot', siteURL: 'https://.'},
            {label: 'a comma at the end', siteURL: 'https://example.com,'},
            {label: 'a semicolon at the end', siteURL: 'https://example.com;'},
            {label: 'an asterisk at the end', siteURL: 'https://example.com*'},
            {label: 'an asterisk in the middle', siteURL: 'https://ex*ample.com'},
            {label: 'whitespace at the end', siteURL: 'https://example.com '},
            {label: 'a comma and an asterisk', siteURL: 'https://*,*.example'},
            {label: 'a value without a scheme', siteURL: '*,*.example'},
            {label: 'another value without a scheme', siteURL: 'a,b.example'},
            {label: 'a fullwidth asterisk', siteURL: 'https://a\uFF0Ab.example'},
            {label: 'a fullwidth comma', siteURL: 'https://a\uFF0Cb.example'},
            {label: 'a fullwidth semicolon', siteURL: 'https://a\uFF1Bb.example'},
            {label: 'a fullwidth dot at the start', siteURL: 'https://\u3002example.com'},
            {label: 'uppercase letters', siteURL: 'https://A,B.EXAMPLE'},
            {label: 'a userinfo prefix', siteURL: 'https://user:pass@a,b.example'},
            {label: 'only the scheme', siteURL: 'https://'},
            {label: 'an empty url', siteURL: ''},
        ])('should leave the saved server url unchanged for a site url with $label', ({siteURL}) => {
            serverManager.updateRemoteInfo('server-1', {
                siteURL,
                serverVersion: '6.0.0',
                hasPlaybooks: false,
                hasFocalboard: false,
            }, true);

            expect(serverManager.getServer('server-1').url.toString()).toBe('http://server-1.com/');
            expect(serverManager.persistServer).not.toHaveBeenCalled();
        });
    });

    describe('lookupServerByURL', () => {
        const serverManager = new ServerManager();
        const server1 = {id: 'server-1', url: new URL('http://server-1.com')};
        const server2 = {id: 'server-2', url: new URL('http://server-2.com/subpath')};

        beforeEach(() => {
            parseURL.mockImplementation((url) => new URL(url));
            isInternalURL.mockImplementation((url1, url2) => `${url1}`.startsWith(`${url2}`));
        });

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should return undefined when there is no server', () => {
            serverManager.server = undefined;
            expect(serverManager.lookupServerByURL(new URL('http://server-1.com'))).toBe(undefined);
        });

        it('should match the server - base URL', () => {
            serverManager.server = server1;
            const inputURL = new URL('http://server-1.com');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server1);
        });

        it('should match the server - base view', () => {
            serverManager.server = server1;
            const inputURL = new URL('http://server-1.com/server');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server1);
        });

        it('should match the server - different view', () => {
            serverManager.server = server1;
            const inputURL = new URL('http://server-1.com/type1/app');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server1);
        });

        it('should return undefined for server with subpath and URL without', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(undefined);
        });

        it('should return undefined for server with subpath and URL with wrong subpath', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com/different/subpath');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(undefined);
        });

        it('should match the server with a subpath - base URL', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com/subpath');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server2);
        });

        it('should not match a server where the subpaths are substrings of each other ', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com/subpath2');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(undefined);
        });

        it('should match the server with a subpath - base view', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com/subpath/server');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server2);
        });

        it('should match the server with a subpath - different view', () => {
            serverManager.server = server2;
            const inputURL = new URL('http://server-2.com/subpath/type2/server');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(server2);
        });

        it('should return undefined for another server', () => {
            serverManager.server = server1;
            const inputURL = new URL('http://server-3.com');
            expect(serverManager.lookupServerByURL(inputURL)).toBe(undefined);
        });
    });

    describe('init', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;
            Config.setServers.mockClear();
            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should have no server and persist an empty list when nothing is configured', () => {
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.init();

            expect(serverManager.hasServer()).toBe(false);
            expect(serverManager.getCurrentServer()).toBeUndefined();
            expect(serverManager.getCurrentServerId()).toBeUndefined();
            expect(emitSpy).not.toHaveBeenCalled();
            expect(Config.setServers).toHaveBeenCalledWith([]);
        });

        it('should take the local server and announce it', () => {
            Config.localServers = [{name: 'Only Server', url: 'http://only.com', order: 0}];
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.init();

            const server = serverManager.getCurrentServer();
            expect(serverManager.hasServer()).toBe(true);
            expect(server.name).toBe('Only Server');
            expect(server.isPredefined).toBe(false);
            expect(serverManager.getServer(server.id)).toBe(server);
            expect(emitSpy).toHaveBeenCalledWith('server-added', server.id);
            expect(Config.setServers).toHaveBeenLastCalledWith([
                {name: 'Only Server', url: 'http://only.com/', isPredefined: false, order: 0},
            ]);
        });

        it('should take the first predefined server before any local server', () => {
            Config.predefinedServers = [
                {name: 'Predefined Server 1', url: 'http://predefined-1.com'},
                {name: 'Predefined Server 2', url: 'http://predefined-2.com'},
            ];
            Config.localServers = [
                {name: 'Local Server 1', url: 'http://local-1.com', order: 0},
            ];
            Config.lastActiveServerOfOlderVersions = 10;

            serverManager.init();

            const server = serverManager.getCurrentServer();
            expect(server.name).toBe('Predefined Server 1');
            expect(server.isPredefined).toBe(true);
            expect(Config.setServers).toHaveBeenLastCalledWith([
                {name: 'Predefined Server 1', url: 'http://predefined-1.com/', isPredefined: true, order: 0},
            ]);
        });

        it('should take the predefined server even when server management is disabled', () => {
            Config.predefinedServers = [{name: 'Predefined', url: 'http://predefined.com'}];
            Config.enableServerManagement = false;

            serverManager.init();

            expect(serverManager.getCurrentServer().name).toBe('Predefined');
        });

        it('should not take a local server when server management is disabled', () => {
            Config.localServers = [{name: 'Local Server 1', url: 'http://local-1.com', order: 0}];
            Config.enableServerManagement = false;

            serverManager.init();

            expect(serverManager.hasServer()).toBe(false);
            expect(Config.setServers).toHaveBeenCalledWith([]);
        });

        it('should keep the server last in use of a configuration with several servers', () => {
            Config.localServers = [
                {name: 'Third', url: 'http://third.com', order: 2},
                {name: 'First', url: 'http://first.com', order: 0},
                {name: 'Second', url: 'http://second.com', order: 1},
            ];
            Config.lastActiveServerOfOlderVersions = 1;

            serverManager.init();

            expect(serverManager.getCurrentServer().name).toBe('Second');
            expect(Config.setServers).toHaveBeenCalledTimes(1);
            expect(Config.setServers).toHaveBeenCalledWith([
                {name: 'Second', url: 'http://second.com/', isPredefined: false, order: 0},
            ]);
        });

        it('should take the first server by order when no last used server is recorded', () => {
            Config.localServers = [
                {name: 'Third', url: 'http://third.com', order: 2},
                {name: 'First', url: 'http://first.com', order: 0},
                {name: 'Second', url: 'http://second.com', order: 1},
            ];

            serverManager.init();

            expect(serverManager.getCurrentServer().name).toBe('First');
        });

        it('should take the last server when the last used index is out of bounds', () => {
            Config.localServers = [
                {name: 'Local Server 1', url: 'http://local-1.com', order: 0},
                {name: 'Local Server 2', url: 'http://local-2.com', order: 1},
            ];
            Config.lastActiveServerOfOlderVersions = 10;

            serverManager.init();

            expect(serverManager.getCurrentServer().name).toBe('Local Server 2');
        });

        it('should ignore local entries marked as predefined', () => {
            Config.localServers = [
                {name: 'Old Predefined', url: 'http://predefined.com', order: 0, isPredefined: true},
                {name: 'Local', url: 'http://local.com', order: 1, isPredefined: false},
            ];
            Config.lastActiveServerOfOlderVersions = 0;

            serverManager.init();

            expect(serverManager.getCurrentServer().name).toBe('Local');
        });

        it('should forget the server of a previous init', () => {
            Config.localServers = [{name: 'Only Server', url: 'http://only.com', order: 0}];
            serverManager.init();
            expect(serverManager.hasServer()).toBe(true);

            Config.localServers = [];
            serverManager.init();

            expect(serverManager.hasServer()).toBe(false);
        });
    });

    describe('setServer', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;
            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
            serverManager.init();
            Config.setServers.mockClear();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should set the server, persist it and emit SERVER_ADDED with its id only', () => {
            const emitSpy = jest.spyOn(serverManager, 'emit');
            const initialLoadURL = new URL('http://new.com/team/channels/town-square');

            const server = serverManager.setServer({name: 'New Server', url: 'http://new.com'}, initialLoadURL);

            expect(serverManager.getCurrentServer()).toBe(server);
            expect(serverManager.getCurrentServerId()).toBe(server.id);
            expect(server.isPredefined).toBe(false);
            expect(server.initialLoadURL).toBe(initialLoadURL);
            expect(emitSpy).toHaveBeenCalledTimes(1);
            expect(emitSpy).toHaveBeenCalledWith('server-added', server.id);
            expect(Config.setServers).toHaveBeenCalledTimes(1);
            expect(Config.setServers).toHaveBeenCalledWith([
                {name: 'New Server', url: 'http://new.com/', isPredefined: false, order: 0},
            ]);
        });

        it('should replace a server set before: removed first, then added', () => {
            const oldServer = serverManager.setServer({name: 'Old Server', url: 'http://old.com'});
            serverManager.updateRemoteInfo(oldServer.id, {serverVersion: '6.0.0'});
            Config.setServers.mockClear();
            const emitSpy = jest.spyOn(serverManager, 'emit');

            const newServer = serverManager.setServer({name: 'New Server', url: 'http://new.com'});

            expect(newServer.id).not.toBe(oldServer.id);
            expect(serverManager.getCurrentServer()).toBe(newServer);
            expect(serverManager.getServer(oldServer.id)).toBeUndefined();
            expect(serverManager.getRemoteInfo(newServer.id)).toBeUndefined();
            expect(emitSpy.mock.calls).toEqual([
                ['server-removed', oldServer],
                ['server-added', newServer.id],
            ]);

            // The configuration never holds an empty list in between
            expect(Config.setServers).toHaveBeenCalledTimes(1);
            expect(Config.setServers).toHaveBeenCalledWith([
                {name: 'New Server', url: 'http://new.com/', isPredefined: false, order: 0},
            ]);
        });
    });

    describe('editServer', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [{name: 'Local Server 1', url: 'http://local-1.com', order: 0}];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;
            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
            serverManager.init();
            Config.setServers.mockClear();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should update the name and URL, persist and emit the matching events', () => {
            const server = serverManager.getCurrentServer();
            const emitSpy = jest.spyOn(serverManager, 'emit');

            const result = serverManager.editServer(server.id, {name: 'Renamed', url: 'http://renamed.com'});

            expect(result).toBe(server);
            expect(server.name).toBe('Renamed');
            expect(server.url.toString()).toBe('http://renamed.com/');
            expect(emitSpy).toHaveBeenCalledWith('server-url-changed', server.id);
            expect(emitSpy).toHaveBeenCalledWith('server-name-changed', server.id);
            expect(Config.setServers).toHaveBeenCalledWith([
                {name: 'Renamed', url: 'http://renamed.com/', isPredefined: false, order: 0},
            ]);
        });

        it('should not edit a predefined server', () => {
            Config.predefinedServers = [{name: 'Predefined', url: 'http://predefined.com'}];
            serverManager.init();
            Config.setServers.mockClear();
            const server = serverManager.getCurrentServer();

            const result = serverManager.editServer(server.id, {name: 'Renamed', url: 'http://renamed.com'});

            expect(result).toBe(server);
            expect(server.name).toBe('Predefined');
            expect(Config.setServers).not.toHaveBeenCalled();
        });

        it('should return undefined for an unknown server', () => {
            expect(serverManager.editServer('unknown', {name: 'Renamed', url: 'http://renamed.com'})).toBeUndefined();
            expect(Config.setServers).not.toHaveBeenCalled();
        });
    });

    describe('reloadServer', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [{name: 'Only Server', url: 'http://only.com', order: 0}];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;

            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
            serverManager.init();
            Config.setServers.mockClear();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should remove the server and put the same one back', () => {
            const server = serverManager.getCurrentServer();
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.reloadServer(server.id);

            expect(serverManager.getCurrentServer()).toBe(server);
            expect(emitSpy.mock.calls).toEqual([
                ['server-removed', server],
                ['server-added', server.id],
            ]);
        });

        it('should forget what the server reported about itself', () => {
            const server = serverManager.getCurrentServer();
            serverManager.updateRemoteInfo(server.id, {serverVersion: '6.0.0'});
            expect(serverManager.getRemoteInfo(server.id)).toEqual({serverVersion: '6.0.0'});

            serverManager.reloadServer(server.id);

            expect(serverManager.getRemoteInfo(server.id)).toBeUndefined();
        });

        it('should not write the configuration while reloading', () => {
            // Regression: reloadServer used to persist the intermediate removal,
            // leaving config.json with `servers: []`.
            serverManager.reloadServer(serverManager.getCurrentServerId());

            expect(Config.setServers).not.toHaveBeenCalled();
        });

        it('should do nothing for an unknown server', () => {
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.reloadServer('unknown');

            expect(emitSpy).not.toHaveBeenCalled();
            expect(serverManager.hasServer()).toBe(true);
        });
    });

    describe('removeServer', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [{name: 'Local Server 1', url: 'http://local-1.com', order: 0}];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;
            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
            serverManager.init();
            Config.setServers.mockClear();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should leave the application without a server and persist an empty list', () => {
            const server = serverManager.getCurrentServer();
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.removeServer(server.id);

            expect(serverManager.hasServer()).toBe(false);
            expect(serverManager.getCurrentServerId()).toBeUndefined();
            expect(emitSpy).toHaveBeenCalledWith('server-removed', server);
            expect(Config.setServers).toHaveBeenCalledWith([]);
        });

        it('should do nothing for an unknown server', () => {
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.removeServer('unknown');

            expect(serverManager.hasServer()).toBe(true);
            expect(emitSpy).not.toHaveBeenCalled();
            expect(Config.setServers).not.toHaveBeenCalled();
        });
    });

    describe('setLoggedIn', () => {
        let serverManager;

        beforeEach(() => {
            Config.predefinedServers = [];
            Config.localServers = [
                {name: 'Local Server 1', url: 'http://local-1.com', order: 0},
            ];
            Config.enableServerManagement = true;
            Config.lastActiveServerOfOlderVersions = undefined;
            parseURL.mockImplementation((url) => new URL(url));

            serverManager = new ServerManager();
            serverManager.init();
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should emit SERVER_LOGGED_IN_CHANGED when login state changes', () => {
            const server = serverManager.getCurrentServer();
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.setLoggedIn(server.id, true);

            expect(serverManager.getServer(server.id).isLoggedIn).toBe(true);
            expect(emitSpy).toHaveBeenCalledWith('server-logged-in-changed', server.id, true);
        });

        it('should not emit when login state is unchanged', () => {
            const server = serverManager.getCurrentServer();
            serverManager.setLoggedIn(server.id, true);
            const emitSpy = jest.spyOn(serverManager, 'emit');

            serverManager.setLoggedIn(server.id, true);

            expect(emitSpy).not.toHaveBeenCalled();
        });
    });
});
