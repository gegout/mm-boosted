// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {ipcMain, session} from 'electron';

import ModalManager from 'app/mainWindow/modals/modalManager';
import {SERVER_ADDED, SERVER_URL_CHANGED, UPDATE_SHORTCUT_MENU} from 'common/communication';
import {ModalConstants} from 'common/constants';
import {MattermostServer} from 'common/servers/MattermostServer';
import ServerManager from 'common/servers/serverManager';
import {URLValidationStatus} from 'common/utils/constants';
import PermissionsManager from 'main/security/permissionsManager';
import {ServerInfo} from 'main/server/serverInfo';

import {ServerHub} from './serverHub';

jest.mock('electron', () => ({
    app: {
        getPath: jest.fn(() => '/valid/downloads/path'),
    },
    ipcMain: {
        on: jest.fn(),
        handle: jest.fn(),
        emit: jest.fn(),
    },
    session: {
        defaultSession: {
            allowNTLMCredentialsForDomains: jest.fn(),
            clearData: jest.fn(),
        },
        fromPartition: jest.fn(),
    },
}));

jest.mock('common/servers/serverManager', () => ({
    getCurrentServer: jest.fn(),
    hasServer: jest.fn(),
    setServer: jest.fn(),
    editServer: jest.fn(),
    removeServer: jest.fn(),
    getServer: jest.fn(),
    getServerLog: jest.fn(),
    lookupServerByURL: jest.fn(),
    on: jest.fn(),
    emit: jest.fn(),
}));
jest.mock('common/servers/MattermostServer', () => ({
    MattermostServer: jest.fn(),
}));
jest.mock('main/server/serverInfo', () => ({
    ServerInfo: jest.fn(),
}));
jest.mock('app/mainWindow/modals/modalManager', () => ({
    addModal: jest.fn(),
    addPriorityModal: jest.fn(),
    removeModal: jest.fn(),
}));
jest.mock('main/security/permissionsManager', () => ({
    getForServer: jest.fn(),
    setForServer: jest.fn(),
}));
jest.mock('main/secureStorage', () => ({
    setSecret: jest.fn(),
    deleteSecret: jest.fn(),
    getSecret: jest.fn(),
}));

