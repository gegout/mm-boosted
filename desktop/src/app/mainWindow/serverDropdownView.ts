// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainEvent} from 'electron';
import {WebContentsView, ipcMain} from 'electron';
import Joi from 'joi';

import ModalManager from 'app/mainWindow/modals/modalManager';
import AppState from 'common/appState';
import {
    CLOSE_SERVERS_DROPDOWN,
    EMIT_CONFIGURATION,
    OPEN_SERVERS_DROPDOWN,
    PREPARE_SERVERS_DROPDOWN,
    UPDATE_SERVERS_DROPDOWN,
    REQUEST_SERVERS_DROPDOWN_INFO,
    RECEIVE_DROPDOWN_MENU_SIZE,
    MAIN_WINDOW_CREATED,
    MAIN_WINDOW_RESIZED,
    MODAL_OPEN,
    SERVER_REMOVED,
    SERVER_ADDED,
    SERVER_NAME_CHANGED,
    SERVER_SWITCHED,
    SWITCH_SERVER,
    SERVER_ORDER_UPDATED,
    UPDATE_APPSTATE_FOR_SERVER_ID,
} from 'common/communication';
import Config from 'common/config';
import {Logger} from 'common/log';
import ServerManager from 'common/servers/serverManager';
import {TAB_BAR_HEIGHT, THREE_DOT_MENU_WIDTH, THREE_DOT_MENU_WIDTH_MAC, MENU_SHADOW_WIDTH, DROPDOWN_IDLE_DESTROY_MS, DROPDOWN_PREPARED_DESTROY_MS} from 'common/utils/constants';
import {ipcValidate} from 'common/Validator';
import performanceMonitor from 'main/performanceMonitor';
import ThemeManager from 'main/themeManager';
import {getLocalPreload} from 'main/utils';

import type {UniqueServer} from 'types/config';

import MainWindow from './mainWindow';

const log = new Logger('ServerDropdownView');

export class ServerDropdownView {
    private view?: WebContentsView;
    private servers: UniqueServer[];
    private isOpen: boolean;
    private bounds: Electron.Rectangle;
    private buttonX?: number;
    private destroyTimeout?: NodeJS.Timeout;

    private windowBounds?: Electron.Rectangle;

    constructor() {
        this.servers = [];
        this.isOpen = false;
        this.bounds = this.getBounds(0, 0);

        MainWindow.on(MAIN_WINDOW_CREATED, this.init);
        MainWindow.on(MAIN_WINDOW_RESIZED, this.updateWindowBounds);

        ipcMain.on(OPEN_SERVERS_DROPDOWN, ipcValidate(this.handleOpen, [Joi.number().integer().min(0)]));
        ipcMain.on(PREPARE_SERVERS_DROPDOWN, this.handlePrepare);
        ipcMain.on(CLOSE_SERVERS_DROPDOWN, this.handleClose);
        ipcMain.on(RECEIVE_DROPDOWN_MENU_SIZE, this.handleReceivedMenuSize);
        ipcMain.on(SWITCH_SERVER, this.handleSwitchServer);

        ipcMain.on(EMIT_CONFIGURATION, this.updateDropdown);
        ipcMain.on(REQUEST_SERVERS_DROPDOWN_INFO, this.updateDropdown);
        AppState.on(UPDATE_APPSTATE_FOR_SERVER_ID, this.updateDropdown);
        ModalManager.on(MODAL_OPEN, this.handleModalOpen);

        ServerManager.on(SERVER_ADDED, this.updateServers);
        ServerManager.on(SERVER_REMOVED, this.updateServers);
        ServerManager.on(SERVER_NAME_CHANGED, this.updateServers);
        ServerManager.on(SERVER_SWITCHED, this.updateServers);
        ServerManager.on(SERVER_ORDER_UPDATED, this.updateServers);
    }

    private handleSwitchServer = (event: IpcMainEvent, serverId: string) => {
        ServerManager.updateCurrentServer(serverId);
    };

    private updateWindowBounds = (newBounds: Electron.Rectangle) => {
        this.windowBounds = newBounds;
        this.updateDropdown();
    };

    private init = () => {
        log.info('init');

        // The renderer process for this dropdown is only created when the
        // dropdown is first opened (see ensureView), and freed again when it
        // has been closed for a while. That keeps it off the startup path.
        this.setOrderedServers();
        this.windowBounds = MainWindow.getBounds();
    };

