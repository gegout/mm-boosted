// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {
    VIEW_CREATED,
    VIEW_TITLE_UPDATED,
    VIEW_REMOVED,
    VIEW_PROMOTED,
    SERVER_ADDED,
    SERVER_REMOVED,
    SERVER_NAME_CHANGED,
} from 'common/communication';
import ServerManager from 'common/servers/serverManager';
import {ViewType} from 'common/views/MattermostView';

import {ViewManager} from './viewManager';

jest.mock('common/servers/serverManager', () => {
    const EventEmitter = jest.requireActual('events');
    const mockServerManager = new EventEmitter();

    return {
        on: jest.fn((event, handler) => mockServerManager.on(event, handler)),
        emit: jest.fn((event, ...args) => mockServerManager.emit(event, ...args)),
        getServer: jest.fn(),
        mockServerManager,
    };
});

jest.mock('common/config', () => ({
    viewLimit: 15,
}));
jest.mock('common/appState', () => ({
    switch: jest.fn(),
}));

describe('ViewManager', () => {
    const mockServer = {
        id: 'test-server-id',
        name: 'Test Server',
        url: new URL('https://test.com'),
        initialLoadURL: new URL('https://test.com'),
    };

    beforeAll(() => {
        ServerManager.getServer.mockReturnValue(mockServer);
    });

    afterEach(() => {
        // Every ViewManager listens to the same ServerManager: a test must not reach the views of another
        ServerManager.mockServerManager.removeAllListeners();
    });

    describe('getMainView', () => {
        const viewManager = new ViewManager();

        it('should return undefined before a server is configured', () => {
            expect(viewManager.getMainView()).toBeUndefined();
        });

        it('should return the view of the main window', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.createView(mockServer, ViewType.WINDOW);

            expect(viewManager.getMainView()).toBe(view);
        });
    });

    describe('isMainView', () => {
        let viewManager;
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should return false for non-existent view', () => {
            const result = viewManager.isMainView('non-existent-id');
            expect(result).toBe(false);
        });

        it('should return false for a view of another window', () => {
            viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(mockServer, ViewType.WINDOW);
            const result = viewManager.isMainView(view2.id);
            expect(result).toBe(false);
        });

        it('should return true for the main view', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            const result = viewManager.isMainView(view.id);
            expect(result).toBe(true);
        });
    });

    describe('getReportingView', () => {
        let viewManager;
        const createList = (kind) => viewManager.createView(mockServer, ViewType.WINDOW, undefined, undefined, undefined, kind);
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should return undefined when there is no view', () => {
            expect(viewManager.getReportingView()).toBeUndefined();
            expect(viewManager.isReportingView('non-existent-id')).toBe(false);
        });

        it('should be the main view at start-up', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            const list = createList('dms');

            expect(viewManager.getReportingView()).toBe(main);
            expect(viewManager.isReportingView(main.id)).toBe(true);
            expect(viewManager.isReportingView(list.id)).toBe(false);
        });

        it('should be a list view when there is no main view, never an ordinary window view', () => {
            const popout = viewManager.createView(mockServer, ViewType.WINDOW);
            expect(viewManager.getReportingView()).toBeUndefined();

            const list = createList('dms');
            expect(viewManager.getReportingView()).toBe(list);
            expect(viewManager.isReportingView(popout.id)).toBe(false);
        });

        it('should stay the same view for as long as that view lives', () => {
            const list = createList('dms');
            expect(viewManager.getReportingView()).toBe(list);

            // A main view made later does not take over from the list view that does the work
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            createList('channels');

            expect(viewManager.getReportingView()).toBe(list);
            expect(viewManager.isReportingView(main.id)).toBe(false);
        });

        it('should be succeeded by the main view when it goes away', () => {
            const dms = createList('dms');
            expect(viewManager.getReportingView()).toBe(dms);
            const channels = createList('channels');
            const main = viewManager.createView(mockServer, ViewType.MAIN);

            viewManager.removeView(dms.id);

            expect(viewManager.getReportingView()).toBe(main);
            expect(viewManager.isReportingView(channels.id)).toBe(false);
        });

        it('should be succeeded by the list view open longest when there is no main view', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            expect(viewManager.getReportingView()).toBe(main);
            viewManager.createView(mockServer, ViewType.WINDOW);
            const dms = createList('dms');
            createList('channels');

            viewManager.removeView(main.id);

            expect(viewManager.getReportingView()).toBe(dms);
        });

        it('should not change when another view is removed', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            const dms = createList('dms');
            const channels = createList('channels');
            viewManager.setReportingView(channels.id);

            viewManager.removeView(dms.id);
            viewManager.removeView(main.id);

            expect(viewManager.getReportingView()).toBe(channels);
        });

        it('should leave no reporting view when the last view is removed', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            expect(viewManager.getReportingView()).toBe(main);

            viewManager.removeView(main.id);

            expect(viewManager.getReportingView()).toBeUndefined();
        });
    });

    describe('setReportingView', () => {
        let viewManager;
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should name the view that reports from now on', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            const list = viewManager.createView(mockServer, ViewType.WINDOW, undefined, undefined, undefined, 'dms');
            expect(viewManager.getReportingView()).toBe(main);

            viewManager.setReportingView(list.id);

            expect(viewManager.getReportingView()).toBe(list);
            expect(viewManager.isReportingView(main.id)).toBe(false);
        });

        it('should ignore a view that does not exist', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);

            viewManager.setReportingView('non-existent-id');

            expect(viewManager.getReportingView()).toBe(main);
        });
    });

    describe('promoteToMain', () => {
        let viewManager;
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should turn a list view into the main view and emit event', () => {
            const parent = viewManager.createView(mockServer, ViewType.WINDOW);
            const list = viewManager.createView(mockServer, ViewType.WINDOW, '/team/messages', parent.id, {titleTemplate: 'x'}, 'dms');
            const emitSpy = jest.spyOn(viewManager, 'emit');

            expect(viewManager.promoteToMain(list.id)).toBe(true);

            expect(viewManager.getMainView()).toBe(list);
            expect(viewManager.isMainView(list.id)).toBe(true);
            expect(list.type).toBe(ViewType.MAIN);
            expect(list.boostedKind).toBeUndefined();
            expect(list.initialPath).toBeUndefined();
            expect(list.parentViewId).toBeUndefined();
            expect(list.props).toBeUndefined();
            expect(viewManager.getView(list.id)).toBe(list);
            expect(emitSpy).toHaveBeenCalledWith(VIEW_PROMOTED, list.id, 'dms');
            expect(emitSpy).not.toHaveBeenCalledWith(VIEW_REMOVED, expect.anything(), expect.anything());
        });

        it('should keep the promoted view as the reporting view', () => {
            const list = viewManager.createView(mockServer, ViewType.WINDOW, undefined, undefined, undefined, 'channels');
            expect(viewManager.getReportingView()).toBe(list);

            viewManager.promoteToMain(list.id);

            expect(viewManager.getReportingView()).toBe(list);
        });

        it('should refuse when a main view exists', () => {
            const main = viewManager.createView(mockServer, ViewType.MAIN);
            const list = viewManager.createView(mockServer, ViewType.WINDOW, undefined, undefined, undefined, 'dms');
            const emitSpy = jest.spyOn(viewManager, 'emit');

            expect(viewManager.promoteToMain(list.id)).toBe(false);

            expect(viewManager.getMainView()).toBe(main);
            expect(list.type).toBe(ViewType.WINDOW);
            expect(list.boostedKind).toBe('dms');
            expect(emitSpy).not.toHaveBeenCalled();
        });

        it('should refuse a view that does not exist', () => {
            const emitSpy = jest.spyOn(viewManager, 'emit');

            expect(viewManager.promoteToMain('non-existent-id')).toBe(false);

            expect(viewManager.getMainView()).toBeUndefined();
            expect(emitSpy).not.toHaveBeenCalled();
        });

        it('should refuse a second main view once a view was promoted', () => {
            const list = viewManager.createView(mockServer, ViewType.WINDOW, undefined, undefined, undefined, 'dms');
            viewManager.promoteToMain(list.id);

            expect(viewManager.createView(mockServer, ViewType.MAIN)).toBeUndefined();
        });
    });

    describe('createView', () => {
        const viewManager = new ViewManager();
        it('should create a new view', () => {
            const emitSpy = jest.spyOn(viewManager, 'emit');
            const view = viewManager.createView(mockServer, ViewType.MAIN);

            expect(view).toBeDefined();
            expect(view.serverId).toBe(mockServer.id);
            expect(view.type).toBe(ViewType.MAIN);
            expect(view.title).toStrictEqual({serverName: mockServer.name});
            expect(viewManager.views.get(view.id)).toBe(view);
            expect(emitSpy).toHaveBeenCalledWith(VIEW_CREATED, view.id);
        });

        it('should refuse a second main view', () => {
            const viewManager = new ViewManager();
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            const emitSpy = jest.spyOn(viewManager, 'emit');

            const second = viewManager.createView(mockServer, ViewType.MAIN);

            expect(second).toBeUndefined();
            expect(viewManager.getMainView()).toBe(view);
            expect(viewManager.views.size).toBe(1);
            expect(emitSpy).not.toHaveBeenCalled();
        });

        it('should create views of other windows next to the main view', () => {
            const viewManager = new ViewManager();
            const mainView = viewManager.createView(mockServer, ViewType.MAIN);

            const window1 = viewManager.createView(mockServer, ViewType.WINDOW);
            const window2 = viewManager.createView(mockServer, ViewType.WINDOW);

            expect(window1).toBeDefined();
            expect(window2).toBeDefined();
            expect(viewManager.getViewsByServerId(mockServer.id)).toEqual([mainView, window1, window2]);
            expect(viewManager.getMainView()).toBe(mainView);
        });

        it('should respect viewLimit when creating new views', () => {
            // Set up a ViewManager with a viewLimit of 2
            const viewManager = new ViewManager();
            const mockServer = {
                id: 'test-server-id',
                name: 'Test Server',
                url: 'http://test.com',
            };

            // Set the viewLimit for this test
            const Config = require('common/config');
            const originalViewLimit = Config.viewLimit;
            Config.viewLimit = 2;

            try {
                // Create up to the limit
                const view1 = viewManager.createView(mockServer, ViewType.MAIN);
                const view2 = viewManager.createView(mockServer, ViewType.WINDOW);

                expect(view1).toBeDefined();
                expect(view2).toBeDefined();

                // Try to create a third view, which should fail due to the limit
                const view3 = viewManager.createView(mockServer, ViewType.WINDOW);

                expect(view3).toBeUndefined();
            } finally {
                Config.viewLimit = originalViewLimit;
            }
        });
    });

    describe('updateViewTitle', () => {
        const viewManager = new ViewManager();
        it('should update view title and emit event', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            const emitSpy = jest.spyOn(viewManager, 'emit');

            viewManager.updateViewTitle(view.id, 'New Title');

            expect(view.title).toEqual({serverName: mockServer.name, channelName: 'New Title'});
            expect(emitSpy).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view.id);
        });
    });

    describe('removeView', () => {
        let viewManager;
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should remove view and emit event', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);
            const emitSpy = jest.spyOn(viewManager, 'emit');

            viewManager.removeView(view.id);

            expect(viewManager.views.get(view.id)).toBeUndefined();
            expect(emitSpy).toHaveBeenCalledWith(VIEW_REMOVED, view.id, mockServer.id);
        });

        it('should leave no main view when removing the main view', () => {
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(mockServer, ViewType.WINDOW, undefined, view1.id);

            viewManager.removeView(view1.id);

            expect(viewManager.getMainView()).toBeUndefined();
            expect(viewManager.isMainView(view1.id)).toBe(false);
            expect(viewManager.isMainView(view2.id)).toBe(false);
            expect(view2.parentViewId).toBeUndefined();
        });

        it('should allow a new main view once the main view was removed', () => {
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.removeView(view1.id);

            const view2 = viewManager.createView(mockServer, ViewType.MAIN);

            expect(view2).toBeDefined();
            expect(viewManager.getMainView()).toBe(view2);
        });

        it('should keep the main view when removing another view', () => {
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(mockServer, ViewType.WINDOW);

            viewManager.removeView(view2.id);

            expect(viewManager.getMainView()).toBe(view1);
        });

        it('should hand the children of a removed view to the main view', () => {
            const mainView = viewManager.createView(mockServer, ViewType.MAIN);
            const parent = viewManager.createView(mockServer, ViewType.WINDOW);
            const child = viewManager.createView(mockServer, ViewType.WINDOW, undefined, parent.id);

            viewManager.removeView(parent.id);

            expect(child.parentViewId).toBe(mainView.id);
        });

        it('should not remove non-existent view', () => {
            const emitSpy = jest.spyOn(viewManager, 'emit');

            viewManager.removeView('non-existent-id');

            expect(emitSpy).not.toHaveBeenCalled();
        });
    });

    describe('handleServerWasRemoved', () => {
        it('should remove all views for the server', () => {
            const viewManager = new ViewManager();
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(mockServer, ViewType.WINDOW);
            const removeViewSpy = jest.spyOn(viewManager, 'removeView');

            ServerManager.mockServerManager.emit(SERVER_REMOVED, mockServer);

            expect(removeViewSpy).toHaveBeenCalledWith(view1.id);
            expect(removeViewSpy).toHaveBeenCalledWith(view2.id);
            expect(viewManager.views.size).toBe(0);
            expect(viewManager.getMainView()).toBeUndefined();
        });

        it('should not remove views for other servers', () => {
            const viewManager = new ViewManager();
            const otherServer = {
                id: 'other-server-id',
                name: 'Other Server',
                url: new URL('https://other.com'),
                initialLoadURL: new URL('https://other.com'),
            };
            const view1 = viewManager.createView(mockServer, ViewType.WINDOW);
            const view2 = viewManager.createView(otherServer, ViewType.WINDOW);
            const removeViewSpy = jest.spyOn(viewManager, 'removeView');

            ServerManager.mockServerManager.emit(SERVER_REMOVED, mockServer);

            expect(removeViewSpy).toHaveBeenCalledWith(view1.id);
            expect(removeViewSpy).not.toHaveBeenCalledWith(view2.id);
            expect(viewManager.views.size).toBe(1);
        });
    });

    describe('handleServerWasAdded', () => {
        it('should create the main view for the server', () => {
            const viewManager = new ViewManager();
            const createViewSpy = jest.spyOn(viewManager, 'createView');

            ServerManager.mockServerManager.emit(SERVER_ADDED, mockServer.id);

            expect(createViewSpy).toHaveBeenCalledWith(mockServer, ViewType.MAIN);
            expect(viewManager.getMainView().serverId).toBe(mockServer.id);
        });

        it('should create a new main view when the server is replaced', () => {
            const viewManager = new ViewManager();
            ServerManager.mockServerManager.emit(SERVER_ADDED, mockServer.id);
            const firstMainView = viewManager.getMainView();

            ServerManager.mockServerManager.emit(SERVER_REMOVED, mockServer);
            ServerManager.mockServerManager.emit(SERVER_ADDED, mockServer.id);

            expect(viewManager.getMainView()).toBeDefined();
            expect(viewManager.getMainView()).not.toBe(firstMainView);
            expect(viewManager.views.size).toBe(1);
        });

        it('should do nothing when the server is not known', () => {
            const viewManager = new ViewManager();
            ServerManager.getServer.mockReturnValueOnce(undefined);

            ServerManager.mockServerManager.emit(SERVER_ADDED, 'unknown-id');

            expect(viewManager.getMainView()).toBeUndefined();
        });
    });

    describe('handleServerNameChanged', () => {
        it('should update serverName on all views for that server', () => {
            const viewManager = new ViewManager();
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(mockServer, ViewType.WINDOW);
            viewManager.updateViewTitle(view1.id, 'Channel 1', 'Team 1');

            ServerManager.getServer.mockReturnValue({...mockServer, name: 'Renamed Server'});
            const emitSpy = jest.spyOn(viewManager, 'emit');

            ServerManager.mockServerManager.emit(SERVER_NAME_CHANGED, mockServer.id);

            expect(view1.title.serverName).toBe('Renamed Server');
            expect(view1.title.channelName).toBe('Channel 1');
            expect(view1.title.teamName).toBe('Team 1');
            expect(view2.title.serverName).toBe('Renamed Server');
            expect(emitSpy).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view1.id);
            expect(emitSpy).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view2.id);

            ServerManager.getServer.mockReturnValue(mockServer);
        });

        it('should not update views for other servers', () => {
            const viewManager = new ViewManager();
            const otherServer = {
                id: 'other-server-id',
                name: 'Other Server',
                url: new URL('https://other.com'),
                initialLoadURL: new URL('https://other.com'),
            };
            const view1 = viewManager.createView(mockServer, ViewType.WINDOW);
            const view2 = viewManager.createView(otherServer, ViewType.WINDOW);

            ServerManager.getServer.mockReturnValue({...mockServer, name: 'Renamed Server'});
            const emitSpy = jest.spyOn(viewManager, 'emit');

            ServerManager.mockServerManager.emit(SERVER_NAME_CHANGED, mockServer.id);

            expect(view1.title.serverName).toBe('Renamed Server');
            expect(view2.title.serverName).toBe('Other Server');
            expect(emitSpy).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view1.id);
            expect(emitSpy).not.toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view2.id);

            ServerManager.getServer.mockReturnValue(mockServer);
        });
    });

    describe('updateViewTitleTemplate', () => {
        let viewManager;
        beforeEach(() => {
            viewManager = new ViewManager();
        });

        it('should update title template and emit event', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');
            const emitSpy = jest.spyOn(viewManager, 'emit');

            viewManager.updateViewTitleTemplate(view.id, '{channelName} | {teamName}');

            expect(view.props.titleTemplate).toBe('{channelName} | {teamName}');
            expect(emitSpy).toHaveBeenCalledWith(VIEW_TITLE_UPDATED, view.id);
        });

        it('should create props if they do not exist', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            expect(view.props).toBeUndefined();

            viewManager.updateViewTitleTemplate(view.id, '{channelName}');

            expect(view.props).toBeDefined();
            expect(view.props.titleTemplate).toBe('{channelName}');
        });

        it('should do nothing for non-existent view', () => {
            const emitSpy = jest.spyOn(viewManager, 'emit');

            viewManager.updateViewTitleTemplate('non-existent-id', '{channelName}');

            expect(emitSpy).not.toHaveBeenCalled();
        });

        it('should cause getViewTitle to use the new template', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);
            viewManager.updateViewTitle(view.id, 'General', 'Engineering');

            const titleBefore = viewManager.getViewTitle(view.id);
            expect(titleBefore).toBe('Test Server - General');

            viewManager.updateViewTitleTemplate(view.id, '[{serverName}] {teamName} > {channelName}');

            const titleAfter = viewManager.getViewTitle(view.id);
            expect(titleAfter).toBe('[Test Server] Engineering > General');
        });
    });

    describe('getViewTitle', () => {
        let viewManager;
        let otherServer;

        beforeEach(() => {
            viewManager = new ViewManager();
            otherServer = {
                id: 'other-server-id',
                name: 'Other Server',
                url: new URL('https://other.com'),
                initialLoadURL: new URL('https://other.com'),
            };
        });

        it('should return empty string for non-existent view', () => {
            const result = viewManager.getViewTitle('non-existent-id');
            expect(result).toBe('');
        });

        it('should use titleTemplate when available', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            view.props = {
                titleTemplate: '{channelName} - {teamName} - {serverName}',
            };
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Channel - Test Team - Test Server');
        });

        it('should handle titleTemplate with missing values', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            view.props = {
                titleTemplate: '{channelName} - {teamName} - {serverName}',
            };

            // Only set channelName, leave teamName undefined
            viewManager.updateViewTitle(view.id, 'Test Channel');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Channel -  - Test Server');
        });

        it('should return channelName when only channelName is set', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.updateViewTitle(view.id, 'Test Channel');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Channel');
        });

        it('should return teamName when only teamName is set', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.updateViewTitle(view.id, undefined, 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Team');
        });

        it('should return serverName when neither channelName nor teamName is set', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Server');
        });

        it('should return channelName when channelName and teamName are set but no duplicates exist', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Channel');
        });

        it('should return channelName - teamName when duplicate channelNames exist across views (intended behavior)', () => {
            const view1 = viewManager.createView(mockServer, ViewType.MAIN);
            const view2 = viewManager.createView(otherServer, ViewType.WINDOW);

            viewManager.updateViewTitle(view1.id, 'Test Channel', 'Team A');
            viewManager.updateViewTitle(view2.id, 'Test Channel', 'Team B');

            const result1 = viewManager.getViewTitle(view1.id);
            const result2 = viewManager.getViewTitle(view2.id);
            expect(result1).toBe('Test Channel - Team A');
            expect(result2).toBe('Other Server - Test Channel - Team B');
        });

        it('should not consider duplicate channelNames within the same view', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Channel');
        });

        it('should prefix server name for window type views', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Server - Test Channel');
        });

        it('should prefix server name for window type views with only teamName', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);
            viewManager.updateViewTitle(view.id, undefined, 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Server - Test Team');
        });

        it('should prefix server name for window type views with only serverName', () => {
            const view = viewManager.createView(mockServer, ViewType.WINDOW);

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Test Server - Test Server');
        });

        it('should handle complex titleTemplate with all placeholders', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            view.props = {
                titleTemplate: '[{serverName}] {teamName} > {channelName}',
            };
            viewManager.updateViewTitle(view.id, 'General', 'Engineering');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('[Test Server] Engineering > General');
        });

        it('should handle titleTemplate with no placeholders', () => {
            const view = viewManager.createView(mockServer, ViewType.MAIN);
            view.props = {
                titleTemplate: 'Static Title',
            };
            viewManager.updateViewTitle(view.id, 'Test Channel', 'Test Team');

            const result = viewManager.getViewTitle(view.id);
            expect(result).toBe('Static Title');
        });
    });
});
