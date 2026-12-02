// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useEffect, useState} from 'react';

import type {BoostedState, Result} from 'common/boosted/types';

/** The shared service state, kept current. Undefined until the first answer. */
export function useBoostedState(): BoostedState | undefined {
    const [state, setState] = useState<BoostedState | undefined>(undefined);
    useEffect(() => {
        let alive = true;
        const off = window.desktop.boosted.onState((next) => alive && setState(next));
        window.desktop.boosted.getState().then((result) => {
            if (alive && result.ok && result.value) {
                setState((current) => current ?? result.value);
            }
        });
        return () => {
            alive = false;
            off();
        };
    }, []);
    return state;
}

/** Unwraps a result from the main process: the value, or a thrown Error with its message. */
export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
    const result = await promise;
    if (!result.ok) {
        throw new Error(result.error);
    }
    return result.value as T;
}

export function timeAgo(time: number | null, now = Date.now()): string {
    if (!time) {
        return 'never';
    }
    const minutes = Math.round((now - time) / 60000);
    if (minutes < 1) {
        return 'just now';
    }
    if (minutes < 60) {
        return `${minutes} min ago`;
    }
    if (minutes < 60 * 24) {
        return `${Math.round(minutes / 60)} h ago`;
    }
    return `${Math.round(minutes / (60 * 24))} d ago`;
}

export function clock(time: number | null): string {
    return time ? new Date(time).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) : 'never';
}
