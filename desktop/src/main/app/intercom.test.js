// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {app} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import MessageModal from 'app/mainWindow/modals/messageModal';
import ModalManager from 'app/mainWindow/modals/modalManager';
import ServerManager from 'common/servers/serverManager';
import {getLocalPreload} from 'main/utils';

import {
    handleWelcomeScreenModal,
    handleMainWindowIsShown,
    handleToggleSecureInput,
    handleShowSettingsModal,
} from './intercom';

jest.mock('electron', () => ({
    app: {
        setSecureKeyboardEntryEnabled: jest.fn(),
        once: jest.fn(),
        emit: jest.fn(),
        removeListener: jest.fn(),
    },
}));
jest.mock('main/secureStorage', () => ({
    setSecret: jest.fn(),
    deleteSecret: jest.fn(),
    getSecret: jest.fn(),
}));

jest.mock('common/config', () => ({
    setServers: jest.fn(),
}));
jest.mock('main/notifications', () => ({}));
jest.mock('common/servers/serverManager', () => ({
    hasServer: jest.fn(),
    setServer: jest.fn(),
    editServer: jest.fn(),
    removeServer: jest.fn(),
    getServer: jest.fn(),
}));
jest.mock('main/utils', () => ({
    getLocalPreload: jest.fn(),
}));
jest.mock('common/views/viewManager', () => ({}));
jest.mock('app/mainWindow/modals/modalManager', () => ({
    addModal: jest.fn(),
    addPriorityModal: jest.fn(),
    modalQueue: [],
}));
jest.mock('app/mainWindow/modals/messageModal', () => ({
    isCloseConfirmOpen: jest.fn(),
}));
jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
    once: jest.fn(),
    on: jest.fn(),
}));

jest.mock('./app', () => ({}));

