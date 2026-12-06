// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {MenuItemConstructorOptions} from 'electron';
import {app, BrowserWindow} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import PopoutManager from 'app/windows/popoutManager';
import ServerManager from 'common/servers/serverManager';
import ViewManager from 'common/views/viewManager';
import {handleShowSettingsModal} from 'main/app/intercom';
import {localizeMessage} from 'main/i18nManager';

export function createAppMenu(): MenuItemConstructorOptions {
    const appName = app.name;
    return {
        id: 'app',
        label: '&' + appName,
        submenu: [
            {
                label: localizeMessage('main.menus.app.file.about', 'About {appName}', {appName}),
                role: 'about',
            },
            {type: 'separator'},
            ...getSettingsMenu(),
            {type: 'separator'},
            {
                role: 'hide',
                label: localizeMessage('main.menus.app.file.hide', 'Hide {appName}', {appName}),
            }, {
                role: 'hideOthers',
                label: localizeMessage('main.menus.app.file.hideOthers', 'Hide Others'),
            }, {
                role: 'unhide',
                label: localizeMessage('main.menus.app.file.unhide', 'Show All'),
            }, {type: 'separator'}, {
                role: 'quit',
                label: localizeMessage('main.menus.app.file.quit', 'Quit {appName}', {appName}),
            },
        ],
    };
}

export function createFileMenu() {
    const fileMenu: MenuItemConstructorOptions[] = getBaseFileMenu();

    if (process.platform !== 'darwin') {
        fileMenu.push(
            {type: 'separator'},
            ...getSettingsMenu(),
            {type: 'separator'}, {
                role: 'quit',
                label: localizeMessage('main.menus.app.file.exit', 'Exit'),
                accelerator: 'CmdOrCtrl+Q',
            });
    }

    return {
        id: 'file',
        label: localizeMessage('main.menus.app.file', '&File'),
        submenu: fileMenu,
    };
}

// Electron's getFocusedWindow() returns the owner BrowserWindow when that
// window's DevTools is focused, so also exclude the DevTools-focused case.
function isMainWindowContentFocused() {
    const mainWindow = MainWindow.get();
    const focusedWindow = BrowserWindow.getFocusedWindow();
    return focusedWindow === mainWindow && !focusedWindow?.webContents?.isDevToolsFocused();
}

function getBaseFileMenu(): MenuItemConstructorOptions[] {
    const baseFileMenu: MenuItemConstructorOptions[] = [];
    const currentServerId = ServerManager.getCurrentServerId();
    if (currentServerId) {
        baseFileMenu.push({
            label: localizeMessage('main.menus.app.window.newWindow', 'New Window'),
            accelerator: 'CmdOrCtrl+N',
            enabled: !ViewManager.isViewLimitReached(),
            click() {
                PopoutManager.createNewWindow(currentServerId);
            },
        }, {type: 'separator'});
    }

    const mainWindowContentFocused = isMainWindowContentFocused();
    baseFileMenu.push({
        role: 'close',
        label: localizeMessage('main.menus.app.window.closeWindow', 'Close Window'),
        accelerator: mainWindowContentFocused ? 'CmdOrCtrl+Shift+W' : 'CmdOrCtrl+W',
    });

    if (mainWindowContentFocused) {
        baseFileMenu.push({
            label: localizeMessage('main.menus.app.window.closeWindow', 'Close Window'),
            visible: false,
            accelerator: 'CmdOrCtrl+W',
            click() {
                MainWindow.get()?.close();
            },
        });
    }

    return baseFileMenu;
}

function getSettingsMenu(): MenuItemConstructorOptions[] {
    const settingsLabel = process.platform === 'darwin' ? localizeMessage('main.menus.app.file.preferences', 'Preferences...') : localizeMessage('main.menus.app.file.settings', 'Settings...');
    const platformAppMenu: MenuItemConstructorOptions[] = [{
        label: settingsLabel,
        accelerator: 'CmdOrCtrl+,',
        click() {
            handleShowSettingsModal();
        },
    }];

    return platformAppMenu;
}