    private ensureView = () => {
        if (this.view && !this.view.webContents.isDestroyed?.()) {
            return this.view;
        }
        log.debug('ensureView: creating dropdown renderer');
        this.view = new WebContentsView({webPreferences: {preload: getLocalPreload('internalAPI.js')}});
        this.view.setBackgroundColor('#00000000');
        performanceMonitor.registerView('ServerDropdownView', this.view.webContents);
        ThemeManager.registerMainWindowView(this.view.webContents);
        this.view.webContents.loadURL('mattermost-desktop://renderer/dropdown.html');
        this.view.setBounds(this.getBounds(0, 0));
        MainWindow.get()?.contentView.addChildView(this.view);
        return this.view;
    };

    private scheduleDestroy = (delay = DROPDOWN_IDLE_DESTROY_MS) => {
        this.cancelDestroy();
        this.destroyTimeout = setTimeout(this.destroyView, delay);
        this.destroyTimeout.unref?.();
    };

    /**
     * The pointer or keyboard focus reached the dropdown button. Create the
     * renderer now so the page is loaded by the time the button is pressed.
     * If the button is never pressed, the renderer is freed shortly after.
     */
    private handlePrepare = () => {
        if (this.isOpen || (this.view && !this.view.webContents.isDestroyed?.())) {
            return;
        }
        log.debug('handlePrepare');
        this.ensureView();
        this.scheduleDestroy(DROPDOWN_PREPARED_DESTROY_MS);
    };

    private cancelDestroy = () => {
        if (this.destroyTimeout) {
            clearTimeout(this.destroyTimeout);
            this.destroyTimeout = undefined;
        }
    };

    private destroyView = () => {
        this.destroyTimeout = undefined;
        if (!this.view || this.isOpen) {
            return;
        }
        log.debug('destroyView: freeing idle dropdown renderer');
        const view = this.view;
        this.view = undefined;
        MainWindow.get()?.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed?.()) {
            performanceMonitor.unregisterView(view.webContents.id);
            view.webContents.close?.();
        }
    };

    private updateDropdown = () => {
        log.silly('updateDropdown');

        if (!this.view || this.view.webContents.isDestroyed()) {
            return;
        }

        this.view.webContents.send(
            UPDATE_SERVERS_DROPDOWN,
            this.servers,
            this.windowBounds,
            ServerManager.hasServers() ? ServerManager.getCurrentServerId() : undefined,
            Config.enableServerManagement,
            AppState.getExpired(),
            AppState.getMentionsPerServer(),
            AppState.getUnreadsPerServer(),
            ModalManager.isModalDisplayed(),
            AppState.getPendingModals(),
        );
    };

    private updateServers = () => {
        this.setOrderedServers();
        this.updateDropdown();
    };

    /**
     * Menu open/close/size handlers
     */

    private handleOpen = (event?: IpcMainEvent, buttonX?: number) => {
        log.debug('handleOpen', {buttonX});

        if (buttonX !== undefined) {
            this.buttonX = buttonX;
            this.bounds = this.getBounds(this.bounds.width, this.bounds.height);
        }
        if (!this.bounds) {
            return;
        }
        this.cancelDestroy();
        const view = this.ensureView();
        this.isOpen = true;
        this.updateDropdown();
        view.setBounds(this.bounds);
        MainWindow.get()?.contentView.addChildView(view);
        view.webContents.focus();
        MainWindow.sendToRenderer(OPEN_SERVERS_DROPDOWN);
    };

    private handleClose = () => {
        log.silly('handleClose');

        this.view?.setBounds(this.getBounds(0, 0));
        MainWindow.sendToRenderer(CLOSE_SERVERS_DROPDOWN);
        this.isOpen = false;
        this.scheduleDestroy();
    };

    private handleModalOpen = (isServerModal: boolean) => {
        if (isServerModal && this.isOpen && this.view) {
            MainWindow.get()?.contentView.addChildView(this.view);
        }
    };

    private handleReceivedMenuSize = (event: IpcMainEvent, width: number, height: number) => {
        log.silly('handleReceivedMenuSize', {width, height});

        this.bounds = this.getBounds(width, height);
        if (this.isOpen) {
            this.view?.setBounds(this.bounds);
        }
    };

    /**
     * Helpers
     */

    private getBounds = (width: number, height: number) => {
        let x = process.platform === 'darwin' ? THREE_DOT_MENU_WIDTH_MAC : THREE_DOT_MENU_WIDTH;
        if (this.buttonX !== undefined) {
            x = this.buttonX;
        }
        return {
            x: x - MENU_SHADOW_WIDTH,
            y: TAB_BAR_HEIGHT - MENU_SHADOW_WIDTH,
            width,
            height,
        };
    };

    private setOrderedServers = () => {
        this.servers = ServerManager.getOrderedServers().map((server) => server.toUniqueServer());
    };
}

const serverDropdownView = new ServerDropdownView();
export default serverDropdownView;
