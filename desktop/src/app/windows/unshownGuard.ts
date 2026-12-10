// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserWindow} from 'electron';

import {Logger} from 'common/log';

const log = new Logger('UnshownGuard');
const trace = (message: string, data?: unknown) => (process.env.MM_BOOSTED_GUARD_TRACE ? log.info(message, data) : log.silly(message, data));

// After a window lost the focus it is looked at twice soon (a window is usually minimised
// right after it was used), then at a slow pace for as long as it stays in the background.
const CHECK_AFTER_MS = [2000, 5000];
const CHECK_EVERY_MS = 15 * 1000;
const CONFIRM_AFTER_MS = 2000;
const ANSWER_WITHIN_MS = 4000;
const MINIMISE_RETRY_MS = 150;
const MINIMISE_ATTEMPTS = 10;
const SETTLING_MS = 3000;
const MAX_SETTLES_IN_A_ROW = 2;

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
 * stops drawing. A window whose page knows it is hidden is left alone. A window that is fully
 * covered looks the same as a minimised one from here, so nothing is done while any window of
 * the application has the focus: the cost of that is that a minimised window is only settled
 * once the person has left the application or minimised all of it.
 *
 * Under GNOME and KDE the guard does nothing: those compositors tell a window when it is no
 * longer shown, so there is nothing to settle, and for a few seconds a window that is merely
 * covered, or on another workspace, looks exactly like the case above. Minimising such a
 * window is doing something to the person's desktop that nobody asked for (seen on Ubuntu:
 * the Channels window, left open behind another application, was found minimised).
 *
 * Set MM_BOOSTED_NO_UNSHOWN_GUARD=1 to switch this off everywhere, MM_BOOSTED_UNSHOWN_GUARD=1
 * to have it under GNOME and KDE as well.
 */
export const compositorTellsWindows = () => (/gnome|kde|plasma/i).test(`${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.XDG_SESSION_DESKTOP ?? ''}`);

export class UnshownGuard {
    private timer?: NodeJS.Timeout;
    private checks = 0;
    private settled = false;
    private attempts = 0; // settles in a row that did not leave the window minimised
    private settling = false;

    constructor(private win: BrowserWindow) {
        if (process.env.MM_BOOSTED_NO_UNSHOWN_GUARD === '1' || (compositorTellsWindows() && process.env.MM_BOOSTED_UNSHOWN_GUARD !== '1')) {
            return;
        }

        // A window is looked at for as long as it lives, whether or not it has the focus: a
        // compositor that minimises the window in use does not always take the focus away
        // first. Losing the focus brings the next looks forward, since that is when a window is
        // usually minimised.
        win.on('blur', this.watch);
        win.on('focus', this.used);
        win.on('focus', this.unsettle);
        win.on('restore', this.unsettle);
        win.on('show', this.unsettle);
        win.on('closed', this.stop);
        this.checks = CHECK_AFTER_MS.length;
        this.schedule();
    }

    private watch = () => {
        if (this.settling) {
            return;
        }
        this.stop();
        this.checks = 0;
        this.settled = false;
        this.schedule();
    };

    private used = () => {
        if (!this.settling) {
            this.attempts = 0;
        }
    };

    // The window is back in use: it may be minimised behind our back again later.
    private unsettle = () => {
        if (this.settled && !this.settling) {
            this.settled = false;
            this.checks = CHECK_AFTER_MS.length;
            this.schedule();
        }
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

    // Only a window that the application believes to be on screen is in question, and not one
    // that could not be settled before (until it has been used again).
    //
    // And only while no window of the application has the focus. A window that is fully
    // covered by another gets no frames either under such a compositor, and cannot be told from
    // a minimised one; minimising it would be wrong. While the person works in one of our
    // windows, the others are therefore left alone, covered or minimised. With every window
    // minimised, or the person in another application, none of ours has the focus.
    private inQuestion = () => !this.win.isDestroyed() && !this.settled && this.attempts < MAX_SETTLES_IN_A_ROW && BrowserWindow.getFocusedWindow() === null && this.win.isVisible() && !this.win.isMinimized() && !this.win.webContents.isDestroyed() && !this.win.webContents.isLoading();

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
        if (this.win.isDestroyed()) {
            return;
        }
        this.checks++;
        if (this.inQuestion()) {
            const first = await this.probe();
            trace('looked at a window', {title: this.title(), answer: first});
            if (first === 'none') {
                await new Promise((resolve) => setTimeout(resolve, CONFIRM_AFTER_MS).unref?.());
                const second = this.inQuestion() ? await this.probe() : 'not asked';
                trace('looked again', {title: this.title(), answer: second});
                if (second === 'none' && this.inQuestion()) {
                    this.settle();
                }
            }
        }
        if (!this.win.isDestroyed() && !this.settled) {
            this.schedule(); // hidden, minimised or loading windows are looked at again later too
        }
    };

    private title = () => (this.win.isDestroyed() ? '' : this.win.getTitle());

    private settle = () => {
        log.info('a window is not shown although it was not told so: mapped again and minimised', {title: this.title()});
        this.settled = true;

        // Mapping the window again makes it say that it is shown, and maybe focused: that is
        // our doing, not somebody bringing the window back.
        this.settling = true;
        setTimeout(() => {
            this.settling = false;

            // Not minimised after all. Either somebody brought it back in the meantime, and
            // it is watched again; or this compositor does not minimise a window on request, and
            // mapping it again and again would only make it flicker: after a second try it is
            // left alone until it is used again.
            if (!this.win.isDestroyed() && this.win.isMinimized()) {
                this.attempts = 0;
            }
            if (!this.win.isDestroyed() && !this.win.isMinimized()) {
                this.attempts++;
                if (this.attempts >= MAX_SETTLES_IN_A_ROW) {
                    log.warn('a window could not be settled; left as it is', {title: this.title()});
                    return;
                }
                this.settled = false;
                this.checks = CHECK_AFTER_MS.length;
                this.schedule();
            }
        }, SETTLING_MS).unref?.();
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
