// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {localizeMessage} from 'main/i18nManager';

import createWindowMenu from './window';

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn(),
}));

describe('app/menus/appMenu/window', () => {
    describe('createWindowMenu', () => {
        it('should contain zoom and front options in Window on macOS', () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', {
                value: 'darwin',
            });

            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window') {
                    return '&Window';
                }
                return id;
            });
            const menu = createWindowMenu();
            expect(menu.role).toBe('windowMenu');
            expect(menu.submenu).toContainEqual(expect.objectContaining({role: 'zoom'}));
            expect(menu.submenu).toContainEqual(expect.objectContaining({role: 'front'}));

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });

        it('should show minimize option', () => {
            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.minimize') {
                    return 'Minimize';
                }
                return id;
            });
            const menu = createWindowMenu();
            const minimizeItem = menu.submenu.find((item) => item.role === 'minimize');
            expect(minimizeItem).not.toBe(undefined);
        });

        it('should show bring all to front option on macOS', () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', {
                value: 'darwin',
            });

            localizeMessage.mockImplementation((id) => {
                if (id === 'main.menus.app.window.bringAllToFront') {
                    return 'Bring All to Front';
                }
                return id;
            });
            const menu = createWindowMenu();
            const bringAllToFrontItem = menu.submenu.find((item) => item.role === 'front');
            expect(bringAllToFrontItem).not.toBe(undefined);

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });

        it('should not set the window menu role on non-macOS', () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', {
                value: 'linux',
            });

            localizeMessage.mockImplementation((id) => id);
            const menu = createWindowMenu();
            expect(menu.id).toBe('window');
            expect(menu.role).toBe(undefined);
            expect(menu.submenu).not.toContainEqual(expect.objectContaining({role: 'zoom'}));
            expect(menu.submenu).not.toContainEqual(expect.objectContaining({role: 'front'}));

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });

        it('should remove the minimize accelerator on Windows only', () => {
            const originalPlatform = process.platform;
            localizeMessage.mockImplementation((id) => id);

            Object.defineProperty(process, 'platform', {
                value: 'win32',
            });
            const winMenu = createWindowMenu();
            expect(winMenu.submenu.find((item) => item.role === 'minimize').accelerator).toBe('');

            Object.defineProperty(process, 'platform', {
                value: 'linux',
            });
            const linuxMenu = createWindowMenu();
            expect(linuxMenu.submenu.find((item) => item.role === 'minimize').accelerator).toBe(undefined);

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });

        it('should only list window controls, with no server, tab or view entries', () => {
            const originalPlatform = process.platform;
            localizeMessage.mockImplementation((id) => id);

            Object.defineProperty(process, 'platform', {
                value: 'linux',
            });
            const menu = createWindowMenu();
            expect(menu.submenu).toHaveLength(1);
            expect(menu.submenu[0].role).toBe('minimize');

            Object.defineProperty(process, 'platform', {
                value: 'darwin',
            });
            const macMenu = createWindowMenu();
            expect(macMenu.submenu.map((item) => item.role ?? item.type)).toEqual(['minimize', 'zoom', 'separator', 'front']);

            Object.defineProperty(process, 'platform', {
                value: originalPlatform,
            });
        });
    });
});
