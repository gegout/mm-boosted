// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import EventEmitter from 'events';

import type {PopoutViewProps} from '@mattermost/desktop-api';

import {
    VIEW_CREATED,
    VIEW_TITLE_UPDATED,
    VIEW_REMOVED,
    VIEW_PROMOTED,
    SERVER_ADDED,
    SERVER_REMOVED,
    SERVER_NAME_CHANGED,
} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import type {MattermostServer} from 'common/servers/MattermostServer';
import ServerManager from 'common/servers/serverManager';
import {MattermostView, ViewType} from 'common/views/MattermostView';

const log = new Logger('ViewManager');

export class ViewManager extends EventEmitter {
    private views: Map<string, MattermostView>;
    private mainViewId?: string;
    private reportingViewId?: string;

    constructor() {
        super();

        this.views = new Map();

        ServerManager.on(SERVER_REMOVED, this.handleServerWasRemoved);
        ServerManager.on(SERVER_ADDED, this.handleServerWasAdded);
        ServerManager.on(SERVER_NAME_CHANGED, this.handleServerNameChanged);
    }

    getView = (id: string) => {
        return this.views.get(id);
    };

    getViewTitle = (viewId: string) => {
        const view = this.getView(viewId);
        if (!view) {
            return '';
        }
        const {channelName, teamName, serverName} = view.title;

        if (view.props?.titleTemplate) {
            return view.props.titleTemplate.
                replace('{channelName}', channelName ?? '').
                replace('{teamName}', teamName ?? '').
                replace('{serverName}', serverName ?? '');
        }

        let title = '';
        if (channelName) {
            if (teamName && [...this.views.values()].some((v) => v.id !== view.id && v.title.channelName === channelName)) {
                title = `${channelName} - ${teamName}`;
            } else {
                title = channelName;
            }
        } else {
            title = teamName ?? serverName;
        }

        if (view.type === ViewType.WINDOW) {
            title = `${serverName} - ${title}`;
        }

        return title;
    };

    getViewsByServerId = (serverId: string) => {
        return Array.from(this.views.values()).filter((view) => view.serverId === serverId);
    };

    /** The view of the main window, once a server is configured. */
    getMainView = () => {
        return this.mainViewId ? this.getView(this.mainViewId) : undefined;
    };

    isMainView = (viewId: string): boolean => {
        return this.mainViewId === viewId;
    };

    /**
     * The view that speaks for the server: the one whose notifications, unread counts and
     * session state the application acts on. Every view runs the same web app for the same
     * account and would report the same things, so exactly one is listened to.
     *
     * It is the first view there is (the main view, at start-up) and stays the same view for
     * as long as that view lives, so that there is never a moment without one: a main view
     * made again later, for a panel of Main, does not take over from a list view that is doing
     * the work. When it goes away the main view succeeds it if there is one, otherwise the list
     * view that has been open longest, unless setReportingView named another.
     */
    getReportingView = () => {
        const current = this.reportingViewId ? this.views.get(this.reportingViewId) : undefined;
        if (current) {
            return current;
        }
        const next = this.getMainView() ?? [...this.views.values()].find((view) => view.boostedKind);
        this.reportingViewId = next?.id;
        return next;
    };

    isReportingView = (viewId: string): boolean => {
        return this.getReportingView()?.id === viewId;
    };

    /** Names the view that speaks for the server from now on (one that is loaded and running). */
    setReportingView = (viewId: string) => {
        if (this.views.has(viewId)) {
            this.reportingViewId = viewId;
        }
    };

    /**
     * Makes the view of a list window the main view, as it is: its page keeps running. Used
     * when the last list window goes away while no main view exists, so that the application
     * is never without a view. Returns false when there is a main view already.
     */
    promoteToMain = (viewId: string): boolean => {
        const view = this.views.get(viewId);
        if (!view || this.getMainView()) {
            return false;
        }
        log.debug('promoteToMain', {viewId});
        const kind = view.boostedKind;
        view.type = ViewType.MAIN;
        view.boostedKind = undefined;
        view.initialPath = undefined;
        view.parentViewId = undefined;
        view.props = undefined;
        this.mainViewId = viewId;
        this.emit(VIEW_PROMOTED, viewId, kind);
        return true;
    };

