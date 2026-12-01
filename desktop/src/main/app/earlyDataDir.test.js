// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {findDataDirArg} from './earlyDataDir';

jest.mock('electron', () => ({
    app: {
        setPath: jest.fn(),
    },
}));

describe('main/app/earlyDataDir', () => {
    it('should return undefined when no data dir is given', () => {
        expect(findDataDirArg(['app', '--disableDevMode'])).toBeUndefined();
    });

    it('should read --data-dir=value', () => {
        expect(findDataDirArg(['app', '--data-dir=/tmp/profile'])).toBe('/tmp/profile');
    });

    it('should read --dataDir value and -d value', () => {
        expect(findDataDirArg(['app', '--dataDir', '/tmp/a'])).toBe('/tmp/a');
        expect(findDataDirArg(['app', '-d', '/tmp/b', '--fullscreen'])).toBe('/tmp/b');
    });

    it('should ignore a flag that has no value', () => {
        expect(findDataDirArg(['app', '--data-dir', '--fullscreen'])).toBeUndefined();
        expect(findDataDirArg(['app', '--data-dir='])).toBeUndefined();
    });

    it('should not read the executable path as an option', () => {
        expect(findDataDirArg(['-d', '/tmp/x'])).toBeUndefined();
    });
});
