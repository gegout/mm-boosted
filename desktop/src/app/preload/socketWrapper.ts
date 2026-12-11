// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/**
 * Runs inside a Mattermost page, in the page's own world: it is handed over as text, so it
 * may use nothing from outside its own body.
 *
 * It replaces the page's WebSocket by one that does two things.
 *
 * 1. It counts the open connections, so that a view put to sleep for long can hang up first
 *    (`window.mmBoostedHangUp`, see IdleFreezer).
 *
 * 2. It holds back "user_updated" events about other people. A large server sends one each
 *    time anybody changes their profile or status text, to everybody; the web app answers
 *    each of them by working out again the names of all group conversations, searching the
 *    whole list of users once per participant. That is what views were found busy with for
 *    seconds on end. The profiles are kept, the latest per person, and handed to the web
 *    app's store all at once every `holdMs`: one round of work instead of one per event.
 *
 *    The web app counts the events it receives and reconnects when one is missing, so a held
 *    event is not dropped: an empty event of a kind the web app does not know takes its place
 *    and its number. An update about the user themselves passes untouched. Whenever the store
 *    is not what this expects, every event passes untouched.
 */
export function wrapSockets(holdMs: number, holdUserUpdates: boolean) {
    type Store = {dispatch: (action: unknown) => unknown; getState: () => {entities?: {users?: {currentUserId?: string}}}};
    type Page = {
        mmBoostedHangUp?: () => number;
        mmBoostedUserUpdates?: () => Record<string, unknown>;
        store?: Store;
    };
    const w = window as unknown as Page;
    if (w.mmBoostedHangUp || typeof WebSocket === 'undefined') {
        return;
    }
    const Native = WebSocket;
    const open = new Set<WebSocket>();

    // The server writes the kind of an event first, with or without spaces after the colons:
    // a look at the start of the text tells the events of interest without reading them all.
    const KIND = 'user_updated';
    const waiting = new Map<string, unknown>(); // the latest profile of each person held back
    const stats = {held: 0, handed: 0, rounds: 0, off: ''};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const store = () => (w.store && typeof w.store.dispatch === 'function' && typeof w.store.getState === 'function' ? w.store : undefined);
    const hand = () => {
        timer = undefined;
        const target = store();
        if (!waiting.size || !target) {
            return;
        }
        const users = Array.from(waiting.values());
        waiting.clear();
        try {
            target.dispatch({type: 'RECEIVED_PROFILES_LIST', data: users});
            stats.handed += users.length;
            stats.rounds++;
        } catch (error) {
            stats.off = `the store refused the profiles: ${String(error).slice(0, 120)}`;
        }
    };

    /** The text to give the web app in place of a held event, or null to pass it as it is. */
    const replacement = (data: unknown): string | null => {
        if (!holdUserUpdates || stats.off || typeof data !== 'string' || data.lastIndexOf(KIND, 24) === -1) {
            return null;
        }
        const target = store();
        if (!target) {
            return null;
        }
        try {
            const message = JSON.parse(data);
            const user = message?.data?.user;
            const me = target.getState()?.entities?.users?.currentUserId;
            if (message?.event !== KIND || !user || typeof user.id !== 'string' || typeof message.seq !== 'number' || !me || user.id === me) {
                return null;
            }
            waiting.set(user.id, user);
            stats.held++;
            if (!timer) {
                timer = setTimeout(hand, holdMs);
            }
            return JSON.stringify({event: 'mm_boosted_held', data: {}, broadcast: message.broadcast ?? {}, seq: message.seq});
        } catch {
            return null;
        }
    };

    // An event reaches every listener of a socket: it is looked at once.
    const seen = new WeakMap<Event, MessageEvent>();
    const shown = (event: MessageEvent): MessageEvent => {
        let out = seen.get(event);
        if (!out) {
            const text = replacement(event.data);
            out = text === null ? event : new MessageEvent('message', {data: text, origin: event.origin});
            seen.set(event, out);
        }
        return out;
    };
    type Listener = (this: WebSocket, event: MessageEvent) => unknown;
    const wrapped = new WeakMap<object, Listener>();
    const wrap = (listener: Listener): Listener => {
        let out = wrapped.get(listener);
        if (!out) {
            out = function relay(this: WebSocket, event: MessageEvent) {
                return listener.call(this, shown(event));
            };
            wrapped.set(listener, out);
        }
        return out;
    };

    class Wrapped extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            open.add(this);
            super.addEventListener('close', () => open.delete(this));
        }
        get onmessage() {
            return super.onmessage;
        }
        set onmessage(listener: WebSocket['onmessage']) {
            super.onmessage = typeof listener === 'function' ? wrap(listener as Listener) as WebSocket['onmessage'] : listener;
        }
        addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
            super.addEventListener(type, type === 'message' && typeof listener === 'function' ? wrap(listener as unknown as Listener) as unknown as EventListener : listener as EventListener, options);
        }
        removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
            const known = type === 'message' && typeof listener === 'function' ? wrapped.get(listener) : undefined;
            super.removeEventListener(type, (known ?? listener) as EventListener, options);
        }
    }
    window.WebSocket = Wrapped;
    w.mmBoostedHangUp = () => {
        const count = open.size;
        open.forEach((socket) => {
            try {
                socket.close();
            } catch {
                // closed already
            }
        });
        return count;
    };

    // Written out field by field: an object spread is compiled into a call to a helper that
    // lives outside this function, and nothing outside it exists in the page.
    w.mmBoostedUserUpdates = () => ({held: stats.held, handed: stats.handed, rounds: stats.rounds, off: stats.off, waiting: waiting.size});
}
