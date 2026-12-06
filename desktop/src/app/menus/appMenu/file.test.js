// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserWindow} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import PopoutManager from 'app/windows/popoutManager';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';
import {handleShowSettingsModal} from 'main/app/intercom';
import {localizeMessage} from 'main/i18nManager';

import {createAppMenu, createFileMenu} from './file';

jest.mock('electron', () => ({
    app: {
        name: 'AppName',
        getVersion: () => '5.0.0',
        getAppPath: () => '',
    },
    BrowserWindow: {
        getFocusedWindow: jest.fn(),
    },
}));

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn(),
}));

jest.mock('common/servers/serverManager', () => ({
    getCurrentServerId: jest.fn(),
    getServer: jest.fn(),
}));

jest.mock('common/views/viewManager', () => ({
    isViewLimitReached: jest.fn(),
    createView: jest.fn(),
}));

jest.mock('app/windows/popoutManager', () => ({
    createNewWindow: jest.fn(),
}));

jest.mock('app/mainWindow/mainWindow', () => ({
    get: jest.fn(),
}));

jest.mock('main/app/intercom', () => ({
    handleShowSettingsModal: jest.fn(),
}));

describe('app/menus/appMenu/file', () => {
    const servers = [
        {
            id: 'server-1',
            name: 'example',
            url: 'http://example.com',
        },
        {
            id: 'server-2',
            name: 'github',
            url: 'https://github.com/',
        },
    ];

    let originalPlatform;

    beforeEach(() => {
        originalPlatform = process.platform;
        ServerManager.getCurrentServerId.mockReturnValue(servers[0].id);
        ServerManager.getServer.mockReturnValue(servers[0]);
        ViewManager.isViewLimitReached.mockReturnValue(false);
        MainWindow.get.mockReturnValue({});
    });

    afterEach(() => {
        Object.defineProperty(process, 'platform', {
            value: originalPlatform,
        });
    });

    describe('createAppMenu', () => {
        let originalPlatform;
        beforeAll(() => {
            originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', {
                value: 'darwin',
            });
        });

        afterAll(() => {
            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });

        it('should have first menu name as AppName', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.file.about') {
                    return 'About AppName';
                }
                return id;
            });
            const menu = createAppMenu();
            expect(menu.label).toBe('&AppName');
        });

        it('should include About <appname> in menu on mac', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.file.about') {
                    return 'About AppName';
                }
                return id;
            });
            const menu = createAppMenu();
            const menuItem = menu.submenu.find((item) => item.label === 'About AppName');
            expect(menuItem).not.toBe(undefined);
            expect(menuItem.role).toBe('about');
        });

        it('should contain hide options', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.file') {
                    return '&AppName';
                }
                return id;
            });
            const menu = createAppMenu();
            expect(menu.submenu).toContainEqual(expect.objectContaining({role: 'hide'}));
            expect(menu.submenu).toContainEqual(expect.objectContaining({role: 'unhide'}));
            expect(menu.submenu).toContainEqual(expect.objectContaining({role: 'hideOthers'}));
        });
    });

    describe('createFileMenu', () => {
        it('should include settings/preferences menu item on non-macOS', () => {
            Object.defineProperty(process, 'platform', {
                value: 'win32',
            });

            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.file.settings') {
                    return 'Settings...';
                }
                return id;
            });
            const menu = createFileMenu();
            const settingsOption = menu.submenu.find((item) => item.label === 'Settings...');
            expect(settingsOption).not.toBe(undefined);
            expect(settingsOption.accelerator).toBe('CmdOrCtrl+,');
        });

        it('should call handleShowSettingsModal when settings is clicked', () => {
            Object.defineProperty(process, 'platform', {
                value: 'win32',
            });

            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.file.settings') {
                    return 'Settings...';
                }
                return id;
            });
            const menu = createFileMenu();
            const settingsOption = menu.submenu.find((item) => item.label === 'Settings...');
            settingsOption.click();
            expect(handleShowSettingsModal).toHaveBeenCalled();
        });

        it('should include new window option when server is available', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.newWindow') {
                    return 'New Window';
                }
                return id;
            });
            const menu = createFileMenu();
            const newWindowOption = menu.submenu.find((item) => item.label === 'New Window');
            expect(newWindowOption).not.toBe(undefined);
            expect(newWindowOption.accelerator).toBe('CmdOrCtrl+N');
        });

        it('should call PopoutManager.createNewWindow when new window is clicked', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.newWindow') {
                    return 'New Window';
                }
                return id;
            });
            const menu = createFileMenu();
            const newWindowOption = menu.submenu.find((item) => item.label === 'New Window');
            newWindowOption.click();
            expect(PopoutManager.createNewWindow).toHaveBeenCalledWith(servers[0].id);
        });

        it('should disable new window when view limit is reached', () => {
            ViewManager.isViewLimitReached.mockReturnValue(true);
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.newWindow') {
                    return 'New Window';
                }
                return id;
            });
            const menu = createFileMenu();
            const newWindowOption = menu.submenu.find((item) => item.label === 'New Window');
            expect(newWindowOption.enabled).toBe(false);
        });

        it('should not include new window option when no server is configured', () => {
            ServerManager.getCurrentServerId.mockReturnValue(undefined);
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.newWindow') {
                    return 'New Window';
                }
                return id;
            });
            const menu = createFileMenu();
            expect(menu.submenu.find((item) => item.label === 'New Window')).toBe(undefined);
        });

        it('should not include tab or server sign-in options', () => {
            Object.defineProperty(process, 'platform', {
                value: 'win32',
            });
            localizeMessage.mockImplementation((id) => id);
            const menu = createFileMenu();
            const labels = menu.submenu.map((item) => item.label);
            expect(labels).not.toContain('main.menus.app.window.newTab');
            expect(labels).not.toContain('main.menus.app.window.closeTab');
            expect(labels).not.toContain('main.menus.app.file.signInToAnotherServer');
        });

        it('should close the main window with a hidden CmdOrCtrl+W item when main window content is focused', () => {
            const mockMainWindow = {close: jest.fn(), webContents: {isDevToolsFocused: jest.fn(() => false)}};
            MainWindow.get.mockReturnValue(mockMainWindow);
            BrowserWindow.getFocusedWindow.mockReturnValue(mockMainWindow);
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.closeWindow') {
                    return 'Close Window';
                }
                return id;
            });
            const menu = createFileMenu();
            const hiddenCloseItem = menu.submenu.find((item) =>
                item.visible === false &&
                item.accelerator === 'CmdOrCtrl+W',
            );
            const closeWindow = menu.submenu.find((item) => item.role === 'close');
            expect(hiddenCloseItem).not.toBe(undefined);
            expect(closeWindow.accelerator).toBe('CmdOrCtrl+Shift+W');

            hiddenCloseItem.click();
            expect(mockMainWindow.close).toHaveBeenCalled();
        });

        it('should give CmdOrCtrl+W to role close when main window DevTools is focused', () => {
            const mockMainWindow = {webContents: {isDevToolsFocused: jest.fn(() => true)}};
            MainWindow.get.mockReturnValue(mockMainWindow);
            BrowserWindow.getFocusedWindow.mockReturnValue(mockMainWindow);
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.closeWindow') {
                    return 'Close Window';
                }
                return id;
            });

            const menu = createFileMenu();
            const closeWindow = menu.submenu.find((item) => item.role === 'close');

            const hiddenCloseItem = menu.submenu.find((item) => item.visible === false);

            expect(hiddenCloseItem).toBeUndefined();
            expect(closeWindow.accelerator).toBe('CmdOrCtrl+W');
        });

        it('should give CmdOrCtrl+W to role close when a non-main window is focused', () => {
            const mockMainWindow = {webContents: {isDevToolsFocused: jest.fn(() => false)}};
            const otherWindow = {webContents: {isDevToolsFocused: jest.fn(() => false)}};
            MainWindow.get.mockReturnValue(mockMainWindow);
            BrowserWindow.getFocusedWindow.mockReturnValue(otherWindow);
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.closeWindow') {
                    return 'Close Window';
                }
                return id;
            });

            const menu = createFileMenu();
            const closeWindow = menu.submenu.find((item) => item.role === 'close');

            const hiddenCloseItem = menu.submenu.find((item) => item.visible === false);

            expect(hiddenCloseItem).toBeUndefined();
            expect(closeWindow.accelerator).toBe('CmdOrCtrl+W');
        });
    });
});
