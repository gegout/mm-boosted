// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* istanbul ignore file */

import path from 'path';

import {app} from 'electron';

/**
 * Applies --data-dir (or -d) before anything else is loaded.
 *
 * Several stores resolve their file under the user-data folder when their
 * module is first evaluated. If the folder were only switched later, during
 * initialize(), those stores would already be bound to the default location
 * and a run with --data-dir would still write there. This module must stay
 * the first import of the main entry point.
 */
export function findDataDirArg(argv: string[]): string | undefined {
    for (let i = 1; i < argv.length; i++) {
        const arg = argv[i];
        const match = (/^(?:--data-dir|--dataDir|-d)(?:=(.*))?$/).exec(arg);
        if (!match) {
            continue;
        }
        if (match[1] !== undefined) {
            return match[1] || undefined;
        }
        const next = argv[i + 1];
        return next && !next.startsWith('-') ? next : undefined;
    }
    return undefined;
}

const dataDir = findDataDirArg(process.argv);
if (dataDir) {
    app.setPath('userData', path.resolve(dataDir));
}