describe('main/app/intercom', () => {
    describe('handleWelcomeScreenModal', () => {
        beforeEach(() => {
            getLocalPreload.mockReturnValue('/some/preload.js');
            MainWindow.get.mockReturnValue({});

            ServerManager.hasServer.mockReturnValue(false);
        });

        it('should show welcomeScreen modal', async () => {
            const promise = Promise.resolve({});
            ModalManager.addModal.mockReturnValue(promise);

            handleWelcomeScreenModal();
            expect(ModalManager.addModal).toHaveBeenCalledWith('welcomeScreen', 'mattermost-desktop://renderer/welcomeScreen.html', '/some/preload.js', {prefillURL: undefined}, {}, true);
        });

        // The welcome screen stores a server only when the url has one plain host.
        // A value with no scheme is checked beside the https form produced when a scheme is added.
        it.each([
            {label: 'a comma', url: 'https://a,b.example', outcome: 'omit'},
            {label: 'a comma and an asterisk', url: 'https://*,*.example', outcome: 'omit'},
            {label: 'a value without a scheme', url: '*,*.example', outcome: 'omit'},
            {label: 'another value without a scheme', url: 'a,b.example', outcome: 'omit'},
            {label: 'only the scheme', url: 'https://', outcome: 'omit'},
            {label: 'an empty url', url: '', outcome: 'omit'},
            {label: 'a missing url', url: undefined, outcome: 'omit'},
            {label: 'only letters and dots', url: 'https://server.example.com', outcome: 'keep'},
            {label: 'an underscore', url: 'https://internal_host.example', outcome: 'keep'},
            {label: 'an IPv6 address', url: 'https://[2001:db8::1]/', outcome: 'keep'},
        ])('should $outcome the server url from the welcome screen for $label', async ({url, outcome}) => {
            ServerManager.setServer.mockClear();
            const data = {name: 'server', url};
            const promise = Promise.resolve(data);
            ModalManager.addModal.mockReturnValue(promise);

            handleWelcomeScreenModal();
            await promise;

            if (outcome === 'keep') {
                expect(ServerManager.setServer).toHaveBeenCalledWith(data, undefined);
                return;
            }
            expect(ServerManager.setServer).not.toHaveBeenCalled();
        });

        it('should load the path of the prefilled URL on the server that was set', async () => {
            ServerManager.setServer.mockClear();
            const data = {name: 'server', url: 'https://server.example.com'};
            const promise = Promise.resolve(data);
            ModalManager.addModal.mockReturnValue(promise);

            handleWelcomeScreenModal('server.example.com/team/channels/town-square');
            await promise;

            expect(ModalManager.addModal).toHaveBeenCalledWith('welcomeScreen', expect.any(String), '/some/preload.js', {prefillURL: 'server.example.com/team/channels/town-square'}, {}, true);
            expect(ServerManager.setServer).toHaveBeenCalledWith(data, new URL('https://server.example.com/team/channels/town-square'));
        });

        it('should do nothing without a main window', () => {
            ModalManager.addModal.mockClear();
            MainWindow.get.mockReturnValue(undefined);

            handleWelcomeScreenModal();

            expect(ModalManager.addModal).not.toHaveBeenCalled();
        });
    });

    describe('handleMainWindowIsShown', () => {
        beforeEach(() => {
            ModalManager.addModal.mockReset();
        });

        it('MM-48079 should not show onboarding screen or server screen if GPO server is pre-configured', () => {
            getLocalPreload.mockReturnValue('/some/preload.js');
            MainWindow.get.mockReturnValue({
                isVisible: () => true,
                once: jest.fn(),
            });
            ServerManager.hasServer.mockReturnValue(true);

            handleMainWindowIsShown();
            expect(ModalManager.addModal).not.toHaveBeenCalled();
        });

        it('should show the welcome screen when there is no server', () => {
            getLocalPreload.mockReturnValue('/some/preload.js');
            const mainWindow = {
                isVisible: () => true,
                once: jest.fn(),
            };
            MainWindow.get.mockReturnValue(mainWindow);
            ServerManager.hasServer.mockReturnValue(false);

            handleMainWindowIsShown();

            expect(ModalManager.addModal).toHaveBeenCalledTimes(1);
            expect(ModalManager.addModal).toHaveBeenCalledWith('welcomeScreen', 'mattermost-desktop://renderer/welcomeScreen.html', '/some/preload.js', {prefillURL: undefined}, mainWindow, true);
        });

        it('should wait for the main window to be shown, then decide with the server known at that time', () => {
            getLocalPreload.mockReturnValue('/some/preload.js');
            const mainWindow = {
                isVisible: () => false,
                once: jest.fn(),
            };
            MainWindow.get.mockReturnValue(mainWindow);
            ServerManager.hasServer.mockReturnValue(true);

            handleMainWindowIsShown();

            expect(ModalManager.addModal).not.toHaveBeenCalled();
            expect(mainWindow.once).toHaveBeenCalledWith('show', expect.any(Function));

            ServerManager.hasServer.mockReturnValue(false);
            mainWindow.once.mock.calls[0][1]();

            expect(ModalManager.addModal).toHaveBeenCalledWith('welcomeScreen', expect.any(String), '/some/preload.js', {prefillURL: undefined}, mainWindow, true);
        });
    });

    describe('handleShowSettingsModal', () => {
        beforeEach(() => {
            getLocalPreload.mockReturnValue('/some/preload.js');
            MainWindow.get.mockReturnValue({});
        });

        it('should open settings modal using addPriorityModal', () => {
            handleShowSettingsModal();
            expect(ModalManager.addPriorityModal).toHaveBeenCalledWith('settingsModal', 'mattermost-desktop://renderer/settings.html', '/some/preload.js', null, {});
        });

        it('should not open settings modal if no main window', () => {
            MainWindow.get.mockReturnValue(null);
            handleShowSettingsModal();
            expect(ModalManager.addPriorityModal).not.toHaveBeenCalled();
        });

        it('should not open settings modal while the close app modal is open', () => {
            MessageModal.isCloseConfirmOpen.mockReturnValue(true);
            handleShowSettingsModal();
            expect(ModalManager.addPriorityModal).not.toHaveBeenCalled();
        });
    });

    describe('handleToggleSecureInput', () => {
        beforeEach(() => {
            MainWindow.get.mockReturnValue({
                isFocused: () => true,
            });
        });

        afterEach(() => {
            jest.resetAllMocks();
        });

        it('should not fire for OSes that are not macOS', () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', {
                value: 'linux',
            });

            handleToggleSecureInput({}, true);

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });

            expect(app.setSecureKeyboardEntryEnabled).not.toHaveBeenCalled();
        });

        it('should not fire if window is not focused', () => {
            MainWindow.get.mockReturnValue({isFocused: () => false});
            handleToggleSecureInput({}, true);

            expect(app.setSecureKeyboardEntryEnabled).not.toHaveBeenCalled();
        });
    });
});
