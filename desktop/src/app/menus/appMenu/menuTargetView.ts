// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import MainView from 'app/mainWindow/mainView';
import WebContentsManager from 'app/views/webContentsManager';

export function getFocusedOrMainView() {
    return WebContentsManager.getFocusedView() ?? MainView.getWebContentsView();
}
