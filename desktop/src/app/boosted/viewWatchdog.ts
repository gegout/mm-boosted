// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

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
export function watchView(contents: WebContents, reload: (url?: string) => void, isAsleep: () => boolean = () => false) {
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
        if (prepared || process.env.MM_BOOSTED_NO_VIEW_STACK === '1' || contents.isDestroyed() || !dbg.isAttached()) {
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
    let events = 0;
    const stopped = () => {
        if (timer || contents.isDestroyed() || isAsleep() || Date.now() < graceUntil) {
            return;
        }
        since = Date.now();
        log.warn('a view stopped responding', describe());
        if (process.env.MM_BOOSTED_NO_VIEW_STACK !== '1') {
            // Looked at a few times, a moment apart: one place says where it is, several say
            // whether it moves. Every other time the first look waits, to tell a page that
            // answers by itself from one that answers because it was looked at.
            const started = since;
            events++;
            const look = (n: number) => {
                if (since !== started || contents.isDestroyed()) {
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
            if (events % 2) {
                look(1);
            } else {
                setTimeout(() => look(1), STACK_EVERY_MS);
            }
        }
        timer = setTimeout(() => {
            timer = undefined;
            if (contents.isDestroyed()) {
                return;
            }
            const state = describe();
            if (process.env.MM_BOOSTED_NO_VIEW_RECOVERY === '1') {
                log.error('a view is still not responding', state);
                return;
            }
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
        }, GIVE_UP_AFTER_MS);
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
    contents.once('destroyed', settled);
}
