// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import classNames from 'classnames';
import React, {useEffect} from 'react';

import '../../css/components/DownloadsDropdown/DownloadsDropdownButton.scss';

type Props = {
    closeDownloadsDropdown: () => void;
    isDownloadsDropdownOpen: boolean;
    openDownloadsDropdown: () => void;
    showDownloadsBadge: boolean;
}

const DownloadsDropDownButtonBadge = ({show}: { show: boolean }) => (
    show ? <span className='DownloadsDropdownButton__badge'/> : null
);

const DownloadsDropdownButton: React.FC<Props> = ({isDownloadsDropdownOpen, showDownloadsBadge, closeDownloadsDropdown, openDownloadsDropdown}: Props) => {
    const buttonRef: React.RefObject<HTMLButtonElement> = React.createRef();

    useEffect(() => {
        if (!isDownloadsDropdownOpen) {
            buttonRef.current?.blur();
        }
    }, [isDownloadsDropdownOpen, buttonRef]);

    const handleToggleButton = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (isDownloadsDropdownOpen) {
            closeDownloadsDropdown();
        } else {
            openDownloadsDropdown();
        }
    };

    // The dropdown's renderer is created on demand. Start creating it when the
    // pointer or keyboard focus reaches the button, so it is ready by the click.
    const prepareDropdown = () => {
        if (!isDownloadsDropdownOpen) {
            window.desktop.prepareDownloadsDropdown();
        }
    };

    return (
        <button
            ref={buttonRef}
            className={classNames('DownloadsDropdownButton', {
                isDownloadsDropdownOpen,
            })}
            onClick={handleToggleButton}
            onMouseEnter={prepareDropdown}
            onFocus={prepareDropdown}
            onDoubleClick={(event) => {
                event.stopPropagation();
            }}
        >
            <i className='icon-arrow-down-bold-circle-outline'/>
            <DownloadsDropDownButtonBadge show={showDownloadsBadge}/>
        </button>
    );
};

export default DownloadsDropdownButton;
