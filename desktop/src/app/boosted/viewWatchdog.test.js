// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EventEmitter} from 'events';

import {GIVE_UP_AFTER_MS, watchView} from 'app/boosted/viewWatchdog';

jest.mock('electron', () => ({app: {getAppMetrics: jest.fn(() => [{pid: 42, cpu: {percentCPUUsage: 116.2}, memory: {workingSetSize: 1048576}}])}}));

function makeContents() {
    const contents = new EventEmitter();
    contents.isDestroyed = () => false;
    contents.getOSProcessId = () => 42;
    contents.getURL = () => 'https://chat.example.com/team/messages/@somebody';
    contents.forcefullyCrashRenderer = jest.fn();
    return contents;
}

describe('app/boosted/viewWatchdog', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('loads again, where it was, a view that stays unresponsive', () => {
        const contents = makeContents();
        const reload = jest.fn();
        watchView(contents, reload);
        contents.emit('unresponsive');
        contents.emit('unresponsive'); // told twice, counted once
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS - 1000);
        expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1000);
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(500);
        expect(reload).toHaveBeenCalledWith('https://chat.example.com/team/messages/@somebody');
    });

    it('leaves alone a view that answers again in time, and one that sleeps', () => {
        const contents = makeContents();
        const reload = jest.fn();
        let asleep = false;
        watchView(contents, reload, () => asleep);
        contents.emit('unresponsive');
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS - 1000);
        contents.emit('responsive');
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS);
        asleep = true;
        contents.emit('unresponsive');
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS * 2);
        expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    });
});
