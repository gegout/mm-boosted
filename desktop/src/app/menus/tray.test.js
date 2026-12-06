// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Menu} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import MessageModal from 'app/mainWindow/modals/messageModal';
import ModalManager from 'app/mainWindow/modals/modalManager';
import ServerManager from 'common/servers/serverManager';
import {localizeMessage} from 'main/i18nManager';

import createTrayMenu from './tray';

jest.mock('electron', () => ({
    Menu: {
        buildFromTemplate: jest.fn(),
    },
}));

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn(),
}));

jest.mock('common/servers/serverManager', () => ({
    getCurrentServer: jest.fn(),
}));
jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
    show: jest.fn(),
    sendToRenderer: jest.fn(),
    on: jest.fn(),
}));
jest.mock('app/mainWindow/modals/modalManager', () => ({
    addModal: jest.fn(),
}));
jest.mock('app/mainWindow/modals/messageModal', () => ({
    isCloseConfirmOpen: jest.fn(),
}));
jest.mock('main/utils', () => ({
    getLocalPreload: jest.fn((file) => file),
}));
jest.mock('common/constants', () => ({
    ModalConstants: {
        SETTINGS_MODAL: 'settings-modal',
    },
}));

describe('main/menus/tray', () => {
    it('should show a single entry for the current server', () => {
        ServerManager.getCurrentServer.mockReturnValue({
            id: 'server-1',
            name: 'Test Server',
            url: 'http://test.com',
        });
        localizeMessage.mockReturnValue('Settings');
        createTrayMenu();

        const template = Menu.buildFromTemplate.mock.calls[0][0];
        expect(template[0]).toEqual(expect.objectContaining({label: 'Test Server'}));
        expect(template.filter((item) => item.label).map((item) => item.label)).toEqual(['Test Server', 'Settings']);
    });

    it('should not show a server entry when no server is configured', () => {
        ServerManager.getCurrentServer.mockReturnValue(undefined);
        localizeMessage.mockReturnValue('Settings');
        createTrayMenu();

        const template = Menu.buildFromTemplate.mock.calls[0][0];
        expect(template).toEqual([
            {type: 'separator'},
            expect.objectContaining({label: 'Settings'}),
            {type: 'separator'},
            {role: 'quit'},
        ]);
    });

    it('should truncate a server name longer than 50 characters', () => {
        ServerManager.getCurrentServer.mockReturnValue({
            id: 'server-1',
            name: 'a'.repeat(51),
            url: 'http://test.com',
        });
        createTrayMenu();

        const template = Menu.buildFromTemplate.mock.calls[0][0];
        expect(template[0].label).toBe(`${'a'.repeat(50)}...`);
    });

    it('should open main window if it is not visible when clicking a server', () => {
        ServerManager.getCurrentServer.mockReturnValue({
            id: 'server-1',
            name: 'Test Server',
            url: 'http://test.com',
        });

        const mockWindow = {
            isVisible: jest.fn().mockReturnValue(false),
        };
        MainWindow.get.mockReturnValue(mockWindow);

        createTrayMenu();

        const template = Menu.buildFromTemplate.mock.calls[0][0];
        const serverMenuItem = template.find((item) => item.label === 'Test Server');

        expect(serverMenuItem).toBeDefined();
        expect(serverMenuItem.click).toBeDefined();

        serverMenuItem.click();

        expect(MainWindow.show).toHaveBeenCalled();
    });

    it('should open main window if it is not visible when clicking settings', () => {
        ServerManager.getCurrentServer.mockReturnValue(undefined);
        localizeMessage.mockReturnValue('Settings');

        const mockWindow = {
            isVisible: jest.fn().mockReturnValue(false),
            show: jest.fn(),
        };
        MainWindow.get.mockReturnValue(mockWindow);

        createTrayMenu();

        const template = Menu.buildFromTemplate.mock.calls[0][0];
        const settingsMenuItem = template.find((item) => item.label === 'Settings');

        expect(settingsMenuItem).toBeDefined();
        expect(settingsMenuItem.click).toBeDefined();

        settingsMenuItem.click();

        expect(mockWindow.show).toHaveBeenCalled();
        expect(ModalManager.addModal).toHaveBeenCalled();
    });

    it('should not open settings while the close app modal is open', () => {
        ServerManager.getCurrentServer.mockReturnValue(undefined);
        localizeMessage.mockReturnValue('Settings');
        MainWindow.get.mockReturnValue({show: jest.fn()});
        MessageModal.isCloseConfirmOpen.mockReturnValue(true);
        ModalManager.addModal.mockClear();
        Menu.buildFromTemplate.mockImplementation((template) => template);

        const template = createTrayMenu();
        template.find((item) => item.label === 'Settings').click();

        expect(ModalManager.addModal).not.toHaveBeenCalled();
    });
});
