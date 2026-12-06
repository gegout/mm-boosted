// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {MenuItemConstructorOptions} from 'electron';

import {localizeMessage} from 'main/i18nManager';

export default function createWindowMenu(): MenuItemConstructorOptions {
    const windowSubMenu: MenuItemConstructorOptions[] = [];
    windowSubMenu.push({
        role: 'minimize',
        label: localizeMessage('main.menus.app.window.minimize', 'Minimize'),

        // empty string removes shortcut on Windows; null will default by OS
        accelerator: process.platform === 'win32' ? '' : undefined,
    });
    if (process.platform === 'darwin') {
        windowSubMenu.push({
            role: 'zoom',
            label: localizeMessage('main.menus.app.window.zoom', 'Zoom'),
        }, {type: 'separator'});
    }
    if (process.platform === 'darwin') {
        windowSubMenu.push({
            role: 'front',
            label: localizeMessage('main.menus.app.window.bringAllToFront', 'Bring All to Front'),
        });
    }
    return {
        id: 'window',
        label: localizeMessage('main.menus.app.window', '&Window'),
        role: process.platform === 'darwin' ? 'windowMenu' : undefined,
        submenu: windowSubMenu,
    };
}
