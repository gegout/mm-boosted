// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import CallsWidgetWindow from 'app/callsWidgetWindow';
import MainWindow from 'app/mainWindow/mainWindow';
import MessageModal from 'app/mainWindow/modals/messageModal';
import ModalManager from 'app/mainWindow/modals/modalManager';
import WebContentsManager from 'app/views/webContentsManager';
import PopoutManager from 'app/windows/popoutManager';
import {BROWSER_HISTORY_PUSH} from 'common/communication';
import Config from 'common/config';
import ServerManager from 'common/servers/serverManager';
import {isMagicLinkUrl} from 'common/utils/url';
import Utils from 'common/utils/util';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {handleWelcomeScreenModal} from 'main/app/intercom';

import {NavigationManager} from './navigationManager';

jest.mock('electron', () => ({
    ipcMain: {
        handle: jest.fn(),
        on: jest.fn(),
    },
}));

jest.mock('app/mainWindow/modals/messageModal', () => ({
    __esModule: true,
    default: {
        showErrorModal: jest.fn(),
    },
}));

jest.mock('app/mainWindow/modals/modalManager', () => ({
    removeModal: jest.fn(),
}));

jest.mock('app/callsWidgetWindow', () => ({
    isCallsWidget: jest.fn(),
    mainViewId: 'mainViewId',
}));

jest.mock('app/views/webContentsManager', () => ({
    getView: jest.fn(),
    getViewByWebContentsId: jest.fn(),
}));

jest.mock('common/communication', () => ({
    BROWSER_HISTORY_PUSH: 'BROWSER_HISTORY_PUSH',
    LOAD_FAILED: 'LOAD_FAILED',
    LOAD_SUCCESS: 'LOAD_SUCCESS',
}));

jest.mock('common/log', () => ({
    Logger: jest.fn().mockImplementation(() => ({
        error: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn(),
        silly: jest.fn(),
    })),
}));

jest.mock('common/servers/serverManager', () => ({
    lookupServerByURL: jest.fn(),
    hasServer: jest.fn(),
    getRemoteInfo: jest.fn(),
    getServer: jest.fn(),
}));

jest.mock('common/config', () => ({
    enableServerManagement: true,
}));

jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
    show: jest.fn(),
}));

jest.mock('common/utils/url', () => ({
    parseURL: (url) => {
        try {
            return new URL(url);
        } catch (e) {
            return null;
        }
    },
    getFormattedPathName: (pathname) => (pathname.length ? pathname : '/'),
    isMagicLinkUrl: jest.fn(() => false),
}));

jest.mock('common/utils/util', () => ({
    isVersionGreaterThanOrEqualTo: jest.fn(),
}));

jest.mock('common/views/viewManager', () => ({
    getMainView: jest.fn(),
    getView: jest.fn(),
    getViewLog: jest.fn(() => ({
        debug: jest.fn(),
        error: jest.fn(),
    })),
    isMainView: jest.fn(),
    createView: jest.fn(),
}));

jest.mock('main/app/intercom', () => ({
    handleWelcomeScreenModal: jest.fn(),
}));

jest.mock('app/windows/popoutManager', () => ({
    getWindow: jest.fn(),
}));

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn((key, fallback) => fallback),
}));

