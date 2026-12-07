// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {clipboard, Menu} from 'electron';

import WebContentsManager from 'app/views/webContentsManager';
import PopoutManager from 'app/windows/popoutManager';
import {ViewType} from 'common/views/MattermostView';
import ViewManager from 'common/views/viewManager';
import {localizeMessage} from 'main/i18nManager';

import PopoutMenu, {createSetNativeTitleBar} from './popoutMenu';

jest.mock('electron', () => ({
    clipboard: {
        writeText: jest.fn(() => Promise.resolve()),
    },
    Menu: {
        buildFromTemplate: jest.fn(),
    },
}));

jest.mock('app/views/webContentsManager', () => ({
    getView: jest.fn(),
}));

jest.mock('common/views/MattermostView', () => ({
    ViewType: {
        MAIN: 'MAIN',
        WINDOW: 'WINDOW',
    },
}));

jest.mock('common/views/viewManager', () => ({
    getView: jest.fn(),
    removeView: jest.fn(),
}));

jest.mock('main/i18nManager', () => ({
    localizeMessage: jest.fn(),
}));

jest.mock('app/windows/popoutManager', () => ({
    getWindow: jest.fn(),
    closeView: jest.fn(),
}));

describe('main/app/popoutMenu', () => {
    const mockViewId = 'test-view-id';
    const mockServerId = 'test-server-id';
    const mockUrl = 'https://example.com/test';

    const mockView = {
        id: mockViewId,
        serverId: mockServerId,
        type: ViewType.MAIN,
    };

    const mockWebContentsView = {
        getWebContentsView: () => ({
            webContents: {
                getURL: () => mockUrl,
            },
        }),
    };

    const mockMenu = {
        popup: jest.fn(),
        once: jest.fn(),
    };

    beforeEach(() => {
        jest.clearAllMocks();

        // Default mock implementations
        ViewManager.getView.mockReturnValue(mockView);
        WebContentsManager.getView.mockReturnValue(mockWebContentsView);
        Menu.buildFromTemplate.mockReturnValue(mockMenu);

        localizeMessage.mockImplementation((id) => {
            const messages = {
                'main.menus.popoutMenu.copyLink': 'Copy Link',
                'main.menus.popoutMenu.closeWindow': 'Close window',
                'main.menus.popoutMenu.developerTools': 'Developer Tools',
                'main.menus.popoutMenu.developerToolsApplicationWrapper': 'Developer Tools for Application Wrapper',
                'main.menus.popoutMenu.developerToolsCurrentView': 'Developer Tools for Current View',
                'main.menus.popoutMenu.title': 'Popout Menu',
            };
            return messages[id] || id;
        });
    });

    describe('createTemplate', () => {
        it('should return empty array when view is not found', () => {
            ViewManager.getView.mockReturnValue(null);

            PopoutMenu(mockViewId);

            expect(Menu.buildFromTemplate).toHaveBeenCalledWith([]);
        });

        it('should create copy link menu item', () => {
            PopoutMenu(mockViewId);

            expect(Menu.buildFromTemplate).toHaveBeenCalledWith(
                expect.arrayContaining([
                    expect.objectContaining({
                        label: 'Copy Link',
                        click: expect.any(Function),
                    }),
                ]),
            );
        });

        it('should copy URL to clipboard when copy link is clicked', () => {
            let capturedTemplate;
            Menu.buildFromTemplate.mockImplementation((template) => {
                capturedTemplate = template;
                return mockMenu;
            });

            PopoutMenu(mockViewId);

            const copyLinkItem = capturedTemplate.find((item) => item.label === 'Copy Link');
            copyLinkItem.click();

            expect(clipboard.writeText).toHaveBeenCalledWith(mockUrl);
        });

        it('should not copy URL when webContentsView is not found', () => {
            WebContentsManager.getView.mockReturnValue(null);
            let capturedTemplate;
            Menu.buildFromTemplate.mockImplementation((template) => {
                capturedTemplate = template;
                return mockMenu;
            });

            PopoutMenu(mockViewId);

            const copyLinkItem = capturedTemplate.find((item) => item.label === 'Copy Link');
            copyLinkItem.click();

            expect(clipboard.writeText).not.toHaveBeenCalled();
        });

        describe('when view is a window', () => {
            let capturedTemplate;

            beforeEach(() => {
                const windowView = {...mockView, type: ViewType.WINDOW};
                ViewManager.getView.mockReturnValue(windowView);
                Menu.buildFromTemplate.mockImplementation((template) => {
                    capturedTemplate = template;
                    return mockMenu;
                });
            });

            it('should list copy link, close window and developer tools, in that order', () => {
                PopoutMenu(mockViewId);

                expect(capturedTemplate).toEqual([
                    expect.objectContaining({label: 'Copy Link', click: expect.any(Function)}),
                    {type: 'separator'},
                    expect.objectContaining({label: 'Close window', click: expect.any(Function)}),
                    {type: 'separator'},
                    expect.objectContaining({label: 'Developer Tools', submenu: expect.any(Array)}),
                ]);
            });

            it('should not offer to move the view between windows', () => {
                PopoutMenu(mockViewId);

                const labels = capturedTemplate.map((item) => item.label);
                expect(labels).not.toContain('main.menus.popoutMenu.moveToMainWindow');
                expect(labels).not.toContain('main.menus.popoutMenu.moveToNewWindow');
                expect(labels).not.toContain('main.menus.popoutMenu.closeTab');
            });

            it('should close the window through the popout manager, which keeps the last list view', () => {
                PopoutMenu(mockViewId);

                const closeItem = capturedTemplate.find((item) => item.label === 'Close window');
                closeItem.click();

                expect(PopoutManager.closeView).toHaveBeenCalledWith(mockViewId);
                expect(ViewManager.removeView).not.toHaveBeenCalled();
            });

            it('should open developer tools for the application wrapper', () => {
                const openDevTools = jest.fn();
                PopoutManager.getWindow.mockReturnValue({browserWindow: {webContents: {openDevTools}}});

                PopoutMenu(mockViewId);

                const devTools = capturedTemplate.find((item) => item.label === 'Developer Tools');
                devTools.submenu.find((item) => item.label === 'Developer Tools for Application Wrapper').click();

                expect(PopoutManager.getWindow).toHaveBeenCalledWith(mockViewId);
                expect(openDevTools).toHaveBeenCalledWith({mode: 'detach'});
            });

            it('should open developer tools for the current view', () => {
                const openDevTools = jest.fn();
                WebContentsManager.getView.mockReturnValue({
                    getWebContentsView: () => ({webContents: {openDevTools}}),
                });

                PopoutMenu(mockViewId);

                const devTools = capturedTemplate.find((item) => item.label === 'Developer Tools');
                devTools.submenu.find((item) => item.label === 'Developer Tools for Current View').click();

                expect(WebContentsManager.getView).toHaveBeenCalledWith(mockViewId);
                expect(openDevTools).toHaveBeenCalledWith({mode: 'detach'});
            });
        });

        describe('when view is the main view', () => {
            it('should only include copy link option', () => {
                let capturedTemplate;
                Menu.buildFromTemplate.mockImplementation((template) => {
                    capturedTemplate = template;
                    return mockMenu;
                });

                PopoutMenu(mockViewId);

                expect(capturedTemplate).toHaveLength(1);
                expect(capturedTemplate[0]).toEqual(expect.objectContaining({
                    label: 'Copy Link',
                    click: expect.any(Function),
                }));
                expect(capturedTemplate).not.toContainEqual(expect.objectContaining({type: 'separator'}));
                expect(capturedTemplate).not.toContainEqual(expect.objectContaining({label: 'Close window'}));
            });
        });
    });

    describe('PopoutMenu', () => {
        it('should pop the menu up and focus the view again when it closes', () => {
            const focus = jest.fn();
            WebContentsManager.getView.mockReturnValue({...mockWebContentsView, focus});

            PopoutMenu(mockViewId);

            expect(mockMenu.popup).toHaveBeenCalled();
            expect(mockMenu.once).toHaveBeenCalledWith('menu-will-close', expect.any(Function));

            mockMenu.once.mock.calls[0][1]();
            expect(focus).toHaveBeenCalled();
        });
    });

    describe('createSetNativeTitleBar', () => {
        it('should set the window menu only when Alt is pressed', () => {
            const window = {setMenu: jest.fn()};
            const handler = createSetNativeTitleBar(window, mockViewId);

            handler({}, {key: 'a'});
            expect(window.setMenu).not.toHaveBeenCalled();

            handler({}, {key: 'Alt'});
            expect(Menu.buildFromTemplate).toHaveBeenCalledWith([
                expect.objectContaining({
                    label: 'Popout Menu',
                    submenu: [expect.objectContaining({label: 'Copy Link'})],
                }),
            ]);
            expect(window.setMenu).toHaveBeenCalledWith(mockMenu);
        });
    });
});
