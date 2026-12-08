// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* istanbul ignore file */

// Must stay first: see earlyDataDir.ts.
import './earlyDataDir';

import {app} from 'electron';

import {initialize} from './initialize';

// The desktop shows a window under the launcher entry whose name the window announces, with
// that entry's icon. A packaged build takes the name from package.json; a build run straight
// from the sources would announce itself as "electron" and get the desktop's default icon.
// Said here, before any window exists, every run is mm-boosted in the dock and task switcher.
if (process.platform === 'linux') {
    app.setDesktopName('mm-boosted.desktop');
}

// TODO: Singletons, we need DI :D
import('app/serverHub'); // the first run's server form (validation, adding the server) is answered here
import('app/mainWindow/downloadsDropdownMenuView');
import('app/mainWindow/downloadsDropdownView');

// attempt to initialize the application
try {
    initialize();
} catch (error: any) {
    throw new Error(`App initialization failed: ${error.toString()}`);
}
