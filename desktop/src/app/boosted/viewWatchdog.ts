// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {WebContents} from 'electron';
import {app} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('ViewWatchdog');

// A page that stays unresponsive this long is not coming back by itself.
export const GIVE_UP_AFTER_MS = Number(process.env.MM_BOOSTED_UNRESPONSIVE_MS) || 45 * 1000;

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

    contents.on('unresponsive', () => {
        if (timer || contents.isDestroyed() || isAsleep()) {
            return;
        }
        since = Date.now();
        log.warn('a view stopped responding', describe());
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
            setTimeout(() => {
                if (!contents.isDestroyed()) {
                    reload(url);
                }
            }, 500);
        }, GIVE_UP_AFTER_MS);
    });
    contents.on('responsive', () => {
        if (timer) {
            log.info('the view responds again', {afterSeconds: Math.round((Date.now() - since) / 1000)});
        }
        settled();
    });
    contents.once('destroyed', settled);
}
