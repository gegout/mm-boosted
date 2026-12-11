// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('ViewProfiler');

const EVERY_MS = Number(process.env.MM_BOOSTED_PROFILE_EVERY_MS) || 20 * 60 * 1000;
const TOP = 12;
const EXTRACTS = 4;
const ANSWER_MS = 8000;
const EXTRACT_BEFORE = 40;
const EXTRACT_AFTER = 120;
const last = new Map<string, number>();
const running = new Set<number>();

type Node = {id: number; callFrame: {functionName: string; scriptId: string; url: string; lineNumber: number; columnNumber: number}};
type Profile = {nodes: Node[]; samples?: number[]; timeDeltas?: number[]};

/** The functions a profile spent its time in, most first, as lines for the log. */
export function summarise(profile: Profile, top = TOP) {
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
    const spent = new Map<string, {micros: number; frame: Node['callFrame']}>();
    let busy = 0;
    let total = 0;
    (profile.samples ?? []).forEach((id, i) => {
        const delta = profile.timeDeltas?.[i] ?? 0;
        total += delta;
        const frame = nodes.get(id)?.callFrame;
        if (!frame || frame.functionName === '(idle)' || frame.functionName === '(program)') {
            return;
        }
        busy += delta;
        const file = String(frame.url ?? '').split(/[?#]/)[0].split('/').pop()?.slice(0, 60) || '(page)';
        const key = `${frame.functionName || '(anonymous)'} ${file}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`;
        const entry = spent.get(key) ?? {micros: 0, frame};
        entry.micros += delta;
        spent.set(key, entry);
    });
    const sorted = [...spent].sort((a, b) => b[1].micros - a[1].micros).slice(0, top);
    return {
        busyPercent: total ? Math.round((busy * 100) / total) : 0,
        busyMs: Math.round(busy / 1000),
        top: sorted.map(([key, entry]) => `${Math.round(entry.micros / 1000)} ms  ${key}`),
        frames: sorted.map(([, entry]) => entry.frame),
    };
}

/**
 * Writes to the log what a view's script spends its time in over the next seconds: names of
 * functions, the files they are in, and for the first few a short piece of the code at that
 * place, which is what tells one minified library from another. Code of the page only, never
 * what the page shows. At most once in a while for each view.
 * Set MM_BOOSTED_NO_VIEW_PROFILE=1 to switch this off.
 */
export function profileView(contents: WebContents, forMs: number, why: string, once = false) {
    if (process.env.MM_BOOSTED_NO_VIEW_PROFILE === '1' || contents.isDestroyed()) {
        return;
    }
    if (!contents.debugger.isAttached()) {
        log.info('could not profile a view', {why, message: 'no debugger'});
        return;
    }
    const now = Date.now();
    const key = once ? why : `${contents.id} ${why}`; // once: for the application as a whole, not for each view
    if (now - (last.get(key) ?? 0) < EVERY_MS || running.has(contents.id)) {
        return;
    }
    last.set(key, now);
    running.add(contents.id);
    contents.once('destroyed', () => {
        if (!once) {
            last.delete(key);
        }
        running.delete(contents.id);
    });
    const dbg = contents.debugger;

    // A page that is replaced while it is asked never answers: no order waits for long.
    const send = (method: string, params?: Record<string, unknown>) => Promise.race([
        dbg.sendCommand(method, params),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(`${method}: no answer`)), ANSWER_MS)),
    ]);
    const startUrl = contents.getURL();
    (async () => {
        await send('Profiler.enable');
        await send('Profiler.setSamplingInterval', {interval: 2000});
        await send('Profiler.start');
        await new Promise((resolve) => setTimeout(resolve, forMs));
        if (contents.isDestroyed() || !dbg.isAttached()) {
            throw new Error('the view is gone');
        }
        if (new URL(contents.getURL()).origin !== new URL(startUrl).origin) {
            throw new Error('the view went elsewhere');
        }
        const {profile} = await send('Profiler.stop') as {profile: Profile};
        send('Profiler.disable').catch(() => {});
        const {frames, ...summary} = summarise(profile);
        const extracts: string[] = [];
        for (const frame of frames.slice(0, EXTRACTS)) {
            try {
                // eslint-disable-next-line no-await-in-loop
                const {scriptSource} = await send('Debugger.getScriptSource', {scriptId: frame.scriptId}) as {scriptSource: string};
                const line = scriptSource.split('\n')[frame.lineNumber] ?? '';
                extracts.push(line.slice(Math.max(0, frame.columnNumber - EXTRACT_BEFORE), frame.columnNumber + EXTRACT_AFTER));
            } catch {
                extracts.push('');
            }
        }
        log.info('what a view spent its time in', {why, seconds: Math.round(forMs / 1000), ...summary, code: extracts});
    })().catch((error) => {
        last.delete(key); // another try, on this view or the next
        log.info('could not profile a view', {why, message: (error as Error).message});
    }).finally(() => running.delete(contents.id));
}
