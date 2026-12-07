// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcMainEvent, WebContentsView} from 'electron';
import {ipcMain} from 'electron';

import MainWindow from 'app/mainWindow/mainWindow';
import ModalManager from 'app/mainWindow/modals/modalManager';
import {createInternalView} from 'app/views/internalView';
import {
    CLOSE_DOWNLOADS_DROPDOWN,
    EMIT_CONFIGURATION,
    MODAL_OPEN,
    OPEN_DOWNLOADS_DROPDOWN,
    PREPARE_DOWNLOADS_DROPDOWN,
    RECEIVE_DOWNLOADS_DROPDOWN_SIZE,
    REQUEST_CLEAR_DOWNLOADS_DROPDOWN,
    REQUEST_DOWNLOADS_DROPDOWN_INFO,
    UPDATE_DOWNLOADS_DROPDOWN,
    UPDATE_DOWNLOADS_DROPDOWN_MENU_ITEM,
    DOWNLOADS_DROPDOWN_OPEN_FILE,
    MAIN_WINDOW_CREATED,
    MAIN_WINDOW_RESIZED,
} from 'common/communication';
import {Logger} from 'common/log';
import {TAB_BAR_HEIGHT, DOWNLOADS_DROPDOWN_WIDTH, DOWNLOADS_DROPDOWN_HEIGHT, DOWNLOADS_DROPDOWN_FULL_WIDTH, DROPDOWN_IDLE_DESTROY_MS, DROPDOWN_PREPARED_DESTROY_MS} from 'common/utils/constants';
import downloadsManager from 'main/downloadsManager';
import performanceMonitor from 'main/performanceMonitor';
import ThemeManager from 'main/themeManager';

import type {DownloadedItem} from 'types/downloads';

const log = new Logger('DownloadsDropdownView');

export class DownloadsDropdownView {
    private bounds?: Electron.Rectangle;
    private windowBounds?: Electron.Rectangle;
    private item?: DownloadedItem;
    private view?: WebContentsView;
    private destroyTimeout?: NodeJS.Timeout;

    constructor() {
        MainWindow.on(MAIN_WINDOW_CREATED, this.init);
        MainWindow.on(MAIN_WINDOW_RESIZED, this.updateWindowBounds);
        ipcMain.on(OPEN_DOWNLOADS_DROPDOWN, this.handleOpen);
        ipcMain.on(PREPARE_DOWNLOADS_DROPDOWN, this.handlePrepare);
        ipcMain.on(CLOSE_DOWNLOADS_DROPDOWN, this.handleClose);
        ipcMain.on(EMIT_CONFIGURATION, this.updateDownloadsDropdown);
        ipcMain.on(REQUEST_DOWNLOADS_DROPDOWN_INFO, this.updateDownloadsDropdown);
        ipcMain.on(REQUEST_CLEAR_DOWNLOADS_DROPDOWN, this.clearDownloads);
        ipcMain.on(RECEIVE_DOWNLOADS_DROPDOWN_SIZE, this.handleReceivedDownloadsDropdownSize);
        ipcMain.on(DOWNLOADS_DROPDOWN_OPEN_FILE, this.openFile);
        ipcMain.on(UPDATE_DOWNLOADS_DROPDOWN, this.updateDownloadsDropdown);
        ipcMain.on(UPDATE_DOWNLOADS_DROPDOWN_MENU_ITEM, this.updateDownloadsDropdownMenuItem);
        ModalManager.on(MODAL_OPEN, this.handleModalOpen);
    }

    init = () => {
        this.windowBounds = MainWindow.getBounds();
        if (!this.windowBounds) {
            throw new Error('Cannot initialize, no main window');
        }
        this.bounds = this.getBounds(this.windowBounds.width, DOWNLOADS_DROPDOWN_FULL_WIDTH, DOWNLOADS_DROPDOWN_HEIGHT);

        // The renderer is created lazily on first open (ensureView) and freed
        // again once the dropdown has been closed for a while.
    };

    // The view lives in the process of the main window's own page (see internalView.ts). Making
    // it takes a moment, so whoever asks gets it later; two requests share one view.
    private ensureView = (): Promise<WebContentsView> => {
        if (this.view && !this.view.webContents.isDestroyed?.()) {
            return Promise.resolve(this.view);
        }
        if (!this.making) {
            log.debug('ensureView: creating the downloads dropdown view');
            this.making = createInternalView(MainWindow.get()?.webContents, 'downloadsDropdown.html', {transparent: true}).then((view) => {
                delete this.making;
                this.view = view;
                view.setBackgroundColor('#00000000');
                performanceMonitor.registerView('DownloadsDropdownView', view.webContents);
                ThemeManager.registerMainWindowView(view.webContents);
                view.setBounds(this.getBounds(this.windowBounds?.width ?? 0, 0, 0));
                MainWindow.get()?.contentView.addChildView(view);
                return view;
            });
        }
        return this.making;
    };

    private making?: Promise<WebContentsView>;

    private scheduleDestroy = (delay = DROPDOWN_IDLE_DESTROY_MS) => {
        this.cancelDestroy();
        this.destroyTimeout = setTimeout(this.destroyView, delay);
        this.destroyTimeout.unref?.();
    };

