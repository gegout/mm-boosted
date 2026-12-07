// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {BrowserWindow} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('UnshownGuard');

// After a window lost the focus it is looked at twice soon (a window is usually minimised
// right after it was used), then at a slow pace for as long as it stays in the background.
const CHECK_AFTER_MS = [2000, 5000];
const CHECK_EVERY_MS = 15 * 1000;
const CONFIRM_AFTER_MS = 2000;
const ANSWER_WITHIN_MS = 4000;
const MINIMISE_RETRY_MS = 150;
const MINIMISE_ATTEMPTS = 10;

// Asked of the window's own page: is it being drawn? A page that is on screen gets a frame
// within milliseconds. 'hidden' means the page already knows it is not shown.
const PROBE = `new Promise((resolve) => {
    if (document.visibilityState !== 'visible') { resolve('hidden'); return; }
    let done = false;
    requestAnimationFrame(() => { if (!done) { done = true; resolve('frame'); } });
    setTimeout(() => { if (!done) { done = true; resolve('none'); } }, 1500);
})`;

/**
 * Notices a window that is no longer shown although nobody told the application so, and
 * settles it.
 *
 * On Wayland the compositor minimises a window without telling it. Some compositors (GNOME)
 * then tell the window that it is suspended, and the browser stops drawing. Others (labwc and
 * other wlroots compositors) say nothing and simply stop acknowledging the window's frames. The
 * next frame the window draws is never shown, and the GPU process retries it at the refresh
 * rate for as long as the window stays minimised: measured at 0.5 to 0.7% of a core, when the
 * whole idle application otherwise uses 0.2%. Nothing short of mapping the window again ends
 * that (measured: not a resize, not the page stopping to draw, not a minimise request).
 *
 * The state can be told from inside: the window's page believes it is visible, its timers run,
 * and yet it gets no frame. When a window in the background is found like that twice in a row,
 * it is mapped again and minimised by the application itself, which leaves it where the
 * compositor had put it (minimised, in the task bar) and lets the browser know, so that it
 * stops drawing. A window that is merely covered by another keeps getting its frames and is
 * left alone, and so is one whose page knows it is hidden.
 *
 * Set MM_BOOSTED_NO_UNSHOWN_GUARD=1 to switch this off.
 */
export class UnshownGuard {
    private timer?: NodeJS.Timeout;
    private checks = 0;
    private settled = false;

    constructor(private win: BrowserWindow) {
        if (process.env.MM_BOOSTED_NO_UNSHOWN_GUARD === '1') {
            return;
        }
        win.on('blur', this.watch);
        win.on('focus', this.stop);
        win.on('closed', this.stop);
    }

    private watch = () => {
        this.stop();
        this.checks = 0;
        this.settled = false;
        this.schedule();
    };

    private stop = () => {
        clearTimeout(this.timer);
        delete this.timer;
    };

    private schedule = (after?: number) => {
        clearTimeout(this.timer);
        this.timer = setTimeout(this.check, after ?? CHECK_AFTER_MS[this.checks] ?? CHECK_EVERY_MS);
        this.timer.unref?.();
    };

    // Only a window that the application believes to be on screen, in the background, is in question.
    private inQuestion = () => !this.win.isDestroyed() && !this.settled && this.win.isVisible() && !this.win.isMinimized() && !this.win.isFocused() && !this.win.webContents.isDestroyed() && !this.win.webContents.isLoading();

    private probe = async (): Promise<string> => {
        let answer: Promise<string>;
        try {
            answer = this.win.webContents.executeJavaScript(PROBE, true).catch(() => 'unknown');
        } catch {
            return 'unknown';
        }
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<string>((resolve) => {
            timer = setTimeout(() => resolve('unknown'), ANSWER_WITHIN_MS);
            timer.unref?.();
        });
        return Promise.race([answer, late]).finally(() => clearTimeout(timer));
    };

    private check = async () => {
        if (!this.inQuestion()) {
            if (!this.win.isDestroyed() && !this.settled && !this.win.isFocused() && this.win.isVisible()) {
                this.checks++;
                this.schedule(); // loading, say: look again later
            }
            return;
        }
        this.checks++;
        if (await this.probe() === 'none') {
            await new Promise((resolve) => setTimeout(resolve, CONFIRM_AFTER_MS).unref?.());
            if (this.inQuestion() && await this.probe() === 'none' && this.inQuestion()) {
                this.settle();
                return;
            }
        }
        if (!this.win.isDestroyed() && !this.win.isFocused()) {
            this.schedule();
        }
    };

    private settle = () => {
        log.info('a window is not shown although it was not told so: mapped again and minimised', {title: this.win.getTitle()});
        this.settled = true;
        this.win.hide();
        this.win.showInactive();

        // The minimise can only be asked for once the window is mapped again, which takes a
        // moment; it is asked again until the window reports it.
        let attempts = 0;
        const minimise = () => {
            // (A compositor may give the focus to a window that is mapped: that is no reason to keep it.)
            if (this.win.isDestroyed() || this.win.isMinimized() || attempts++ >= MINIMISE_ATTEMPTS) {
                return;
            }
            this.win.minimize();
            setTimeout(minimise, MINIMISE_RETRY_MS);
        };
        setTimeout(minimise, MINIMISE_RETRY_MS);
    };
}