    isViewLimitReached = () => {
        return Boolean(Config.viewLimit && this.views.size >= Config.viewLimit);
    };

    createView = (server: MattermostServer, type: ViewType, initialPath?: string, parentViewId?: string, props?: PopoutViewProps, boostedKind?: 'dms' | 'channels') => {
        log.debug('createView', {serverId: server.id, parentViewId, type});

        if (type === ViewType.MAIN && this.getMainView()) {
            log.warn('createView: the main window already has its view');
            return undefined;
        }
        if (this.isViewLimitReached()) {
            log.warn(`createView: View limit reached for server ${server.id}`);
            return undefined;
        }

        const newView = new MattermostView(server, type, initialPath, parentViewId, props, boostedKind);
        this.views.set(newView.id, newView);

        if (type === ViewType.MAIN) {
            this.mainViewId = newView.id;
        }

        // Emit view-opened event to notify WebContentsManager
        this.emit(VIEW_CREATED, newView.id);
        return newView;
    };

    updateViewTitle = (viewId: string, channelName?: string, teamName?: string) => {
        log.debug('updateViewTitle', {viewId});

        const view = this.views.get(viewId);
        if (!view) {
            return;
        }
        view.title = {
            serverName: view.title.serverName,
            channelName,
            teamName,
        };
        this.emit(VIEW_TITLE_UPDATED, view.id);
    };

    updateViewTitleTemplate = (viewId: string, titleTemplate: string) => {
        log.debug('updateViewTitleTemplate', {viewId});

        const view = this.views.get(viewId);
        if (!view) {
            return;
        }
        if (!view.props) {
            view.props = {};
        }
        view.props.titleTemplate = titleTemplate;
        this.emit(VIEW_TITLE_UPDATED, view.id);
    };

    removeView = (viewId: string) => {
        log.debug('removeView', {viewId});

        const view = this.views.get(viewId);
        if (!view) {
            return;
        }

        this.views.forEach((v) => {
            if (v.parentViewId === viewId) {
                v.parentViewId = this.mainViewId === viewId ? undefined : this.mainViewId;
            }
        });

        this.views.delete(viewId);
        if (this.mainViewId === viewId) {
            this.mainViewId = undefined;
        }
        if (this.reportingViewId === viewId) {
            this.reportingViewId = undefined;
        }
        this.emit(VIEW_REMOVED, viewId, view.serverId);
    };

    getViewLog = (viewId: string, ...additionalPrefixes: string[]) => {
        const view = this.getView(viewId);
        if (!view) {
            return new Logger(viewId);
        }
        const server = ServerManager.getServer(view.serverId);
        if (!server) {
            return new Logger(...additionalPrefixes, viewId);
        }
        return new Logger(...additionalPrefixes, server.id, viewId);
    };

    private handleServerNameChanged = (serverId: string) => {
        log.debug('handleServerNameChanged', {serverId});

        const server = ServerManager.getServer(serverId);
        if (!server) {
            return;
        }

        this.views.forEach((view) => {
            if (view.serverId === serverId) {
                view.title = {
                    ...view.title,
                    serverName: server.name,
                };
                this.emit(VIEW_TITLE_UPDATED, view.id);
            }
        });
    };

    private handleServerWasRemoved = (server: MattermostServer) => {
        log.debug('handleServerWasRemoved', {serverId: server.id});

        this.views.forEach((view) => {
            if (view.serverId === server.id) {
                this.removeView(view.id);
            }
        });
    };

    private handleServerWasAdded = (serverId: string) => {
        log.debug('handleServerWasAdded', serverId);

        const server = ServerManager.getServer(serverId);
        if (!server) {
            return;
        }

        // The view of the main window
        this.createView(server, ViewType.MAIN);
    };
}

const viewManager = new ViewManager();
export default viewManager;
