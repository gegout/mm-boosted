// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

import {profileView} from './viewProfiler';

const log = new Logger('ViewWatchdog');

// A page that stays unresponsive this long is not coming back by itself.
export const GIVE_UP_AFTER_MS = Number(process.env.MM_BOOSTED_UNRESPONSIVE_MS) || 45 * 1000;

// A page is asked for a sign of life this often, and has stopped responding when one takes
// longer than this. A page that sleeps is not asked.
const BEAT_MS = Math.min(5000, Math.max(250, Math.round(GIVE_UP_AFTER_MS / 9)));
const SLOW_AFTER_MS = BEAT_MS * 2;
const STACK_WAIT_MS = 5000;
const STACK_DEPTH = 14;
const STACK_LOOKS = 4;
const STACK_EVERY_MS = Math.min(3000, BEAT_MS);
const MAX_SCRIPTS = 5000;

// A view that has just loaded is not loaded again for being busy: the web app is starting.
const STARTING_MS = Number(process.env.MM_BOOSTED_STARTING_MS) || 4 * 60 * 1000;
const START_PROFILE_MS = 20 * 1000;
const PREPARE_AFTER_MS = Number(process.env.MM_BOOSTED_PREPARE_AFTER_MS) || 30 * 1000;
const RELOAD_AGAIN_AFTER_MS = Number(process.env.MM_BOOSTED_RELOAD_AGAIN_MS) || 10 * 60 * 1000;
const RELOAD_GRACE_MS = 15 * 1000; // a view just loaded again is given time to start

/**
 * Watches a Mattermost view for a page that stops answering (a script that never ends, or a
 * page out of memory): the window then shows the conversation and ignores every click.
 *
 * What is known about the process is written to the log at once, so that the cause can be
 * looked for afterwards. If the page has not answered again after three quarters of a minute,
 * its process is ended and the view loaded again where it was: the web app keeps unsent
 * messages as drafts, and a window that works again is worth more than one that might.
 * Set MM_BOOSTED_NO_VIEW_RECOVERY=1 to only write to the log.
 */
