// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EventEmitter} from 'events';

import {GIVE_UP_AFTER_MS, watchView} from 'app/boosted/viewWatchdog';

jest.mock('common/log', () => {
    const shared = {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn()};
    return {Logger: jest.fn(() => shared)};
});
jest.mock('app/boosted/viewProfiler', () => ({profileView: jest.fn()}));
jest.mock('electron', () => ({app: {getAppMetrics: jest.fn(() => [{pid: 42, cpu: {percentCPUUsage: 116.2}, memory: {workingSetSize: 1048576}}])}}));

function makeContents() {
    const contents = new EventEmitter();
    contents.isDestroyed = () => false;
    contents.getOSProcessId = () => 42;
    contents.getURL = () => 'https://chat.example.com/team/messages/@somebody';
    contents.forcefullyCrashRenderer = jest.fn();
    contents.isLoading = () => false;
    contents.isCrashed = () => false;
    contents.executeJavaScript = jest.fn().mockResolvedValue(1);
    contents.debugger = new EventEmitter();
    contents.debugger.isAttached = () => true;
    contents.debugger.sendCommand = jest.fn().mockResolvedValue({});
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

    it('leaves alone a view that answers again in time, and one that sleeps', async () => {
        const contents = makeContents();
        const reload = jest.fn();
        let asleep = false;
        watchView(contents, reload, () => asleep);
        contents.emit('unresponsive');
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS - 1000);
        contents.emit('responsive');
        await jest.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS);
        asleep = true;
        contents.emit('unresponsive');
        await jest.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS * 2);
        expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    });

    it('asks the page for a sign of life, and takes one that does not come for a page that stopped', async () => {
        const contents = makeContents();
        const reload = jest.fn();
        let answer;
        contents.executeJavaScript = jest.fn(() => new Promise((resolve) => {
            answer = resolve;
        }));
        watchView(contents, reload);
        await jest.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS * 0.6);
        expect(contents.executeJavaScript).toHaveBeenCalledTimes(1); // not asked again while one is owed
        expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Runtime.evaluate', expect.anything());
        expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Debugger.pause');

        // It answers after all: nothing is done to it.
        contents.executeJavaScript = jest.fn().mockResolvedValue(1);
        answer(1);
        await jest.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS * 2);
        expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
        contents.emit('destroyed');
    });

    it('loads again a page that never answers, and asks nothing of one that sleeps', () => {
        const contents = makeContents();
        const reload = jest.fn();
        let asleep = true;
        contents.executeJavaScript = jest.fn(() => new Promise(() => {}));
        watchView(contents, reload, () => asleep);
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS * 2);
        expect(contents.executeJavaScript).not.toHaveBeenCalled();
        asleep = false;
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS * 1.5);
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
        contents.emit('destroyed');
    });

    it('gives a view that has just loaded the time to start', () => {
        const contents = makeContents();
        contents.executeJavaScript = jest.fn(() => new Promise(() => {}));
        watchView(contents, jest.fn());
        contents.emit('did-finish-load');
        jest.advanceTimersByTime(3.5 * 60 * 1000);
        expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
        jest.advanceTimersByTime((60 * 1000) + GIVE_UP_AFTER_MS);
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
        contents.emit('destroyed');
    });

    it('does not load the same view again and again', () => {
        const contents = makeContents();
        const reload = jest.fn();
        contents.executeJavaScript = jest.fn(() => new Promise(() => {}));
        watchView(contents, reload);
        jest.advanceTimersByTime(GIVE_UP_AFTER_MS * 6);
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(2);
        contents.emit('destroyed');
    });

    it('writes down where a stopped page is', async () => {
        const contents = makeContents();
        watchView(contents, jest.fn());
        await jest.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS / 5); // it has answered once: the debugger is ready
        contents.debugger.emit('message', {}, 'Debugger.scriptParsed', {scriptId: '7', url: 'https://chat.example.com/static/plugin.js'});
        contents.executeJavaScript = jest.fn(() => new Promise(() => {}));
        contents.emit('unresponsive');
        await jest.advanceTimersByTimeAsync(4000); // asked through the debugger first, then looked at
        contents.debugger.emit('message', {}, 'Debugger.paused', {callFrames: [
            {functionName: 'spin', url: 'https://chat.example.com/static/main.abc.js?x=1', location: {lineNumber: 1, columnNumber: 41}},
            {functionName: '', url: '', location: {scriptId: '7', lineNumber: 0, columnNumber: 0}},
        ]});
        for (let i = 0; i < 6; i++) {
            await Promise.resolve(); // eslint-disable-line no-await-in-loop
        }
        expect(new (require('common/log').Logger)().warn).toHaveBeenCalledWith('the view that stopped responding is in', expect.objectContaining({look: 1, stack: ['spin main.abc.js:2:42', '(anonymous) plugin.js:1:1']}));
        expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Debugger.resume');
        contents.emit('destroyed');
    });
});