describe('app/navigationManager', () => {
    describe('openLink', () => {
        const navigationManager = new NavigationManager();
        navigationManager.init();
        const baseView = {
            resetLoadingStatus: jest.fn(),
            load: jest.fn(),
            once: jest.fn(),
            isReady: jest.fn(),
            sendToRenderer: jest.fn(),
            removeListener: jest.fn(),
            id: 'view1',
            serverId: 'server1',
        };
        const server = {id: 'server1', url: new URL('http://server-1.com/'), isLoggedIn: false};

        beforeEach(() => {
            jest.clearAllMocks();
            isMagicLinkUrl.mockReturnValue(false);
            ServerManager.lookupServerByURL.mockReturnValue(server);
            ServerManager.getRemoteInfo.mockReturnValue(undefined);
            ViewManager.getMainView.mockReturnValue({id: 'view1'});
            WebContentsManager.getView.mockReturnValue(baseView);
            baseView.isReady.mockReturnValue(false);
            Config.enableServerManagement = true;
        });

        it('should queue the link until init, then open it', () => {
            const nav = new NavigationManager();
            nav.openLink('mattermost://server-1.com/deep/link?thing=yes');
            expect(ServerManager.lookupServerByURL).not.toHaveBeenCalled();
            expect(nav.queuedDeepLink).toBe('mattermost://server-1.com/deep/link?thing=yes');

            nav.init();
            expect(ServerManager.lookupServerByURL).toHaveBeenCalledWith(new URL('mattermost://server-1.com/deep/link?thing=yes'), true);
            expect(nav.queuedDeepLink).toBeUndefined();
            expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/deep/link?thing=yes');
        });

        it('should show the main window and load the URL into the main view', () => {
            navigationManager.openLink('mattermost://server-1.com/deep/link?thing=yes');

            expect(ViewManager.getMainView).toHaveBeenCalled();
            expect(WebContentsManager.getView).toHaveBeenCalledWith('view1');
            expect(MainWindow.show).toHaveBeenCalled();
            expect(baseView.resetLoadingStatus).toHaveBeenCalled();
            expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/deep/link?thing=yes');
            expect(baseView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should send the URL to the view if its already loaded on a 6.0 server', () => {
            ServerManager.getRemoteInfo.mockReturnValue({serverVersion: '6.0.0'});
            Utils.isVersionGreaterThanOrEqualTo.mockReturnValue(true);
            baseView.isReady.mockReturnValue(true);

            navigationManager.openLink('mattermost://server-1.com/deep/link?thing=yes');

            expect(MainWindow.show).toHaveBeenCalled();
            expect(baseView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/deep/link?thing=yes');
            expect(baseView.load).not.toHaveBeenCalled();
        });

        it('should load a magic link directly even when the view is ready', () => {
            ServerManager.getRemoteInfo.mockReturnValue({serverVersion: '6.0.0'});
            Utils.isVersionGreaterThanOrEqualTo.mockReturnValue(true);
            baseView.isReady.mockReturnValue(true);
            isMagicLinkUrl.mockReturnValue(true);

            navigationManager.openLink('mattermost://server-1.com/login/one_time_link?t=abc');

            expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/login/one_time_link?t=abc');
            expect(baseView.sendToRenderer).not.toHaveBeenCalled();
        });

        it('should do nothing when the main view is missing', () => {
            WebContentsManager.getView.mockReturnValue(null);

            navigationManager.openLink('mattermost://server-1.com/deep/link?thing=yes');

            expect(MainWindow.show).not.toHaveBeenCalled();
            expect(baseView.load).not.toHaveBeenCalled();
        });

        it('should do nothing when there is no main view', () => {
            ViewManager.getMainView.mockReturnValue(undefined);

            navigationManager.openLink('mattermost://server-1.com/deep/link?thing=yes');

            expect(MainWindow.show).not.toHaveBeenCalled();
            expect(baseView.load).not.toHaveBeenCalled();
        });

        describe('signed in', () => {
            const signedInServer = {...server, isLoggedIn: true};
            const nav = new NavigationManager();
            nav.init();
            const opener = jest.fn();
            nav.setSignedInOpener(opener);

            beforeEach(() => {
                opener.mockReset();
                opener.mockResolvedValue(undefined);
                ServerManager.lookupServerByURL.mockReturnValue(signedInServer);
            });

            it('should hand the path to the registered opener and do nothing else', () => {
                nav.openLink('mattermost://server-1.com/deep/link?thing=yes');

                expect(opener).toHaveBeenCalledWith('/deep/link?thing=yes');
                expect(ViewManager.getMainView).not.toHaveBeenCalled();
                expect(MainWindow.show).not.toHaveBeenCalled();
                expect(baseView.load).not.toHaveBeenCalled();
                expect(baseView.sendToRenderer).not.toHaveBeenCalled();
            });

            it('should give a path relative to the server when the server has a subpath', () => {
                ServerManager.lookupServerByURL.mockReturnValue({...signedInServer, url: new URL('http://server-1.com/subpath/')});

                nav.openLink('mattermost://server-1.com/subpath/deep/link?thing=yes');

                expect(opener).toHaveBeenCalledWith('/deep/link?thing=yes');
            });

            it('should not throw when the opener fails', async () => {
                opener.mockRejectedValue(new Error('failed'));

                expect(() => nav.openLink('mattermost://server-1.com/deep/link')).not.toThrow();
                await Promise.resolve();

                expect(opener).toHaveBeenCalledWith('/deep/link');
                expect(baseView.load).not.toHaveBeenCalled();
            });

            it('should not use the opener when the server is signed out', () => {
                ServerManager.lookupServerByURL.mockReturnValue(server);

                nav.openLink('mattermost://server-1.com/deep/link?thing=yes');

                expect(opener).not.toHaveBeenCalled();
                expect(MainWindow.show).toHaveBeenCalled();
                expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/deep/link?thing=yes');
            });

            it('should not use the opener for a magic link', () => {
                isMagicLinkUrl.mockReturnValue(true);

                nav.openLink('mattermost://server-1.com/login/one_time_link?t=abc');

                expect(opener).not.toHaveBeenCalled();
                expect(MainWindow.show).toHaveBeenCalled();
                expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/login/one_time_link?t=abc');
            });

            it('should use the main view when no opener was registered', () => {
                navigationManager.openLink('mattermost://server-1.com/deep/link?thing=yes');

                expect(opener).not.toHaveBeenCalled();
                expect(MainWindow.show).toHaveBeenCalled();
                expect(baseView.load).toHaveBeenCalledWith('http://server-1.com/deep/link?thing=yes');
            });
        });

        describe('link to a URL that is not on the configured server', () => {
            beforeEach(() => {
                ServerManager.lookupServerByURL.mockReturnValue(null);
            });

            it('should show the other server error when a server is configured', () => {
                ServerManager.hasServer.mockReturnValue(true);

                navigationManager.openLink('mattermost://server-2.com/deep/link?thing=yes');

                expect(MessageModal.showErrorModal).toHaveBeenCalledWith('Link to another server', expect.any(String));
                expect(ModalManager.removeModal).not.toHaveBeenCalled();
                expect(handleWelcomeScreenModal).not.toHaveBeenCalled();
                expect(MainWindow.show).not.toHaveBeenCalled();
                expect(baseView.load).not.toHaveBeenCalled();
            });

            it('should show the other server error even when server management is disabled', () => {
                ServerManager.hasServer.mockReturnValue(true);
                Config.enableServerManagement = false;

                navigationManager.openLink('mattermost://server-2.com/deep/link?thing=yes');

                expect(MessageModal.showErrorModal).toHaveBeenCalledWith('Link to another server', expect.any(String));
                expect(handleWelcomeScreenModal).not.toHaveBeenCalled();
            });

            it('should start the welcome screen with the address when no server exists', () => {
                ServerManager.hasServer.mockReturnValue(false);

                navigationManager.openLink('mattermost://server-2.com/deep/link?thing=yes');

                expect(ModalManager.removeModal).toHaveBeenCalledWith('welcomeScreen');
                expect(handleWelcomeScreenModal).toHaveBeenCalledWith('server-2.com/deep/link?thing=yes');
                expect(MessageModal.showErrorModal).not.toHaveBeenCalled();
            });

            it('should not start the welcome screen but show a dialog when server management is disabled by policy', () => {
                ServerManager.hasServer.mockReturnValue(false);
                Config.enableServerManagement = false;

                navigationManager.openLink('mattermost://server-2.com/deep/link?thing=yes');

                expect(ModalManager.removeModal).not.toHaveBeenCalled();
                expect(handleWelcomeScreenModal).not.toHaveBeenCalled();
                expect(MessageModal.showErrorModal).toHaveBeenCalledWith('Unable to add server', expect.any(String));
            });
        });

        it('should handle null URL gracefully', () => {
            navigationManager.openLink(null);

            expect(ServerManager.lookupServerByURL).not.toHaveBeenCalled();
            expect(MessageModal.showErrorModal).not.toHaveBeenCalled();
        });

        it('should handle empty URL gracefully', () => {
            navigationManager.openLink('');

            expect(ServerManager.lookupServerByURL).not.toHaveBeenCalled();
            expect(MessageModal.showErrorModal).not.toHaveBeenCalled();
        });

        it('should handle unparseable URL gracefully and show error dialog', () => {
            navigationManager.openLink('not-a-valid-url');

            expect(ServerManager.lookupServerByURL).not.toHaveBeenCalled();
            expect(MessageModal.showErrorModal).toHaveBeenCalledWith('Invalid Link', expect.any(String));
        });
    });

    describe('openLinkInNewWindow', () => {
        const navigationManager = new NavigationManager();
        const server = {id: 'server1', url: new URL('http://server-1.com/')};

        beforeEach(() => {
            jest.clearAllMocks();
            ServerManager.lookupServerByURL.mockReturnValue(server);
            ViewManager.createView.mockReturnValue({id: 'newView1'});
        });

        it('should create a window view with the path of the link as initial path', () => {
            navigationManager.openLinkInNewWindow('http://server-1.com/deep/link?thing=yes');

            expect(ViewManager.createView).toHaveBeenCalledWith(server, ViewType.WINDOW, '/deep/link?thing=yes');
            expect(MessageModal.showErrorModal).not.toHaveBeenCalled();
        });

        it('should give a path relative to the server when the server has a subpath', () => {
            const subpathServer = {id: 'server1', url: new URL('http://server-1.com/subpath/')};
            ServerManager.lookupServerByURL.mockReturnValue(subpathServer);

            navigationManager.openLinkInNewWindow('http://server-1.com/subpath/deep/link');

            expect(ViewManager.createView).toHaveBeenCalledWith(subpathServer, ViewType.WINDOW, '/deep/link');
        });

        it('should show the view limit error when the view cannot be created', () => {
            ViewManager.createView.mockReturnValue(undefined);

            navigationManager.openLinkInNewWindow('http://server-1.com/deep/link?thing=yes');

            expect(MessageModal.showErrorModal).toHaveBeenCalledWith('View limit reached', expect.any(String));
        });

        it('should do nothing for a URL that is not on the server', () => {
            ServerManager.lookupServerByURL.mockReturnValue(null);

            navigationManager.openLinkInNewWindow('http://server-2.com/deep/link');

            expect(ViewManager.createView).not.toHaveBeenCalled();
            expect(MessageModal.showErrorModal).not.toHaveBeenCalled();
        });

        it('should do nothing for an invalid URL', () => {
            navigationManager.openLinkInNewWindow('not-a-valid-url');

            expect(ServerManager.lookupServerByURL).not.toHaveBeenCalled();
            expect(ViewManager.createView).not.toHaveBeenCalled();
        });
    });

    describe('handleBrowserHistoryPush', () => {
        const navigationManager = new NavigationManager();
        const mockView = {
            id: 'test-view',
            webContentsId: 1,
            serverId: 'server-1',
            sendToRenderer: jest.fn(),
            updateHistoryButton: jest.fn(),
        };
        const mockServer = {
            id: 'server-1',
            url: new URL('http://server-1.com'),
            isLoggedIn: true,
        };

        beforeEach(() => {
            CallsWidgetWindow.isCallsWidget.mockReturnValue(false);
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockView);
            ServerManager.getServer.mockReturnValue(mockServer);
            ViewManager.isMainView.mockReturnValue(false);
        });

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should process browser history push for logged in user', () => {
            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(mockView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockView.updateHistoryButton).toHaveBeenCalled();
        });

        it('should process browser history push for primary view even when not logged in', () => {
            ServerManager.getServer.mockReturnValue({
                ...mockServer,
                isLoggedIn: false,
            });
            ViewManager.isMainView.mockReturnValue(true);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(mockView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockView.updateHistoryButton).toHaveBeenCalled();
        });

        it('should not process browser history push when view not found', () => {
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
            expect(mockView.updateHistoryButton).not.toHaveBeenCalled();
        });

        it('should not process browser history push when not logged in and not primary view', () => {
            ServerManager.getServer.mockReturnValue({
                ...mockServer,
                isLoggedIn: false,
            });
            ViewManager.isMainView.mockReturnValue(false);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
            expect(mockView.updateHistoryButton).not.toHaveBeenCalled();
        });

        it('should not process browser history push when server not found', () => {
            ServerManager.getServer.mockReturnValue(null);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
            expect(mockView.updateHistoryButton).not.toHaveBeenCalled();
        });

        it('should use parent view when current view has parentViewId and view type is MAIN', () => {
            const mockParentView = {
                id: 'parent-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };
            const mockViewWithParent = {
                ...mockView,
                parentViewId: 'parent-view',
            };
            const mockMainWindow = {
                isFocused: jest.fn().mockReturnValue(false),
                focus: jest.fn(),
            };

            // Override the beforeEach mocks by setting up after they run
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockViewWithParent);
            WebContentsManager.getView.mockReturnValue(mockParentView);
            ViewManager.getView.mockReturnValue({id: 'parent-view', type: ViewType.MAIN});
            MainWindow.get.mockReturnValue(mockMainWindow);

            // Call the method
            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(WebContentsManager.getView).toHaveBeenCalledWith('parent-view');
            expect(ViewManager.getView).toHaveBeenCalledWith('parent-view');
            expect(MainWindow.get).toHaveBeenCalled();
            expect(mockMainWindow.isFocused).toHaveBeenCalled();
            expect(mockMainWindow.focus).toHaveBeenCalled();
            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockParentView.updateHistoryButton).toHaveBeenCalled();
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
            expect(mockView.updateHistoryButton).not.toHaveBeenCalled();
        });

        it('should show popout window when parent view has view type WINDOW', () => {
            const mockParentView = {
                id: 'parent-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };
            const mockViewWithParent = {
                ...mockView,
                parentViewId: 'parent-view',
            };
            const mockBrowserWindow = {
                show: jest.fn(),
            };
            const mockPopoutWindow = {
                browserWindow: mockBrowserWindow,
            };

            // Override the beforeEach mocks by setting up after they run
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockViewWithParent);
            WebContentsManager.getView.mockReturnValue(mockParentView);
            ViewManager.getView.mockReturnValue({id: 'parent-view', type: ViewType.WINDOW});
            PopoutManager.getWindow.mockReturnValue(mockPopoutWindow);

            // Call the method
            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(WebContentsManager.getView).toHaveBeenCalledWith('parent-view');
            expect(ViewManager.getView).toHaveBeenCalledWith('parent-view');
            expect(PopoutManager.getWindow).toHaveBeenCalledWith('parent-view');
            expect(mockBrowserWindow.show).toHaveBeenCalled();
            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockParentView.updateHistoryButton).toHaveBeenCalled();
        });

        it('should handle case when parent view exists but ViewManager.getView returns null', () => {
            const mockParentView = {
                id: 'parent-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };
            const mockViewWithParent = {
                ...mockView,
                parentViewId: 'parent-view',
            };

            // Override the beforeEach mocks by setting up after they run
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockViewWithParent);
            WebContentsManager.getView.mockReturnValue(mockParentView);
            ViewManager.getView.mockReturnValue(null);

            // Call the method
            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(WebContentsManager.getView).toHaveBeenCalledWith('parent-view');
            expect(ViewManager.getView).toHaveBeenCalledWith('parent-view');
            expect(MainWindow.get).not.toHaveBeenCalled();
            expect(PopoutManager.getWindow).not.toHaveBeenCalled();
            expect(mockParentView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockParentView.updateHistoryButton).toHaveBeenCalled();
        });

        it('should handle case when parent view does not exist', () => {
            const mockViewWithParent = {
                ...mockView,
                parentViewId: 'non-existent-parent',
            };

            // Override the beforeEach mocks by setting up after they run
            WebContentsManager.getViewByWebContentsId.mockReturnValue(mockViewWithParent);
            WebContentsManager.getView.mockReturnValue(null);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            // Should not call any sendToRenderer or updateHistoryButton
            expect(mockView.sendToRenderer).not.toHaveBeenCalled();
            expect(mockView.updateHistoryButton).not.toHaveBeenCalled();
        });

        it('should use calls widget parent view id when calls widget is pushing browser history', () => {
            const mockCallsWidgetView = {
                id: 'calls-main-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };

            CallsWidgetWindow.isCallsWidget.mockReturnValue(true);
            WebContentsManager.getView.mockReturnValue(mockCallsWidgetView);
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(WebContentsManager.getView).toHaveBeenCalledWith('mainViewId');
            expect(WebContentsManager.getViewByWebContentsId).not.toHaveBeenCalled();
            expect(mockCallsWidgetView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockCallsWidgetView.updateHistoryButton).toHaveBeenCalled();
        });

        it('should focus main window when calls widget is pushing browser history', () => {
            const mockCallsWidgetView = {
                id: 'calls-main-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };
            const mockMainWindow = {
                isFocused: jest.fn().mockReturnValue(false),
                focus: jest.fn(),
            };

            CallsWidgetWindow.isCallsWidget.mockReturnValue(true);
            WebContentsManager.getView.mockReturnValue(mockCallsWidgetView);
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);
            ViewManager.getView.mockReturnValue({id: 'calls-main-view', type: ViewType.MAIN});
            MainWindow.get.mockReturnValue(mockMainWindow);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(ViewManager.getView).toHaveBeenCalledWith('calls-main-view');
            expect(MainWindow.get).toHaveBeenCalled();
            expect(mockMainWindow.isFocused).toHaveBeenCalled();
            expect(mockMainWindow.focus).toHaveBeenCalled();
        });

        it('should show popout window when calls widget view type is WINDOW', () => {
            const mockCallsWidgetView = {
                id: 'calls-main-view',
                webContentsId: 2,
                serverId: 'server-1',
                sendToRenderer: jest.fn(),
                updateHistoryButton: jest.fn(),
            };
            const mockBrowserWindow = {
                show: jest.fn(),
            };
            const mockPopoutWindow = {
                browserWindow: mockBrowserWindow,
            };

            CallsWidgetWindow.isCallsWidget.mockReturnValue(true);
            WebContentsManager.getView.mockReturnValue(mockCallsWidgetView);
            WebContentsManager.getViewByWebContentsId.mockReturnValue(null);
            ViewManager.getView.mockReturnValue({id: 'calls-main-view', type: ViewType.WINDOW});
            PopoutManager.getWindow.mockReturnValue(mockPopoutWindow);

            navigationManager.handleBrowserHistoryPush({sender: {id: 1}}, '/team/channel');

            expect(ViewManager.getView).toHaveBeenCalledWith('calls-main-view');
            expect(PopoutManager.getWindow).toHaveBeenCalledWith('calls-main-view');
            expect(mockBrowserWindow.show).toHaveBeenCalled();
            expect(mockCallsWidgetView.sendToRenderer).toHaveBeenCalledWith(BROWSER_HISTORY_PUSH, '/team/channel');
            expect(mockCallsWidgetView.updateHistoryButton).toHaveBeenCalled();
        });
    });
});
