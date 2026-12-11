// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EventEmitter} from 'events';

import {BACKGROUND_AFTER_MS, FOLLOW_EVERY_MS, FOLLOW_FOR_MS, IdleFreezer, QUIET_MS} from 'app/boosted/idleFreezer';

jest.mock('electron', () => ({app: {on: jest.fn()}}));
jest.mock('app/boosted/viewProfiler', () => ({profileView: jest.fn()}));

let nextId = 1;
function makeContents() {
    const contents = new EventEmitter();
    contents.id = nextId++;
    contents.isDestroyed = () => false;
    contents.isLoading = () => false;
    contents.isCurrentlyAudible = () => false;
    contents.isDevToolsOpened = () => false;
    contents.debugger = new EventEmitter();
    contents.debugger.attach = jest.fn();
    contents.debugger.sendCommand = jest.fn().mockResolvedValue({});
    return contents;
}
const flush = async () => {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve(); // eslint-disable-line no-await-in-loop
    }
};
const states = (contents) => contents.debugger.sendCommand.mock.calls.filter((c) => c[0] === 'Page.setWebLifecycleState').map((c) => c[1].state);

describe('app/boosted/idleFreezer', () => {
    let freezer;
    let contents;
    let view;
    beforeEach(() => {
        jest.useFakeTimers();
        freezer = new IdleFreezer();
        contents = makeContents();
        view = {getVisible: jest.fn(() => true), setVisible: jest.fn()};
        freezer.track(contents, view);
        contents.emit('did-finish-load');
    });
    afterEach(() => {
        contents.emit('destroyed');
        jest.useRealTimers();
    });

    it('freezes a view after a quiet minute and wakes it on input', async () => {
        jest.advanceTimersByTime(QUIET_MS - 20000);
        expect(states(contents)).toEqual([]);
        jest.advanceTimersByTime(40000);
        await flush();
        expect(states(contents)).toEqual(['frozen']);
        expect(freezer.isFrozen(contents)).toBe(true);
        contents.emit('input-event', {}, {type: 'mouseDown'});
        expect(states(contents)).toEqual(['frozen', 'active']);
        expect(freezer.isFrozen(contents)).toBe(false);
    });

    it('puts a woken view back on screen, because freezing leaves the page hidden', async () => {
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        expect(view.setVisible).not.toHaveBeenCalled();
        contents.emit('input-event', {}, {type: 'mouseDown'});
        await flush();
        expect(view.setVisible.mock.calls).toEqual([[false], [true]]);

        // A view that is not on screen (another tab is current) stays that way.
        view.setVisible.mockClear();
        view.getVisible.mockReturnValue(false);
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        freezer.serverEvent('posted');
        await flush();
        expect(view.setVisible).not.toHaveBeenCalled();
    });

    it('collects garbage before a view sleeps, and does not freeze a view woken meanwhile', async () => {
        let collected;
        contents.debugger.sendCommand = jest.fn((method) => (method === 'HeapProfiler.collectGarbage' ? new Promise((resolve) => {
            collected = resolve;
        }) : Promise.resolve({})));
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        expect(contents.debugger.sendCommand).toHaveBeenCalledWith('HeapProfiler.collectGarbage');
        expect(states(contents)).toEqual([]);
        contents.emit('input-event', {}, {type: 'mouseDown'});
        collected();
        await flush();
        expect(states(contents)).toEqual(['active']);
        expect(freezer.isFrozen(contents)).toBe(false);
    });

    it('is not woken by the pointer events its own freezing causes', async () => {
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        contents.emit('input-event', {}, {type: 'mouseLeave'});
        contents.emit('input-event', {}, {type: 'mouseMove'});
        expect(freezer.isFrozen(contents)).toBe(true);
        jest.advanceTimersByTime(5000);
        contents.emit('input-event', {}, {type: 'mouseLeave'});
        expect(freezer.isFrozen(contents)).toBe(true);
        contents.emit('input-event', {}, {type: 'mouseMove'}); // somebody moves the pointer over it
        expect(freezer.isFrozen(contents)).toBe(false);
    });

    it('wakes the listening view on a server event and keeps it awake for a while', async () => {
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        freezer.serverEvent('posted');
        expect(states(contents)).toEqual(['frozen', 'active']);
        jest.advanceTimersByTime(QUIET_MS - 20000);
        expect(freezer.isFrozen(contents)).toBe(false);
    });

    describe('a view that does not listen for the server', () => {
        beforeEach(() => {
            freezer.isListener = () => false;
            contents.executeJavaScript = jest.fn().mockResolvedValue(1);
        });

        it('is kept awake by server events while somebody used it lately, and no longer', async () => {
            for (let t = 0; t < BACKGROUND_AFTER_MS - 30000; t += 20000) {
                jest.advanceTimersByTime(20000);
                freezer.serverEvent('posted');
            }
            await flush();
            expect(freezer.isFrozen(contents)).toBe(false);

            // Nobody touched it for five minutes: the events go on, and it goes to sleep.
            for (let t = 0; t < QUIET_MS + 60000; t += 20000) {
                jest.advanceTimersByTime(20000);
                freezer.serverEvent('posted');
            }
            await flush();
            expect(freezer.isFrozen(contents)).toBe(true);
        });

        it('hangs up before it sleeps, and the listening view does not', async () => {
            jest.advanceTimersByTime(BACKGROUND_AFTER_MS + QUIET_MS + 20000);
            await flush();
            expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
            expect(contents.executeJavaScript.mock.calls[0][0]).toContain('mmBoostedHangUp');
            jest.advanceTimersByTime(1000);
            await flush();
            await flush();
            expect(states(contents)).toEqual(['frozen']);

            const listener = makeContents();
            listener.executeJavaScript = jest.fn().mockResolvedValue(1);
            freezer.isListener = (c) => c === listener;
            freezer.track(listener);
            listener.emit('did-finish-load');
            jest.advanceTimersByTime(QUIET_MS + 20000);
            await flush();
            expect(states(listener)).toEqual(['frozen']);
            expect(listener.executeJavaScript).not.toHaveBeenCalled();
            listener.emit('destroyed');
        });

        it('the listening view rests too once nobody uses the application, but for what is urgent', async () => {
            const listener = makeContents();
            freezer.isListener = (c) => c === listener;
            freezer.track(listener);
            listener.emit('did-finish-load');
            const wakes = () => states(listener).filter((state) => state === 'active').length;

            // In use a moment ago: every event keeps it awake.
            for (let t = 0; t < BACKGROUND_AFTER_MS - 10000; t += 10000) {
                jest.advanceTimersByTime(10000);
                freezer.serverEvent('typing');
            }
            await flush();
            expect(states(listener)).toEqual([]);

            // Not used for a while: the same events no longer do.
            for (let t = 0; t < QUIET_MS + 40000; t += 10000) {
                jest.advanceTimersByTime(10000);
                freezer.serverEvent('typing');
                await flush(); // eslint-disable-line no-await-in-loop
            }
            expect(freezer.isFrozen(listener)).toBe(true);

            // A mention wakes it at once, for a short while.
            jest.advanceTimersByTime(1000);
            const before = wakes();
            freezer.serverEvent('posted', 'somewhere', true);
            expect(freezer.isFrozen(listener)).toBe(false);
            expect(wakes()).toBe(before + 1);
            jest.advanceTimersByTime(FOLLOW_FOR_MS + 20000);
            await flush();
            expect(freezer.isFrozen(listener)).toBe(true);

            // The rest it catches up with every few minutes.
            freezer.serverEvent('typing');
            expect(freezer.isFrozen(listener)).toBe(true);
            jest.advanceTimersByTime(FOLLOW_EVERY_MS);
            await flush();
            expect(wakes()).toBe(before + 2);
            listener.emit('destroyed');
        });

        it('sleeps through server events, except those about the conversation it shows', async () => {
            freezer.shownChannel = () => 'shown';
            jest.advanceTimersByTime(BACKGROUND_AFTER_MS + QUIET_MS + 20000);
            await flush();
            jest.advanceTimersByTime(1000);
            await flush();
            expect(freezer.isFrozen(contents)).toBe(true);
            freezer.serverEvent('posted', 'another');
            freezer.serverEvent('typing');
            expect(freezer.isFrozen(contents)).toBe(true);
            freezer.serverEvent('posted', 'shown');
            expect(freezer.isFrozen(contents)).toBe(false);

            // It catches up and sleeps again shortly after, however much arrives there; what
            // arrived meanwhile wakes it once the minute is over.
            for (let t = 0; t < FOLLOW_FOR_MS + 20000; t += 5000) {
                jest.advanceTimersByTime(5000);
                freezer.serverEvent('posted', 'shown');
                await flush(); // eslint-disable-line no-await-in-loop
            }
            expect(freezer.isFrozen(contents)).toBe(true);
            const wakes = () => states(contents).filter((state) => state === 'active').length;
            expect(wakes()).toBe(1);
            jest.advanceTimersByTime(FOLLOW_EVERY_MS);
            await flush();
            expect(wakes()).toBe(2);
        });

        it('is woken by input and by its window taking focus, not by another window taking focus', async () => {
            const {app} = require('electron');
            const focused = app.on.mock.calls.filter((c) => c[0] === 'browser-window-focus').pop()[1];
            jest.advanceTimersByTime(BACKGROUND_AFTER_MS + QUIET_MS + 20000);
            await flush();
            jest.advanceTimersByTime(1000);
            await flush();
            expect(freezer.isFrozen(contents)).toBe(true);
            focused({}, {contentView: {children: [{webContents: {id: contents.id + 1000}}]}});
            expect(freezer.isFrozen(contents)).toBe(true);
            focused({}, {contentView: {children: [{webContents: {id: contents.id}}]}});
            expect(freezer.isFrozen(contents)).toBe(false);
        });
    });

    it('leaves a view alone while a request is under way, sound plays or a call runs', async () => {
        contents.debugger.emit('message', {}, 'Network.requestWillBeSent', {requestId: 'r1'});
        jest.advanceTimersByTime(QUIET_MS * 3);
        expect(states(contents)).toEqual([]);
        contents.debugger.emit('message', {}, 'Network.loadingFinished', {requestId: 'r1'});
        contents.isCurrentlyAudible = () => true;
        jest.advanceTimersByTime(QUIET_MS * 2);
        expect(states(contents)).toEqual([]);
        contents.isCurrentlyAudible = () => false;
        freezer.isBlocked = () => true;
        jest.advanceTimersByTime(QUIET_MS * 2);
        expect(states(contents)).toEqual([]);
        freezer.isBlocked = () => false;
        jest.advanceTimersByTime(QUIET_MS * 2);
        await flush();
        expect(states(contents)).toEqual(['frozen']);
    });

    it('asks for the network events without keeping a copy of what the page receives and sends', () => {
        expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Network.enable', {maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0});
    });

    it('keeps the default network buffers when MM_BOOSTED_NETWORK_BUFFERS is 1, and only then', () => {
        const enabled = (value) => {
            const before = process.env.MM_BOOSTED_NETWORK_BUFFERS;
            process.env.MM_BOOSTED_NETWORK_BUFFERS = value;
            const other = makeContents();
            try {
                freezer.track(other, {getVisible: jest.fn(() => true), setVisible: jest.fn()});
                other.emit('did-finish-load');
            } finally {
                if (before === undefined) {
                    delete process.env.MM_BOOSTED_NETWORK_BUFFERS;
                } else {
                    process.env.MM_BOOSTED_NETWORK_BUFFERS = before;
                }
                other.emit('destroyed');
            }
            return other.debugger.sendCommand.mock.calls.filter((c) => c[0] === 'Network.enable');
        };

        expect(enabled('1')).toEqual([['Network.enable', {}]]);
        expect(enabled('0')).toEqual([['Network.enable', {maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0}]]);
    });

    it('treats a new document as awake', async () => {
        jest.advanceTimersByTime(QUIET_MS + 20000);
        await flush();
        contents.emit('did-start-navigation', {isMainFrame: true, isSameDocument: false});
        expect(freezer.isFrozen(contents)).toBe(false);
        expect(states(contents)).toEqual(['frozen']);
    });
});