    /**
     * The pointer or keyboard focus reached the downloads button. Create the
     * renderer now so the page is loaded by the time the button is pressed.
     * If the button is never pressed, the renderer is freed shortly after.
     */
    private handlePrepare = () => {
        if (downloadsManager.getIsOpen() || (this.view && !this.view.webContents.isDestroyed?.()) || !this.windowBounds) {
            return;
        }
        log.debug('handlePrepare');
        this.ensureView().then(() => {
            if (!downloadsManager.getIsOpen()) {
                this.scheduleDestroy(DROPDOWN_PREPARED_DESTROY_MS);
            }
        });
    };

    private cancelDestroy = () => {
        if (this.destroyTimeout) {
            clearTimeout(this.destroyTimeout);
            this.destroyTimeout = undefined;
        }
    };

    private destroyView = () => {
        this.destroyTimeout = undefined;
        if (!this.view || downloadsManager.getIsOpen()) {
            return;
        }
        log.debug('destroyView: freeing idle downloads dropdown renderer');
        const view = this.view;
        this.view = undefined;
        MainWindow.get()?.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed?.()) {
            performanceMonitor.unregisterView(view.webContents.id);
            view.webContents.close?.();
        }
    };

    /**
     * This is called every time the "window" is resized so that we can position
     * the downloads dropdown at the correct position
     */
    private updateWindowBounds = (newBounds: Electron.Rectangle) => {
        log.silly('updateWindowBounds');

        this.windowBounds = newBounds;
        this.updateDownloadsDropdown();
        this.repositionDownloadsDropdown();
    };

    private updateDownloadsDropdownMenuItem = (event: IpcMainEvent, item?: DownloadedItem) => {
        log.silly('updateDownloadsDropdownMenuItem');
        this.item = item;
        this.updateDownloadsDropdown();
    };

    private updateDownloadsDropdown = () => {
        log.silly('updateDownloadsDropdown');

        this.view?.webContents.send(
            UPDATE_DOWNLOADS_DROPDOWN,
            downloadsManager.getDownloads(),
            MainWindow.getBounds(),
            this.item,
        );
    };

    private handleOpen = () => {
        log.debug('handleOpen', {bounds: this.bounds});

        if (!this.bounds) {
            return;
        }

        this.cancelDestroy();
        downloadsManager.onOpen();
        MainWindow.sendToRenderer(OPEN_DOWNLOADS_DROPDOWN);
        this.ensureView().then((view) => {
            // Closed again while the view was being made
            if (!downloadsManager.getIsOpen() || this.view !== view || view.webContents.isDestroyed() || !this.bounds) {
                return;
            }
            view.setBounds(this.bounds);
            MainWindow.get()?.contentView.addChildView(view);
            view.webContents.focus();
            this.updateDownloadsDropdown();
        });
    };

    private handleClose = () => {
        log.silly('handleClose');

        this.view?.setBounds(this.getBounds(this.windowBounds?.width ?? 0, 0, 0));
        downloadsManager.onClose();
        MainWindow.sendToRenderer(CLOSE_DOWNLOADS_DROPDOWN);
        this.scheduleDestroy();
    };

    private handleModalOpen = (isServerModal: boolean) => {
        if (isServerModal && downloadsManager.getIsOpen() && this.view) {
            MainWindow.get()?.contentView.addChildView(this.view);
        }
    };

    private clearDownloads = () => {
        downloadsManager.clearDownloadsDropDown();
        this.handleClose();
    };

    private openFile = (e: IpcMainEvent, item: DownloadedItem) => {
        log.debug('openFile');

        downloadsManager.openFile(item);
    };

    private getBounds = (windowWidth: number, width: number, height: number) => {
        // Must always use integers
        return {
            x: this.getX(windowWidth),
            y: this.getY(),
            width: Math.round(width),
            height: Math.round(height),
        };
    };

    private getX = (windowWidth: number) => {
        const result = windowWidth - DOWNLOADS_DROPDOWN_FULL_WIDTH;
        if (result <= DOWNLOADS_DROPDOWN_WIDTH) {
            return 0;
        }
        return Math.round(result);
    };

    private getY = () => {
        return Math.round(TAB_BAR_HEIGHT);
    };

    private repositionDownloadsDropdown = () => {
        if (!(this.bounds && this.windowBounds)) {
            return;
        }
        this.bounds = {
            ...this.bounds,
            x: this.getX(this.windowBounds.width),
            y: this.getY(),
        };
        if (downloadsManager.getIsOpen()) {
            this.view?.setBounds(this.bounds);
        }
    };

    private handleReceivedDownloadsDropdownSize = (event: IpcMainEvent, width: number, height: number) => {
        log.silly('handleReceivedDownloadsDropdownSize', {width, height});

        if (!this.windowBounds) {
            return;
        }

        this.bounds = this.getBounds(this.windowBounds.width, width, height);
        if (downloadsManager.getIsOpen()) {
            this.view?.setBounds(this.bounds);
        }
    };
}

const downloadsDropdownView = new DownloadsDropdownView();
export default downloadsDropdownView;
