// Copyright (c) 2015-2016 Yuya Ochiai
// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';

import BoostedMain from 'renderer/boosted/BoostedMain';

import type {UniqueServer} from 'types/config';
import type {DownloadedItems} from 'types/downloads';

import BasePage, {ErrorState} from './BasePage';
import DeveloperModeIndicator from './DeveloperModeIndicator';
import DownloadsDropdownButton from './DownloadsDropdown/DownloadsDropdownButton';

import {playSound} from '../notificationSounds';

enum Status {
    LOADING = 1,
    DONE = 2,
    RETRY = -1,
    FAILED = 0,
    INCOMPATIBLE = -3,
}

type Props = {
    openMenu: (buttonX: number) => void;
    appName: string;
};

type State = {
    server?: UniqueServer;
    mainViewId?: string;
    viewStatus: Map<string, ViewStatus>;
    isDownloadsDropdownOpen: boolean;
    showDownloadsBadge: boolean;
    hasDownloads: boolean;
    developerMode: boolean;
};

type ViewStatus = {
    status: Status;
    extra?: {
        url: string;
        error?: string;
    };
}

// The page of the main window: the bar it is dragged by, and under it either the error screen
// of the server view or the mm-boosted page. The server view itself (the login page while
// signed out) is laid over this page by the main process.
class MainPage extends React.PureComponent<Props, State> {
    constructor(props: Props) {
        super(props);

        this.state = {
            viewStatus: new Map(),
            isDownloadsDropdownOpen: false,
            showDownloadsBadge: false,
            hasDownloads: false,
            developerMode: false,
        };
    }

    getViewStatus() {
        if (!this.state.mainViewId) {
            return undefined;
        }
        return this.state.viewStatus.get(this.state.mainViewId) ?? {status: Status.LOADING};
    }

    updateViewStatus(viewId: string, newStatusValue: ViewStatus) {
        const status = new Map(this.state.viewStatus);
        status.set(viewId, newStatusValue);
        this.setState({viewStatus: status});
    }

    async requestDownloadsLength() {
        try {
            const hasDownloads = await window.desktop.requestHasDownloads();
            this.setState({
                hasDownloads,
            });
        } catch (error) {
            console.error(error);
        }
    }

    updateServer = async () => {
        const [server, view] = await Promise.all([window.desktop.getCurrentServer(), window.desktop.getMainView()]);
        this.setState({server, mainViewId: view?.id});
    };

    async componentDidMount() {
        // request downloads
        await this.requestDownloadsLength();
        await this.updateServer();

        window.desktop.onServerAdded(this.updateServer);
        window.desktop.onServerRemoved(this.updateServer);
        window.desktop.onServerUrlChanged(this.updateServer);
        window.desktop.onServerNameChanged(this.updateServer);
        window.desktop.onServerLoggedInChanged(this.updateServer);
        window.desktop.onMainViewChanged((mainViewId) => this.setState({mainViewId}));

        // set page on retry
        window.desktop.onLoadRetry((viewId, retry, err, loadUrl) => {
            console.error(`${viewId}: failed to load ${err}, but retrying`);
            const statusValue = {
                status: Status.RETRY,
                extra: {
                    retry,
                    error: err,
                    url: loadUrl,
                },
            };
            this.updateViewStatus(viewId, statusValue);
        });

        window.desktop.onLoadSuccess((viewId) => {
            this.updateViewStatus(viewId, {status: Status.DONE});
        });

        window.desktop.onLoadFailed((viewId, err, loadUrl) => {
            console.error(`${viewId}: failed to load ${err}`);
            const statusValue = {
                status: Status.FAILED,
                extra: {
                    error: err,
                    url: loadUrl,
                },
            };
            this.updateViewStatus(viewId, statusValue);
        });

        window.desktop.onLoadIncompatibleServer((viewId, loadUrl) => {
            console.error(`${viewId}: tried to load incompatible server`);
            const statusValue = {
                status: Status.INCOMPATIBLE,
                extra: {
                    url: loadUrl,
                },
            };
            this.updateViewStatus(viewId, statusValue);
        });

        window.desktop.onPlaySound((soundName) => {
            playSound(soundName);
        });

        window.desktop.onCloseDownloadsDropdown(() => {
            this.setState({isDownloadsDropdownOpen: false});
        });

        window.desktop.onOpenDownloadsDropdown(() => {
            this.setState({isDownloadsDropdownOpen: true});
        });

        window.desktop.onShowDownloadsDropdownButtonBadge(() => {
            this.setState({showDownloadsBadge: true});
        });

        window.desktop.onHideDownloadsDropdownButtonBadge(() => {
            this.setState({showDownloadsBadge: false});
        });

        window.desktop.onUpdateDownloadsDropdown((downloads: DownloadedItems) => {
            this.setState({
                hasDownloads: (Object.values(downloads)?.length || 0) > 0,
            });
        });

        window.addEventListener('click', this.handleCloseDropdowns);

        window.desktop.isDeveloperModeEnabled().then((developerMode) => {
            this.setState({developerMode});
        });
    }

    componentWillUnmount() {
        window.removeEventListener('click', this.handleCloseDropdowns);
    }

    handleCloseDropdowns = () => {
        this.closeDownloadsDropdown();
    };

    showHideDownloadsBadge(value = false) {
        this.setState({showDownloadsBadge: value});
    }

    closeDownloadsDropdown() {
        window.desktop.closeDownloadsDropdown();
        window.desktop.closeDownloadsDropdownMenu();
    }

    openDownloadsDropdown() {
        window.desktop.openDownloadsDropdown();
    }

    render() {
        const downloadsDropdownButton = this.state.hasDownloads ? (
            <DownloadsDropdownButton
                isDownloadsDropdownOpen={this.state.isDownloadsDropdownOpen}
                showDownloadsBadge={this.state.showDownloadsBadge}
                closeDownloadsDropdown={this.closeDownloadsDropdown}
                openDownloadsDropdown={this.openDownloadsDropdown}
            />
        ) : null;

        const viewStatus = this.state.server && this.getViewStatus();
        let errorState: ErrorState | undefined;
        if (viewStatus?.status === Status.FAILED) {
            errorState = ErrorState.FAILED;
        } else if (viewStatus?.status === Status.INCOMPATIBLE) {
            errorState = ErrorState.INCOMPATIBLE;
        }

        return (
            <BasePage
                appName={this.props.appName}
                openMenu={this.props.openMenu}
                title={window.process.platform !== 'linux' && !this.state.server ? this.props.appName : undefined}
                errorState={errorState}
                errorMessage={viewStatus?.extra?.error}
                errorUrl={viewStatus?.extra?.url}
                body={<BoostedMain/>}
            >
                <DeveloperModeIndicator
                    developerMode={this.state.developerMode}
                />
                {downloadsDropdownButton}
            </BasePage>
        );
    }
}

export default MainPage;