describe('app/serverViewState', () => {
    describe('handleAddServer', () => {
        const serverViewState = new ServerHub();

        beforeEach(() => {
            ServerManager.hasServer.mockReturnValue(false);
        });

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should make the server the server of the application', async () => {
            const data = {
                name: 'new-server',
                url: 'http://new-server.com',
            };

            await serverViewState.handleAddServer({}, data);

            expect(ServerManager.setServer).toHaveBeenCalledWith(data);
        });

        it('should refuse a server when one is already configured', async () => {
            ServerManager.hasServer.mockReturnValue(true);

            await serverViewState.handleAddServer({}, {name: 'new-server', url: 'http://new-server.com'});

            expect(ServerManager.setServer).not.toHaveBeenCalled();
        });

        it('should do nothing without a server', async () => {
            await serverViewState.handleAddServer({}, undefined);

            expect(ServerManager.setServer).not.toHaveBeenCalled();
        });
    });

    describe('handleEditServer', () => {
        const serverViewState = new ServerHub();
        let currentServer;

        beforeEach(() => {
            currentServer = {id: 'server-1', name: 'Test Server 1', url: 'http://server-1.com'};
            ServerManager.getServer.mockImplementation((id) => (id === currentServer.id ? currentServer : undefined));
            ServerManager.editServer.mockImplementation((id, serverData) => {
                if (id === currentServer.id) {
                    currentServer = {...currentServer, ...serverData};
                }
            });
        });

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should do nothing when the server has no id', async () => {
            await serverViewState.handleEditServer({}, {name: 'updated-server', url: 'http://updated-server.com'}, {});

            expect(ServerManager.editServer).not.toHaveBeenCalled();
            expect(PermissionsManager.setForServer).not.toHaveBeenCalled();
        });

        it('should edit the existing server', async () => {
            await serverViewState.handleEditServer({}, {
                id: 'server-1',
                name: 'updated-server',
                url: 'http://updated-server.com',
            });

            expect(currentServer).toEqual({
                id: 'server-1',
                name: 'updated-server',
                url: 'http://updated-server.com',
            });
            expect(PermissionsManager.setForServer).not.toHaveBeenCalled();
        });

        it('should edit the permissions', async () => {
            await serverViewState.handleEditServer({}, {
                id: 'server-1',
                name: 'Test Server 1',
                url: 'http://server-1.com',
            }, {
                notifications: {
                    alwaysDeny: true,
                },
            });

            expect(PermissionsManager.setForServer).toHaveBeenCalledWith(expect.objectContaining({
                id: 'server-1',
                name: 'Test Server 1',
                url: 'http://server-1.com',
            }), {
                notifications: {
                    alwaysDeny: true,
                },
            });
        });

        it('should edit only the permissions of a predefined server', async () => {
            const permissions = {notifications: {allowed: true}};

            await serverViewState.handleEditServer({}, {
                id: 'server-1',
                name: 'updated-server',
                url: 'http://updated-server.com',
                isPredefined: true,
            }, permissions);

            expect(ServerManager.editServer).not.toHaveBeenCalled();
            expect(PermissionsManager.setForServer).toHaveBeenCalledWith(currentServer, permissions);
        });

        it('should not set permissions for a server that cannot be found', async () => {
            await serverViewState.handleEditServer({}, {
                id: 'bad-server',
                name: 'updated-server',
                url: 'http://updated-server.com',
            }, {notifications: {allowed: true}});

            expect(PermissionsManager.setForServer).not.toHaveBeenCalled();
        });
    });

    describe('handleRemoveServer', () => {
        const serverViewState = new ServerHub();

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should remove the server', async () => {
            await serverViewState.handleRemoveServer({}, 'server-1');

            expect(ServerManager.removeServer).toHaveBeenCalledWith('server-1');
        });
    });

    describe('getUniqueServersWithPermissions', () => {
        const serverViewState = new ServerHub();

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should return nothing when there is no server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);

            expect(serverViewState.getUniqueServersWithPermissions()).toEqual([]);
        });

        it('should return the server with its permissions', () => {
            const uniqueServer = {id: 'server-1', name: 'Test Server 1', url: 'http://server-1.com/'};
            const server = {id: 'server-1', toUniqueServer: () => uniqueServer};
            ServerManager.getCurrentServer.mockReturnValue(server);
            PermissionsManager.getForServer.mockReturnValue({notifications: {allowed: true}});

            expect(serverViewState.getUniqueServersWithPermissions()).toEqual([
                {server: uniqueServer, permissions: {notifications: {allowed: true}}},
            ]);
            expect(PermissionsManager.getForServer).toHaveBeenCalledWith(server);
        });

        it('should return empty permissions when none are stored', () => {
            const uniqueServer = {id: 'server-1', name: 'Test Server 1', url: 'http://server-1.com/'};
            ServerManager.getCurrentServer.mockReturnValue({id: 'server-1', toUniqueServer: () => uniqueServer});
            PermissionsManager.getForServer.mockReturnValue(undefined);

            expect(serverViewState.getUniqueServersWithPermissions()).toEqual([
                {server: uniqueServer, permissions: {}},
            ]);
        });
    });

    describe('handleGetCurrentServer', () => {
        const serverViewState = new ServerHub();

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should return the server in its unique form', () => {
            const uniqueServer = {id: 'server-1', name: 'Test Server 1', url: 'http://server-1.com/'};
            ServerManager.getCurrentServer.mockReturnValue({id: 'server-1', toUniqueServer: () => uniqueServer});

            expect(serverViewState.handleGetCurrentServer()).toBe(uniqueServer);
        });

        it('should return undefined when there is no server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);

            expect(serverViewState.handleGetCurrentServer()).toBeUndefined();
        });
    });

    describe('handleServerAdded', () => {
        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should close the welcome screen, refresh the allowlist and the menu', () => {
            ServerManager.getCurrentServer.mockReturnValue({url: new URL('https://server-1.com')});
            const serverViewState = new ServerHub();
            expect(ServerManager.on).toHaveBeenCalledWith(SERVER_ADDED, serverViewState.handleServerAdded);

            serverViewState.handleServerAdded();

            expect(ModalManager.removeModal).toHaveBeenCalledWith(ModalConstants.WELCOME_SCREEN_MODAL);
            expect(session.defaultSession.allowNTLMCredentialsForDomains).toHaveBeenCalledWith('server-1.com');
            expect(ipcMain.emit).toHaveBeenCalledWith(UPDATE_SHORTCUT_MENU);
        });
    });

    describe('handleServerURLValidation', () => {
        const serverViewState = new ServerHub();
        const validationSession = {id: 'validation-session'};

        beforeEach(() => {
            session.fromPartition.mockReturnValue(validationSession);
            MattermostServer.mockImplementation(({url}) => ({url}));
            ServerInfo.mockImplementation(({url}) => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => ({
                    serverVersion: '7.8.0',
                    siteName: 'Mattermost',
                    siteURL: url,
                })),
            }));
        });

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should return Missing when you get no URL', async () => {
            const result = await serverViewState.handleServerURLValidation({});
            expect(result.status).toBe(URLValidationStatus.Missing);
        });

        it('should return Invalid when you pass in invalid characters', async () => {
            const result = await serverViewState.handleServerURLValidation({}, '!@#$%^&*()!@#$%^&*()');
            expect(result.status).toBe(URLValidationStatus.Invalid);
        });

        it('should include HTTPS when missing', async () => {
            const result = await serverViewState.handleServerURLValidation({}, 'server.com');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should test the server on a separate session', async () => {
            const pingServer = jest.fn();
            const fetchConfigData = jest.fn().mockReturnValue({
                serverVersion: '7.8.0',
                siteName: 'Mattermost',
                siteURL: 'https://server.com/',
            });
            ServerInfo.mockImplementation(() => ({pingServer, fetchConfigData}));

            await serverViewState.handleServerURLValidation({}, 'https://server.com');

            expect(session.fromPartition).toHaveBeenCalledWith('server-validation');
            expect(pingServer).toHaveBeenCalledWith(validationSession);
            expect(fetchConfigData).toHaveBeenCalledWith(validationSession);
        });

        it('should correct typos in the protocol', async () => {
            const result = await serverViewState.handleServerURLValidation({}, 'htpst://server.com');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should replace HTTP with HTTPS when applicable', async () => {
            const result = await serverViewState.handleServerURLValidation({}, 'http://server.com');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should generate a warning when the server already exists', async () => {
            ServerManager.lookupServerByURL.mockReturnValue({id: 'server-1', url: new URL('https://server.com')});
            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.URLExists);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should generate a warning if the server exists when editing', async () => {
            ServerManager.lookupServerByURL.mockReturnValue({name: 'Test Server 1', id: 'server-1', url: new URL('https://server.com')});
            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com', 'server-2');
            expect(result.status).toBe(URLValidationStatus.URLExists);
            expect(result.validatedURL).toBe('https://server.com/');
            expect(result.existingServerName).toBe('Test Server 1');
        });

        it('should not generate a warning if editing the same server', async () => {
            ServerManager.lookupServerByURL.mockReturnValue({name: 'Test Server 1', id: 'server-1', url: new URL('https://server.com')});
            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com', 'server-1');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should not update the URL if the user is typing https://', async () => {
            let result = await serverViewState.handleServerURLValidation({}, 'h');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'ht');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'htt');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'http');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'HTTP');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'https');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'HTTPS');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'https:');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'https:/');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'https://');
            expect(result.status).toBe(URLValidationStatus.Invalid);
            result = await serverViewState.handleServerURLValidation({}, 'https://a');
            expect(result.status).toBe(URLValidationStatus.OK);
        });

        it('should update the URL if the user is typing something other than http', async () => {
            let result = await serverViewState.handleServerURLValidation({}, 'abchttp');
            expect(result.status).toBe(URLValidationStatus.OK);
            result = await serverViewState.handleServerURLValidation({}, 'abchttps');
            expect(result.status).toBe(URLValidationStatus.OK);
        });

        it('should attempt HTTP when HTTPS fails, and generate a warning', async () => {
            ServerInfo.mockImplementation(({url}) => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    if (url.startsWith('https:')) {
                        throw new Error('HTTPS failed');
                    }

                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: url,
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'http://server.com');
            expect(result.status).toBe(URLValidationStatus.Insecure);
            expect(result.validatedURL).toBe('http://server.com/');
        });

        it('should be able to recognize localhost with a port and add the appropriate prefix', async () => {
            ServerInfo.mockImplementation(({url}) => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    if (url.startsWith('https:')) {
                        throw new Error('HTTPS failed');
                    }

                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: url,
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'localhost:8065');
            expect(result.status).toBe(URLValidationStatus.Insecure);
            expect(result.validatedURL).toBe('http://localhost:8065/');
        });

        it('should show a warning when the ping request times out', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => {
                    throw new Error();
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://not-server.com');
            expect(result.status).toBe(URLValidationStatus.NotMattermost);
            expect(result.validatedURL).toBe('https://not-server.com');
        });

        it('should update the users URL when the Site URL is different', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: 'https://mainserver.com/',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.URLUpdated);
            expect(result.validatedURL).toBe('https://mainserver.com/');
        });

        it('should not update the users URL when the Site URL cannot be parsed', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: 'not-a-url',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should not update the users URL when the Site URL is blank', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: '',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should warn the user when the Site URL is different but unreachable', async () => {
            ServerInfo.mockImplementation(({url}) => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    if (url === 'https://mainserver.com/') {
                        throw new Error('Site URL unreachable');
                    }
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: 'https://mainserver.com/',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.URLNotMatched);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should preserve the original URL with subpaths when validation fails all the way down', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => {
                    throw new Error();
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://not-server.com/some/deep/path');
            expect(result.status).toBe(URLValidationStatus.NotMattermost);
            expect(result.validatedURL).toBe('https://not-server.com/some/deep/path');
        });

        it('should preserve the original URL with subpaths when entered without protocol', async () => {
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => {
                    throw new Error();
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'not-server.com/some/path');
            expect(result.status).toBe(URLValidationStatus.NotMattermost);
            expect(result.validatedURL).toBe('https://not-server.com/some/path');
        });

        it('should use the matched URL when a subpath-stripped URL finds a valid server', async () => {
            ServerInfo.mockImplementation(({url}) => ({
                pingServer: jest.fn().mockImplementation(() => {
                    if (url !== 'https://server.com/') {
                        throw new Error();
                    }
                    return {status: 'OK'};
                }),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    if (url !== 'https://server.com/') {
                        throw new Error();
                    }
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: 'https://server.com/',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com/extra/path');
            expect(result.status).toBe(URLValidationStatus.OK);
            expect(result.validatedURL).toBe('https://server.com/');
        });

        it('should warn the user when the Site URL already exists as another server', async () => {
            ServerManager.lookupServerByURL.mockReturnValue({name: 'Test Server 1', id: 'server-1', url: new URL('https://mainserver.com')});
            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => ({
                    status: 'OK',
                })),
                fetchConfigData: jest.fn().mockImplementation(() => {
                    return {
                        serverVersion: '7.8.0',
                        siteName: 'Mattermost',
                        siteURL: 'https://mainserver.com',
                    };
                }),
            }));

            const result = await serverViewState.handleServerURLValidation({}, 'https://server.com');
            expect(result.status).toBe(URLValidationStatus.URLExists);
            expect(result.validatedURL).toBe('https://mainserver.com/');
            expect(result.existingServerName).toBe('Test Server 1');
        });
    });

    describe('updateAuthServerAllowlist', () => {
        const {session} = jest.requireMock('electron');

        beforeEach(() => {
            session.defaultSession.allowNTLMCredentialsForDomains.mockClear();
        });

        it('should set the allowlist to the hostname of the server', () => {
            ServerManager.getCurrentServer.mockReturnValue({url: new URL('https://server-2.example.org:8443/subpath')});
            const hub = new ServerHub();
            hub.updateAuthServerAllowlist();
            expect(session.defaultSession.allowNTLMCredentialsForDomains).
                toHaveBeenCalledWith('server-2.example.org');
        });

        it('should set an empty allowlist when there is no server', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);
            const hub = new ServerHub();
            hub.updateAuthServerAllowlist();
            expect(session.defaultSession.allowNTLMCredentialsForDomains).toHaveBeenCalledWith('');
        });

        it('should clear server data and empty the allowlist when the server is removed', () => {
            ServerManager.getCurrentServer.mockReturnValue(undefined);
            const hub = new ServerHub();
            hub.handleServerCleanup({id: 'server-2', url: new URL('https://server-2.com')});
            expect(session.defaultSession.clearData).toHaveBeenCalledWith({origins: ['https://server-2.com']});
            expect(session.defaultSession.allowNTLMCredentialsForDomains).toHaveBeenCalledWith('');
        });

        it('should refresh the allowlist when the URL of the server changes', () => {
            const hub = new ServerHub();
            expect(ServerManager.on).toHaveBeenCalledWith(SERVER_URL_CHANGED, hub.updateAuthServerAllowlist);
        });

        // Checks the allowlist for the host of the server.
        // A host containing a comma, semicolon, asterisk, whitespace, or a leading dot is left out.
        // That includes a host that is only that mark, a mark at the end, and a fullwidth form that parses to one of those marks.
        // An underscore host, an IPv6 host, a host of letters and dots, and a trailing dot are allowed.
        it.each([
            {label: 'a comma', hostname: 'a,b.example', expected: ''},
            {label: 'a semicolon', hostname: 'a;b.example', expected: ''},
            {label: 'an asterisk', hostname: 'a*.example', expected: ''},
            {label: 'whitespace', hostname: 'foo bar.example', expected: ''},
            {label: 'a leading dot', hostname: '.example.com', expected: ''},
            {label: 'only an asterisk', hostname: '*', expected: ''},
            {label: 'only a comma', hostname: ',', expected: ''},
            {label: 'only a semicolon', hostname: ';', expected: ''},
            {label: 'only a dot', hostname: '.', expected: ''},
            {label: 'a comma at the end', hostname: 'example.com,', expected: ''},
            {label: 'a semicolon at the end', hostname: 'example.com;', expected: ''},
            {label: 'an asterisk at the end', hostname: 'example.com*', expected: ''},
            {label: 'an asterisk in the middle', hostname: 'ex*ample.com', expected: ''},
            {label: 'whitespace at the end', hostname: 'example.com ', expected: ''},
            {label: 'a comma and an asterisk', hostname: '*,*.example', expected: ''},
            {label: 'a fullwidth asterisk', hostname: 'a\uFF0Ab.example', expected: ''},
            {label: 'a fullwidth comma', hostname: 'a\uFF0Cb.example', expected: ''},
            {label: 'a fullwidth semicolon', hostname: 'a\uFF1Bb.example', expected: ''},
            {label: 'a fullwidth dot at the start', hostname: '\u3002example.com', expected: ''},
            {label: 'an empty value', hostname: '', expected: ''},
            {label: 'an underscore', hostname: 'internal_host.example', expected: 'internal_host.example'},
            {label: 'an IPv6 address', hostname: '[2001:db8::1]', expected: '[2001:db8::1]'},
            {label: 'only letters and dots', hostname: 'good.example', expected: 'good.example'},
            {label: 'a trailing dot', hostname: 'example.com.', expected: 'example.com.'},
        ])('should build the allowlist for a host with $label', ({hostname, expected}) => {
            const url = (!hostname || (/\s/).test(hostname)) ? {hostname} : new URL(`https://${hostname}/`);
            ServerManager.getCurrentServer.mockReturnValue({url});
            const hub = new ServerHub();
            hub.updateAuthServerAllowlist();
            expect(session.defaultSession.allowNTLMCredentialsForDomains).toHaveBeenCalledWith(expected);
        });
    });

    describe('server url hostnames', () => {
        const hub = new ServerHub();
        const typedURL = 'https://server.com';
        const plainURL = 'https://server.example.com';

        // Whitespace does not parse as a url, so it is only checked on add and edit.
        // A value with no scheme is checked beside the https form produced when a scheme is added.
        const allPaths = ['add', 'edit', 'site url'];
        const serverURLCases = [
            ['a comma', 'https://a,b.example', allPaths],
            ['a semicolon', 'https://a;b.example', allPaths],
            ['an asterisk', 'https://a*.example', allPaths],
            ['a leading dot', 'https://.example.com', allPaths],
            ['whitespace', 'https://foo bar.example', ['add', 'edit']],
            ['a percent-encoded asterisk', 'https://a%2A.example', allPaths],
            ['a percent-encoded comma', 'https://a%2C.example', allPaths],
            ['a percent-encoded semicolon', 'https://a%3B.example', allPaths],
            ['a percent-encoded leading dot', 'https://%2Eexample.com', allPaths],
            ['only an asterisk', 'https://*', allPaths],
            ['only a comma', 'https://,', allPaths],
            ['only a semicolon', 'https://;', allPaths],
            ['only a dot', 'https://.', allPaths],
            ['a comma at the end', 'https://example.com,', allPaths],
            ['a semicolon at the end', 'https://example.com;', allPaths],
            ['an asterisk at the end', 'https://example.com*', allPaths],
            ['an asterisk in the middle', 'https://ex*ample.com', allPaths],
            ['whitespace at the end', 'https://example.com ', ['add', 'edit']],
            ['a comma and an asterisk', 'https://*,*.example', allPaths],
            ['a value without a scheme', '*,*.example', allPaths],
            ['another value without a scheme', 'a,b.example', allPaths],
            ['a fullwidth asterisk', 'https://a\uFF0Ab.example', allPaths],
            ['a fullwidth comma', 'https://a\uFF0Cb.example', allPaths],
            ['a fullwidth semicolon', 'https://a\uFF1Bb.example', allPaths],
            ['a fullwidth dot at the start', 'https://\u3002example.com', allPaths],
            ['uppercase letters', 'https://A,B.EXAMPLE', allPaths],
            ['a userinfo prefix', 'https://user:pass@a,b.example', allPaths],
            ['only the scheme', 'https://', allPaths],
            ['an empty url', '', allPaths],
            ['a missing url', undefined, ['add', 'edit']],
        ].flatMap(([label, url, paths]) => paths.map((path) => ({
            label,
            url,
            path,
            outcome: 'omit',
        }))).concat([
            {label: 'only letters and dots', url: plainURL, path: 'add', outcome: 'keep'},
            {label: 'only letters and dots', url: plainURL, path: 'edit', outcome: 'keep'},
            {label: 'an underscore', url: 'https://internal_host.example', path: 'add', outcome: 'keep'},
            {label: 'an underscore', url: 'https://internal_host.example', path: 'edit', outcome: 'keep'},
            {label: 'an IPv6 address', url: 'https://[2001:db8::1]/', path: 'add', outcome: 'keep'},
            {label: 'an IPv6 address', url: 'https://[2001:db8::1]/', path: 'edit', outcome: 'keep'},
        ]);

        beforeEach(() => {
            ServerManager.setServer.mockReset();
            ServerManager.hasServer.mockReset();
            ServerManager.editServer.mockReset();
            ServerManager.lookupServerByURL.mockReset();
            ServerInfo.mockReset();
        });

        // Checks add, edit, and a remote site url. The server url is stored only when the hostname is one plain host.
        it.each(serverURLCases)('should $outcome the server url on $path for $label', async ({url, path, outcome}) => {
            const keep = outcome === 'keep';
            if (path === 'add') {
                const server = {name: 'server', url};
                await hub.handleAddServer({}, server);
                expect(ServerManager.setServer.mock.calls).toEqual(keep ? [[server]] : []);
                return;
            }

            if (path === 'edit') {
                const server = {id: 'server-1', name: 'server', url, isPredefined: false};
                await hub.handleEditServer({}, server);
                expect(ServerManager.editServer.mock.calls).toEqual(keep ? [['server-1', server]] : []);
                return;
            }

            ServerInfo.mockImplementation(() => ({
                pingServer: jest.fn().mockImplementation(() => ({status: 'OK'})),
                fetchConfigData: jest.fn().mockImplementation(() => ({
                    serverVersion: '7.8.0',
                    siteName: 'Mattermost',
                    siteURL: url,
                })),
            }));
            const result = await hub.handleServerURLValidation({}, typedURL);

            // Checks that the remote site url is not copied onto the typed server url.
            expect(result.validatedURL).toBe(`${typedURL}/`);
        });
    });
});