export function watchView(contents: WebContents, reload: (url?: string) => void, isAsleep: () => boolean = () => false, owner: {context?: () => unknown; reassert?: () => void} = {}) {
    let timer: NodeJS.Timeout | undefined;
    let since = 0;

    const describe = () => {
        let pid = 0;
        try {
            pid = contents.getOSProcessId();
        } catch {
            // the process is gone
        }
        const metric = app.getAppMetrics().find((m) => m.pid === pid);
        return {
            pid,
            cpuPercent: metric ? Math.round(metric.cpu.percentCPUUsage) : undefined,
            memoryMiB: metric ? Math.round(metric.memory.workingSetSize / 1024) : undefined,
            path: (() => {
                try {
                    return new URL(contents.getURL()).pathname.split('/').slice(0, 3).join('/'); // the kind of page, not the conversation
                } catch {
                    return undefined;
                }
            })(),
        };
    };

    const settled = () => {
        clearTimeout(timer);
        timer = undefined;
        since = 0;
    };

    // Where the page's script is at this moment. The debugging interface can stop a script
    // that never returns and say where it stands, which is the one thing that names the cause.
    const whereItIs = async (): Promise<string[] | undefined> => {
        const dbg = contents.debugger;
        if (!dbg.isAttached()) {
            return undefined;
        }
        let onMessage: ((event: unknown, method: string, params: any) => void) | undefined;
        try {
            const paused = new Promise<any>((resolve, reject) => {
                onMessage = (_event, method, params) => {
                    if (method === 'Debugger.paused') {
                        resolve(params);
                    }
                };
                dbg.on('message', onMessage);
                setTimeout(() => reject(new Error('no answer')), STACK_WAIT_MS);
            });
            pausing = true;
            dbg.sendCommand('Debugger.pause').catch(() => {});
            const params = await paused;
            return (params.callFrames ?? []).slice(0, STACK_DEPTH).map((frame: any) => {
                const file = scripts.get(frame.location?.scriptId) || nameOf(frame.url) || '(page)';
                return `${frame.functionName || '(anonymous)'} ${file}:${(frame.location?.lineNumber ?? 0) + 1}:${(frame.location?.columnNumber ?? 0) + 1}`;
            });
        } catch {
            return undefined;
        } finally {
            if (onMessage) {
                dbg.removeListener('message', onMessage);
            }
            pausing = false;
            dbg.sendCommand('Debugger.resume').catch(() => {});
        }
    };

    // A busy page takes one order only, to stop where it is, and only when it was told
    // beforehand that such orders may come. So it is told when it has loaded. Nothing else is
    // asked of the debugger: a page that stops for any other reason is sent on its way.
    const scripts = new Map<string, string>();
    const nameOf = (url: unknown) => String(url ?? '').split(/[?#]/)[0].split('/').pop()?.slice(0, 60) ?? '';
    let prepared = false;
    let listening = false;
    let pausing = false;
    const prepare = () => {
        const dbg = contents.debugger;

        // Not while the page starts: a debugger switched on then slows the start down, enough
        // to make the web app miss what is asked of it in its first seconds.
        if (prepared || Date.now() - startedAt < PREPARE_AFTER_MS || process.env.MM_BOOSTED_NO_VIEW_STACK === '1' || contents.isDestroyed() || !dbg.isAttached()) {
            return;
        }
        prepared = true;
        if (!listening) {
            listening = true;
            dbg.on('message', (_event: unknown, method: string, params: any) => {
                if (method === 'Debugger.paused' && !pausing) {
                    dbg.sendCommand('Debugger.resume').catch(() => {});
                } else if (method === 'Debugger.scriptParsed' && params?.scriptId && params.url) {
                    // A place in a script is told by the script's number; its file is told once, here.
                    if (scripts.size >= MAX_SCRIPTS) {
                        scripts.clear();
                    }
                    scripts.set(params.scriptId, nameOf(params.url));
                }
            });
            dbg.on('detach', () => {
                prepared = false;
            });
        }
        dbg.sendCommand('Debugger.enable').catch(() => {
            prepared = false;
        });
    };

    let graceUntil = 0;
    let reloadedAt = 0;
    let startedAt = 0;
    const stopped = () => {
        if (timer || contents.isDestroyed() || isAsleep() || Date.now() < graceUntil) {
            return;
        }
        since = Date.now();
        log.warn('a view stopped responding', describe());
        if (process.env.MM_BOOSTED_NO_VIEW_STACK !== '1') {
            // On a large server views were found that did not answer and yet were not at work:
            // they answered as soon as they were looked at. So a silent view is first asked
            // through the debugger, then told again that it is awake, then looked at, a moment
            // apart: the time it takes to answer says which of the three brought it back.
            const started = since;
            const alive = () => since === started && !contents.isDestroyed();
            const pause = () => new Promise<void>((resolve) => setTimeout(resolve, STACK_EVERY_MS));
            const look = (n: number) => {
                if (!alive()) {
                    return;
                }
                whereItIs().then((stack) => {
                    if (stack?.length) {
                        log.warn('the view that stopped responding is in', {look: n, afterMs: Date.now() - started, stack});
                    }
                    if (n < STACK_LOOKS) {
                        setTimeout(() => look(n + 1), STACK_EVERY_MS);
                    }
                });
            };
            (async () => {
                const dbg = contents.debugger;
                if (dbg.isAttached()) {
                    const answer = await Promise.race([
                        dbg.sendCommand('Runtime.evaluate', {expression: 'document.visibilityState', returnByValue: true}).then((r: any) => r?.result?.value ?? 'nothing').catch(() => 'refused'),
                        new Promise((resolve) => setTimeout(() => resolve('no answer'), STACK_EVERY_MS)),
                    ]);
                    log.warn('the view that stopped responding was asked through the debugger', {afterMs: Date.now() - started, answer, state: owner.context?.()});
                    if (answer === 'no answer') {
                        look(1); // at work: where?
                        return;
                    }
                    await pause();
                }
                if (alive() && owner.reassert) {
                    owner.reassert();
                    log.warn('the view that stopped responding was told again that it is awake', {afterMs: Date.now() - started});
                    await pause();
                }
                look(1);
            })().catch(() => {});
        }
        const giveUp = () => {
            timer = undefined;
            if (contents.isDestroyed()) {
                return;
            }
            const state = describe();
            if (Date.now() - startedAt < STARTING_MS && process.env.MM_BOOSTED_NO_VIEW_RECOVERY !== '1') {
                // The web app has much to do when it starts, minutes of it on a large account:
                // loading it again would only make it start over. Looked at again later.
                log.warn('a view is still not responding, shortly after it loaded: it is given more time', {...state, sinceLoadSeconds: Math.round((Date.now() - startedAt) / 1000)});
                timer = setTimeout(giveUp, GIVE_UP_AFTER_MS);
                return;
            }
            if (process.env.MM_BOOSTED_NO_VIEW_RECOVERY === '1') {
                log.error('a view is still not responding', state);
                return;
            }
            if (Date.now() - reloadedAt < RELOAD_AGAIN_AFTER_MS) {
                // Loading it again did not help a moment ago (a page that is slow to start on
                // a large account, for one): doing it over and over would never let it finish.
                log.error('a view is still not responding, and was loaded again not long ago: it is left to itself', state);
                return;
            }
            reloadedAt = Date.now();
            log.error('a view is still not responding: it is loaded again', state);
            let url: string | undefined;
            try {
                url = contents.getURL() || undefined;
                contents.forcefullyCrashRenderer();
            } catch (error) {
                log.warn('could not end the process of a view', {message: (error as Error).message});
            }
            since = 0;
            asked = 0;
            prepared = false; // a new process knows nothing of it
            graceUntil = Date.now() + RELOAD_GRACE_MS;
            setTimeout(() => {
                if (!contents.isDestroyed()) {
                    reload(url);
                }
            }, 500);
        };
        timer = setTimeout(giveUp, GIVE_UP_AFTER_MS);
    };
    const answers = () => {
        if (timer) {
            log.info('the view responds again', {afterMs: Date.now() - since});
        }
        settled();
    };
    contents.on('unresponsive', stopped);
    contents.on('responsive', answers);

    // The browser only says a page is unresponsive when input waits for it, and not for every
    // kind of view. So the page is also asked, every few seconds, to answer: a page whose
    // script is busy cannot.
    let asked = 0;
    const beat = setInterval(() => {
        if (contents.isDestroyed()) {
            return;
        }
        if (isAsleep() || contents.isLoading() || contents.isCrashed()) {
            asked = 0; // a sleeping or loading page owes no answer
            return;
        }
        if (asked) {
            if (Date.now() - asked > SLOW_AFTER_MS) {
                stopped();
            }
            return;
        }
        asked = Date.now();
        contents.executeJavaScript('1', true).then(() => {
            asked = 0;
            prepare();
            if (since) {
                answers();
            }
        }).catch(() => {
            asked = 0;
        });
    }, BEAT_MS);
    contents.once('destroyed', () => clearInterval(beat));

    contents.on('did-finish-load', () => {
        startedAt = Date.now();
        prepared = false;
        if (!(/\/login\b/).test(contents.getURL())) {
            // The first start of the web app in a run is looked at: what it does, not what it shows.
            setTimeout(() => profileView(contents, START_PROFILE_MS, 'starting', true), 0);
        }
    });
    contents.once('destroyed', settled);
}
