// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {wrapSockets} from './socketWrapper';

class FakeSocket extends EventTarget {
    constructor(url) {
        super();
        this.url = url;
        this.handler = null;
        this.addEventListener('message', (event) => this.handler?.call(this, event));
    }
    get onmessage() {
        return this.handler;
    }
    set onmessage(handler) {
        this.handler = handler;
    }
    close() {
        this.dispatchEvent(new Event('close'));
    }
    receive(data) {
        this.dispatchEvent(new MessageEvent('message', {data}));
    }
}

const updated = (id, seq, extra = {}) => JSON.stringify({event: 'user_updated', data: {user: {id, nickname: `n${seq}`, ...extra}}, broadcast: {omit_users: null}, seq});

describe('app/preload/socketWrapper', () => {
    beforeAll(() => {
        global.window = global; // the function only needs the page's globals
    });
    afterAll(() => {
        delete global.window;
    });
    let dispatched;
    const install = (hold = true) => {
        delete window.mmBoostedHangUp;
        delete window.mmBoostedUserUpdates;
        global.WebSocket = FakeSocket;
        window.WebSocket = FakeSocket;
        dispatched = [];
        window.store = {dispatch: (action) => dispatched.push(action), getState: () => ({entities: {users: {currentUserId: 'me'}}})};
        wrapSockets(60000, hold);
        const socket = new window.WebSocket('wss://server/api/v4/websocket');
        const got = [];
        socket.onmessage = (event) => got.push(JSON.parse(event.data));
        return {socket, got};
    };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('holds the updates about other people, keeps their numbers, and hands the latest of each over at once', () => {
        const {socket, got} = install();
        socket.receive(updated('ann', 1));
        socket.receive(JSON.stringify({event: 'posted', data: {}, broadcast: {}, seq: 2}));
        socket.receive(updated('bob', 3));
        socket.receive(updated('ann', 4).replace('{"event":"user_updated","data":', '{"event": "user_updated", "data": ')); // as the server spaces it
        expect(got.map((m) => [m.event, m.seq])).toEqual([['mm_boosted_held', 1], ['posted', 2], ['mm_boosted_held', 3], ['mm_boosted_held', 4]]);
        expect(dispatched).toEqual([]);
        jest.advanceTimersByTime(60000);
        expect(dispatched).toEqual([{type: 'RECEIVED_PROFILES_LIST', data: [{id: 'ann', nickname: 'n4'}, {id: 'bob', nickname: 'n3'}]}]);
        expect(window.mmBoostedUserUpdates()).toEqual({held: 3, handed: 2, rounds: 1, off: '', waiting: 0});
    });

    it('leaves alone a message that only speaks of such an event', () => {
        const {socket, got} = install();
        socket.receive(JSON.stringify({event: 'posted', data: {post: 'user_updated', user: {id: 'ann'}}, broadcast: {}, seq: 1}));
        expect(got[0].event).toBe('posted');
        expect(window.mmBoostedUserUpdates().held).toBe(0);
    });

    it('lets an update about the user themselves through', () => {
        const {socket, got} = install();
        socket.receive(updated('me', 1));
        expect(got[0].event).toBe('user_updated');
    });

    it('looks at an event once however many listeners there are', () => {
        const {socket, got} = install();
        const also = [];
        const listener = (event) => also.push(JSON.parse(event.data).event);
        socket.addEventListener('message', listener);
        socket.receive(updated('ann', 1));
        expect([got[0].event, also[0]]).toEqual(['mm_boosted_held', 'mm_boosted_held']);
        expect(window.mmBoostedUserUpdates().held).toBe(1);
        socket.removeEventListener('message', listener);
        socket.receive(updated('ann', 2));
        expect(also).toHaveLength(1);
    });

    it('passes everything when the store is not there, when it refuses, or when told to', () => {
        let {socket, got} = install();
        delete window.store;
        socket.receive(updated('ann', 1));
        expect(got[0].event).toBe('user_updated');

        ({socket, got} = install());
        window.store.dispatch = () => {
            throw new Error('no');
        };
        socket.receive(updated('ann', 1));
        jest.advanceTimersByTime(60000);
        expect(window.mmBoostedUserUpdates().off).toContain('refused');
        socket.receive(updated('ann', 2));
        expect(got.map((m) => m.event)).toEqual(['mm_boosted_held', 'user_updated']);

        ({socket, got} = install(false));
        socket.receive(updated('ann', 1));
        expect(got[0].event).toBe('user_updated');
    });

    it('still closes the open connections on demand', () => {
        const {socket} = install();
        const closed = jest.fn();
        socket.addEventListener('close', closed);
        expect(window.mmBoostedHangUp()).toBe(1);
        expect(closed).toHaveBeenCalled();
        expect(window.mmBoostedHangUp()).toBe(0);
    });
});
