// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {ipcRenderer, Rectangle} from 'electron/renderer';

import type {Theme} from '@mattermost/desktop-api';

import type {BoostedSettings, BoostedState, BoostedWindowKind, ListEntry, MMUser, OpenLinkRequest, ProfileInfo, ProfilePatch, Result, SettingsView, StatusChange, UserStatus} from 'common/boosted/types';

import type {CombinedConfig, LocalConfiguration, UniqueServer, Server, UniqueView} from './config';
import type {DownloadedItem, DownloadedItems, DownloadsMenuOpenEventPayload} from './downloads';
import type {UniqueServerWithPermissions, Permissions} from './permissions';
import type {URLValidationResult} from './server';
import type {SaveQueueItem} from './settings';

import type {Language} from '../../i18n/i18n';

declare global {
    interface Window {
        ipcRenderer: {
            send: typeof ipcRenderer.send;
            on: (channel: string, listener: (...args: any[]) => void) => void;
            invoke: typeof ipcRenderer.invoke;
        };
        process: {
            platform: NodeJS.Platform;
            env: {
                user?: string;
                username?: string;
            };
        };
        desktop: {
            quit: (reason: string, stack: string) => void;
            openAppMenu: (buttonX: number) => void;
            closeServersDropdown: () => void;
            openServersDropdown: (buttonX: number) => void;
            prepareServersDropdown: () => void;
            switchTab: (viewId: string) => void;
            closeTab: (viewId: string) => void;
            exitFullScreen: () => void;
            doubleClickOnWindow: () => void;
            openServerExternally: () => void;
            openServerUpgradeLink: () => void;
            openChangelogLink: () => void;
            openWindowsStore: () => void;
            downloadUpdateManually: () => void;
            openUpdateGuide: () => void;
            openLinuxGitHubRelease: () => void;
            getIsMacAppStore: () => Promise<boolean>;
            openMacAppStore: () => void;
            skipVersion: () => void;
            closeDownloadsDropdown: () => void;
            closeDownloadsDropdownMenu: () => void;
            openDownloadsDropdown: () => void;
            prepareDownloadsDropdown: () => void;
            goBack: () => void;
            checkForUpdates: () => void;
            updateConfiguration: (saveQueueItems: SaveQueueItem[]) => void;
            getNonce: () => Promise<string | undefined>;
            isDeveloperModeEnabled: () => Promise<boolean>;
            getSecret: (serverUrl: string, keySuffix?: string) => Promise<string | null>;
            clearCacheAndReload: () => void;

            updateServerOrder: (serverOrder: string[]) => Promise<void>;
            updateTabOrder: (serverId: string, viewOrder: string[]) => Promise<void>;
            getCurrentServer: () => Promise<UniqueServer>;
            getActiveTabForServer: (serverId: string) => Promise<UniqueView | null>;
            getOrderedServers: () => Promise<UniqueServer[]>;
            getOrderedTabsForServer: (serverId: string) => Promise<UniqueView[]>;

            createNewTab: (serverId: string) => Promise<string>;
            createNewWindow: (serverId: string) => Promise<string>;
            openPopoutMenu: (viewId: string) => void;
            onUpdateTabTitle: (listener: (viewId: string, title: {channelName?: string; teamName?: string; serverName: string}) => void) => void;
            onUpdatePopoutTitle: (listener: (viewId: string, title: string) => void) => void;
            onServerAdded: (listener: (serverId: string, setAsCurrentServer: boolean) => void) => void;
            onServerRemoved: (listener: (serverId: string) => void) => void;
            onServerUrlChanged: (listener: (serverId: string) => void) => void;
            onServerNameChanged: (listener: (serverId: string) => void) => void;
            onServerSwitched: (listener: (serverId: string) => void) => void;
            onTabAdded: (listener: (serverId: string, tabId: string) => void) => void;
            onTabRemoved: (listener: (serverId: string, tabId: string) => void) => void;
            onTabOrderUpdated: (listener: (serverId: string, viewIds: string[]) => void) => void;
            validateServerURL: (url: string, currentId?: string) => Promise<URLValidationResult>;
            getUniqueServersWithPermissions: () => Promise<UniqueServerWithPermissions[]>;
            addServer: (server: Server) => void;
            editServer: (server: UniqueServer, permissions?: Permissions) => void;
            removeServer: (serverId: string) => void;
            onServerLoggedInChanged: (listener: (serverId: string, loggedIn: boolean) => void) => void;
            onViewLimitUpdated: (listener: () => void) => void;
            getIsViewLimitReached: () => Promise<boolean>;

            getConfiguration: () => Promise<CombinedConfig[keyof CombinedConfig] | CombinedConfig>;
            getVersion: () => Promise<{name: string; version: string}>;
            getDarkMode: () => Promise<boolean>;
            requestHasDownloads: () => Promise<boolean>;
            getFullScreenStatus: () => Promise<boolean>;
            getAvailableSpellCheckerLanguages: () => Promise<string[]>;
            getAvailableLanguages: () => Promise<string[]>;
            getLocalConfiguration: () => Promise<LocalConfiguration>;
            getDownloadLocation: (downloadLocation?: string) => Promise<string>;
            getLanguageInformation: () => Promise<Language>;
            getSessionAttributes: () => Promise<Record<string, string>>;
            getTheme: () => Promise<Theme>;

            onReloadConfiguration: (listener: () => void) => () => void;
            onDarkModeChange: (listener: (darkMode: boolean) => void) => void;
            onThemeChange: (listener: (theme: Theme) => void) => void;
            onResetTheme: (listener: () => void) => void;
            onLoadRetry: (listener: (viewId: string, retry: Date, err: string, loadUrl: string) => void) => void;
            onLoadSuccess: (listener: (viewId: string) => void) => void;
            onLoadFailed: (listener: (viewId: string, err: string, loadUrl: string) => void) => void;
            onLoadIncompatibleServer: (listener: (viewId: string, loadUrl: string) => void) => void;
            onSetActiveView: (listener: (serverId: string, viewId: string) => void) => void;
            onMaximizeChange: (listener: (maximize: boolean) => void) => void;
            onEnterFullScreen: (listener: () => void) => void;
            onLeaveFullScreen: (listener: () => void) => void;
            onPlaySound: (listener: (soundName: string) => void) => void;
            onModalOpen: (listener: (isServerModal: boolean) => void) => void;
            onModalClose: (listener: () => void) => void;
            onUpdateMentions: (listener: (view: string, mentions: number, unreads: boolean, isExpired: boolean) => void) => void;
            onCloseServersDropdown: (listener: () => void) => void;
            onOpenServersDropdown: (listener: () => void) => void;
            onCloseDownloadsDropdown: (listener: () => void) => void;
            onOpenDownloadsDropdown: (listener: () => void) => void;
            onShowDownloadsDropdownButtonBadge: (listener: () => void) => void;
            onHideDownloadsDropdownButtonBadge: (listener: () => void) => void;
            onUpdateDownloadsDropdown: (listener: (downloads: DownloadedItems, windowBounds: Rectangle, item: DownloadedItem) => void) => void;
            onAppMenuWillClose: (listener: () => void) => void;
            onFocusThreeDotMenu: (listener: () => void) => void;
            onUpdateMentionsForServer: (listener: (serverId: string, expired: boolean, mentions: number, unreads: boolean, hasPendingModal: boolean) => void) => void;
            onSetURLForURLView: (listener: (link?: string) => void) => void;
            updateURLViewWidth: (width?: number) => void;
            openNotificationPreferences: () => void;
            openWindowsCameraPreferences: () => void;
            openWindowsMicrophonePreferences: () => void;
            getMediaAccessStatus: (mediaType: 'microphone' | 'camera' | 'screen') => Promise<'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'>;

            boosted: {
                getState: () => Promise<Result<BoostedState>>;
                onState: (listener: (state: BoostedState) => void) => () => void;
                openWindow: (kind: BoostedWindowKind) => Promise<Result<boolean>>;
                openLink: (request: OpenLinkRequest) => Promise<Result<boolean>>;
                getProfile: () => Promise<Result<ProfileInfo>>;
                saveProfile: (patch: ProfilePatch) => Promise<Result<MMUser>>;
                saveSettings: (settings: BoostedSettings) => Promise<Result<SettingsView>>;
                setEndpointKey: (endpointId: string, key: string) => Promise<Result<SettingsView>>;
                testEndpoint: (endpointId: string) => Promise<Result<void>>;
                refresh: () => Promise<Result<void>>;
                getStatus: () => Promise<Result<UserStatus>>;
                setStatus: (change: StatusChange) => Promise<Result<UserStatus>>;
                logout: () => Promise<Result<boolean>>;
                search: (kind: 'dms' | 'channels', query: string) => Promise<Result<ListEntry[]>>;
                toggleFavorite: (kind: 'dms' | 'channels', channelId: string) => Promise<Result<boolean>>;
                showPanel: (kind: 'profile' | 'settings' | null, rect?: {x: number; y: number; width: number; height: number}) => Promise<Result<boolean>>;
                onPanelClosed: (listener: () => void) => () => void;
            };

            modals: {
                cancelModal: <T>(data?: T) => void;
                finishModal: <T>(data?: T) => void;
                getModalInfo: <T>() => Promise<T>;
                isModalUncloseable: () => Promise<boolean>;
                confirmProtocol: (protocol: string, url: string) => void;
                pingDomain: (url: string) => Promise<string>;
            };

            loadingScreen: {
                loadingScreenAnimationFinished: () => void;
                onToggleLoadingScreenVisibility: (listener: (toggle: boolean) => void) => void;
            };

            downloadsDropdown: {
                requestInfo: () => void;
                sendSize: (width: number, height: number) => void;
                openFile: (item: DownloadedItem) => void;
                requestClearDownloadsDropdown: () => void;
                toggleDownloadsDropdownMenu: (payload: DownloadsMenuOpenEventPayload) => void;
                focus: () => void;
            };

            downloadsDropdownMenu: {
                requestInfo: () => void;
                showInFolder: (item: DownloadedItem) => void;
                cancelDownload: (item: DownloadedItem) => void;
                clearFile: (item: DownloadedItem) => void;
                openFile: (item: DownloadedItem) => void;

                onUpdateDownloadsDropdownMenu: (listener: (item: DownloadedItem) => void) => void;
            };

            serverDropdown: {
                requestInfo: () => void;
                sendSize: (width: number, height: number) => void;
                switchServer: (serverId: string) => void;
                showNewServerModal: () => void;
                showEditServerModal: (serverId: string) => void;
                showRemoveServerModal: (serverId: string) => void;

                onUpdateServerDropdown: (listener: (
                    servers: UniqueServer[],
                    windowBounds: Rectangle,
                    activeServer?: string,
                    enableServerManagement?: boolean,
                    expired?: Map<string, boolean>,
                    mentions?: Map<string, number>,
                    unreads?: Map<string, boolean>,
                    isModalOpen?: boolean,
                    pendingModals?: Map<string, boolean>,
                ) => void) => void;
            };

        };
    }

    interface Navigator {
        windowControlsOverlay?: {
            getTitlebarAreaRect: () => DOMRect;
            addEventListener: (type: 'geometrychange', listener: () => void) => void;
            removeEventListener: (type: 'geometrychange', listener: () => void) => void;
        };
    }
}
