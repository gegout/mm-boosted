// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserWindow} from 'electron';
import {EventEmitter} from 'events';

import {UnshownGuard} from 'app/windows/unshownGuard';
import {Logger} from 'common/log';

jest.mock('electron', () => ({
    BrowserWindow: {
        getFocusedWindow: jest.fn(() => null),
    },
}));

// The loggers of the tests share their functions: this one stands for the guard's own.
const log = new Logger('UnshownGuard');

function makeWindow() {
    const win = new EventEmitter();
    win.state = {destroyed: false, visible: true, minimized: false, focused: false, loading: false};
    win.on = jest.fn(win.on);
    win.isDestroyed = jest.fn(() => win.state.destroyed);
    win.isVisible = jest.fn(() => win.state.visible);
    win.isMinimized = jest.fn(() => win.state.minimized);
    win.isFocused = jest.fn(() => win.state.focused);
    win.getTitle = jest.fn(() => 'A window');
    win.hide = jest.fn();
    win.showInactive = jest.fn();
    win.minimize = jest.fn();
    win.webContents = {
        isDestroyed: jest.fn(() => false),
        isLoading: jest.fn(() => win.state.loading),
        executeJavaScript: jest.fn().mockResolvedValue('frame'),
    };
    return win;
}

const flush = async () => {
    for (let i = 0; i < 12; i++) {
        await Promise.resolve(); // eslint-disable-line no-await-in-loop
    }
};

// Lets the time pass in small steps, with the promises settled in between, as the guard
// chains timers and answers of the page.
const STEP = 50;
const pass = async (ms) => {
    await flush();
    for (let t = 0; t < ms; t += STEP) {
        jest.advanceTimersByTime(STEP);
        await flush(); // eslint-disable-line no-await-in-loop
    }
};

describe('app/windows/unshownGuard', () => {
    let win;
    let probes;
    const answers = (...list) => {
        for (const answer of list) {
            win.webContents.executeJavaScript.mockResolvedValueOnce(answer);
        }
    };

    // A window that reports the minimise it was asked for, as it does when all goes well
    const minimises = () => win.minimize.mockImplementation(() => {
        win.state.minimized = true;
    });

    let desktop = [];

    beforeEach(() => {
        jest.useFakeTimers();
        delete process.env.MM_BOOSTED_NO_UNSHOWN_GUARD;
        delete process.env.MM_BOOSTED_UNSHOWN_GUARD;
        delete process.env.MM_BOOSTED_GUARD_TRACE;
        desktop = [process.env.XDG_CURRENT_DESKTOP, process.env.XDG_SESSION_DESKTOP];
        process.env.XDG_CURRENT_DESKTOP = 'labwc:wlroots';
        delete process.env.XDG_SESSION_DESKTOP;
        win = makeWindow();

        // No window of the application has the focus, unless a test says otherwise
        BrowserWindow.getFocusedWindow.mockReturnValue(null);
        probes = () => win.webContents.executeJavaScript.mock.calls.length;
    });
    afterEach(() => {
        win.state.destroyed = true;
        win.emit('closed');
        jest.clearAllTimers();
        jest.useRealTimers();
        delete process.env.MM_BOOSTED_NO_UNSHOWN_GUARD;
        delete process.env.MM_BOOSTED_UNSHOWN_GUARD;
        delete process.env.MM_BOOSTED_GUARD_TRACE;
        for (const [i, name] of ['XDG_CURRENT_DESKTOP', 'XDG_SESSION_DESKTOP'].entries()) {
            if (desktop[i] === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = desktop[i];
            }
        }
    });

    describe('switched off', () => {
        it.each(['ubuntu:GNOME', 'GNOME', 'KDE'])('registers nothing under %s, where the compositor tells its windows', async (name) => {
            process.env.XDG_CURRENT_DESKTOP = name;
            const guard = new UnshownGuard(win);
            expect(guard).toBeDefined();
            expect(win.on).not.toHaveBeenCalled();
            await pass(30000);
            expect(probes()).toBe(0);
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('works under GNOME when asked to with MM_BOOSTED_UNSHOWN_GUARD=1', () => {
            process.env.XDG_CURRENT_DESKTOP = 'ubuntu:GNOME';
            process.env.MM_BOOSTED_UNSHOWN_GUARD = '1';
            const guard = new UnshownGuard(win);
            expect(guard).toBeDefined();
            expect(win.on).toHaveBeenCalledTimes(6);
        });

        it('registers nothing with MM_BOOSTED_NO_UNSHOWN_GUARD=1', async () => {
            process.env.MM_BOOSTED_NO_UNSHOWN_GUARD = '1';
            const guard = new UnshownGuard(win);
            expect(guard).toBeDefined();
            expect(win.on).not.toHaveBeenCalled();

            win.emit('blur');
            await pass(30000);
            expect(probes()).toBe(0);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('registers blur, focus (twice), restore, show and closed otherwise, and plans a first look', () => {
            const guard = new UnshownGuard(win);
            expect(guard).toBeDefined();
            expect(win.on).toHaveBeenCalledTimes(6);
            expect(win.on.mock.calls.filter(([event]) => event === 'focus')).toHaveLength(2);
            expect(win.on).toHaveBeenCalledWith('blur', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('focus', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('restore', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('show', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('closed', expect.any(Function));
            expect(jest.getTimerCount()).toBe(1);
        });
    });

    describe('schedule', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it('looks at a window every 15 s from its creation, without any blur', async () => {
            await pass(14950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1); // 15 s
            expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('requestAnimationFrame'), true);

            await pass(14950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2); // 30 s

            await pass(14950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3); // 45 s
        });

        it('looks at the window 2 s and 5 s after a blur, then every 15 s', async () => {
            await pass(10000);
            expect(probes()).toBe(0);

            // The look that was planned 15 s after the creation gives way to the quick ones
            win.emit('blur');
            await pass(1950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1); // 2 s
            expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('requestAnimationFrame'), true);

            await pass(4950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2); // 2 s + 5 s

            await pass(14950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3); // + 15 s

            await pass(14950);
            expect(probes()).toBe(3);
            await pass(50);
            expect(probes()).toBe(4); // + 15 s

            await pass(15000);
            expect(probes()).toBe(5);
        });

        it('starts over at each blur', async () => {
            win.emit('blur');
            await pass(1500);
            win.emit('blur');
            await pass(1950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);
            await pass(5000);
            expect(probes()).toBe(2);

            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(3);
            await pass(5000);
            expect(probes()).toBe(4);
        });

        it('goes on at a focus, without starting over', async () => {
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            await pass(1000);
            win.state.focused = true;
            win.emit('focus');
            await pass(3950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2); // 5 s after the first look, whatever the focus

            await pass(14950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3);
        });

        it('goes on at a focus that comes before the first look', async () => {
            win.emit('blur');
            await pass(1000);
            win.state.focused = true;
            win.emit('focus');
            await pass(950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);
            await pass(5000);
            expect(probes()).toBe(2);
        });

        it.each(['focus', 'restore', 'show'])('does not start over at a %s of a window that was not settled', async (event) => {
            await pass(10000);
            win.emit(event);
            await pass(4950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1); // 15 s after the creation
            await pass(15000);
            expect(probes()).toBe(2);
        });

        it('stops at a close that comes before the first look', async () => {
            await pass(10000);
            win.state.destroyed = true;
            win.emit('closed');
            expect(jest.getTimerCount()).toBe(0);
            await pass(60000);
            expect(probes()).toBe(0);
        });

        it('stops at a close', async () => {
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            win.state.destroyed = true;
            win.emit('closed');
            expect(jest.getTimerCount()).toBe(0);
            await pass(60000);
            expect(probes()).toBe(1);
        });
    });

    describe('trace', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it('tells each look quietly', async () => {
            answers('frame', 'hidden');
            win.emit('blur');
            await pass(2000);
            expect(log.silly).toHaveBeenCalledTimes(1);
            expect(log.silly).toHaveBeenLastCalledWith('looked at a window', {title: 'A window', answer: 'frame'});

            await pass(5000);
            expect(log.silly).toHaveBeenCalledTimes(2);
            expect(log.silly).toHaveBeenLastCalledWith('looked at a window', {title: 'A window', answer: 'hidden'});
            expect(log.info).not.toHaveBeenCalled();
        });

        it('tells each look aloud with MM_BOOSTED_GUARD_TRACE', async () => {
            process.env.MM_BOOSTED_GUARD_TRACE = '1';
            answers('frame', 'none', 'frame');
            win.emit('blur');
            await pass(2000);
            expect(log.info).toHaveBeenCalledTimes(1);
            expect(log.info).toHaveBeenLastCalledWith('looked at a window', {title: 'A window', answer: 'frame'});

            await pass(5000);
            expect(log.info).toHaveBeenCalledTimes(2);
            expect(log.info).toHaveBeenLastCalledWith('looked at a window', {title: 'A window', answer: 'none'});

            // The confirmation is told as well
            await pass(2000);
            expect(log.info).toHaveBeenCalledTimes(3);
            expect(log.info).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'frame'});
            expect(log.silly).not.toHaveBeenCalled();
        });

        it('tells the confirmation with its answer', async () => {
            answers('none', 'hidden');
            win.emit('blur');
            await pass(2000);
            expect(log.silly).toHaveBeenCalledTimes(1);
            expect(log.silly).toHaveBeenLastCalledWith('looked at a window', {title: 'A window', answer: 'none'});

            await pass(1950);
            expect(log.silly).toHaveBeenCalledTimes(1);
            await pass(50);
            expect(log.silly).toHaveBeenCalledTimes(2);
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'hidden'});
            expect(log.info).not.toHaveBeenCalled();
        });

        it('tells a confirmation that never came as unknown', async () => {
            win.webContents.executeJavaScript.mockResolvedValueOnce('none').mockReturnValueOnce(new Promise(() => {}));
            win.emit('blur');
            await pass(4000 + 3950);
            expect(log.silly).toHaveBeenCalledTimes(1);
            await pass(50);
            expect(log.silly).toHaveBeenCalledTimes(2);
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'unknown'});
        });

        it.each([
            ['minimised', 'minimized', true],
            ['hidden', 'visible', false],
            ['loading', 'loading', true],
        ])('tells that a window that is %s meanwhile was not asked again', async (_, key, value) => {
            answers('none', 'none');
            win.emit('blur');
            await pass(2000);
            expect(log.silly).toHaveBeenCalledTimes(1);

            win.state[key] = value;
            await pass(2000);
            expect(probes()).toBe(1);
            expect(log.silly).toHaveBeenCalledTimes(2);
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'not asked'});
            expect(log.info).not.toHaveBeenCalled();
        });

        it('tells the confirmation that settles a window, then the settling aloud', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(log.silly).toHaveBeenCalledTimes(2);
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'none'});
            expect(log.info).toHaveBeenCalledTimes(1);
            expect(log.info).toHaveBeenCalledWith(expect.stringContaining('mapped again and minimised'), {title: 'A window'});
        });

        it('tells an answer that never came as unknown', async () => {
            win.webContents.executeJavaScript.mockReturnValueOnce(new Promise(() => {}));
            win.emit('blur');
            await pass(2000 + 3950);
            expect(log.silly).not.toHaveBeenCalled();
            await pass(50);
            expect(log.silly).toHaveBeenCalledWith('looked at a window', {title: 'A window', answer: 'unknown'});
        });

        it('tells nothing of a window that is not looked at', async () => {
            win.state.minimized = true;
            await pass(60000);
            expect(log.silly).not.toHaveBeenCalled();
            expect(log.info).not.toHaveBeenCalled();
        });
    });

    describe('answers that leave the window alone', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it.each(['frame', 'hidden', 'unknown'])('leaves a window that answers %s alone and looks again later', async (answer) => {
            win.webContents.executeJavaScript.mockResolvedValue(answer);
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            // No confirmation is asked for
            await pass(4950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2);
            await pass(15000);
            expect(probes()).toBe(3);

            expect(win.hide).not.toHaveBeenCalled();
            expect(win.showInactive).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('leaves alone a window that answers none once, then frame on the confirmation', async () => {
            answers('none', 'frame');
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            // The confirmation comes 2 s after the first answer
            await pass(1950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2);

            await pass(1000);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.showInactive).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();

            // And it is looked at again, 5 s after the confirmation
            await pass(3950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3);
        });

        it.each([
            ['minimised', 'minimized', true],
            ['hidden', 'visible', false],
            ['loading', 'loading', true],
        ])('does not ask for a confirmation from a window that is %s meanwhile', async (_, key, value) => {
            answers('none', 'none');
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            win.state[key] = value;
            await pass(2000);
            expect(probes()).toBe(1);
            await pass(4950);
            expect(probes()).toBe(1);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('leaves alone a window that was minimised while the confirmation was awaited', async () => {
            answers('none');
            let confirm;
            win.emit('blur');
            await pass(2000);
            win.webContents.executeJavaScript.mockReturnValueOnce(new Promise((resolve) => {
                confirm = resolve;
            }));
            await pass(2000);
            expect(probes()).toBe(2);

            win.state.minimized = true;
            confirm('none');
            await pass(1000);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.showInactive).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('counts a probe that rejects as unknown', async () => {
            win.webContents.executeJavaScript.mockRejectedValue(new Error('gone'));
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            // No confirmation, and the next look at the usual time
            await pass(4950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('counts a confirmation that rejects as unknown', async () => {
            win.webContents.executeJavaScript.mockResolvedValueOnce('none').mockRejectedValueOnce(new Error('gone'));
            win.emit('blur');
            await pass(4000);
            expect(probes()).toBe(2);
            await pass(5000);
            expect(probes()).toBe(3);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('counts a probe that never answers as unknown after 4 s', async () => {
            win.webContents.executeJavaScript.mockReturnValueOnce(new Promise(() => {}));
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            // Given up at 2 s + 4 s; the next look is 5 s later and not before
            await pass(4000 + 4950);
            expect(probes()).toBe(1);
            await pass(50);
            expect(probes()).toBe(2);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it('counts a confirmation that never answers as unknown after 4 s', async () => {
            win.webContents.executeJavaScript.mockResolvedValueOnce('none').mockReturnValueOnce(new Promise(() => {}));
            win.emit('blur');
            await pass(4000);
            expect(probes()).toBe(2);

            await pass(4000 + 4950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });
    });

    describe('settling', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it('maps again and minimises a window that answers none twice', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);
            expect(win.hide).not.toHaveBeenCalled();

            await pass(2000);
            expect(probes()).toBe(2);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(win.showInactive).toHaveBeenCalledTimes(1);
            expect(win.hide.mock.invocationCallOrder[0]).toBeLessThan(win.showInactive.mock.invocationCallOrder[0]);
            expect(win.minimize).not.toHaveBeenCalled();

            await pass(100);
            expect(win.minimize).not.toHaveBeenCalled();
            await pass(50);
            expect(win.minimize).toHaveBeenCalledTimes(1);
            expect(win.showInactive.mock.invocationCallOrder[0]).toBeLessThan(win.minimize.mock.invocationCallOrder[0]);

            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(2);
            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(3);

            win.state.minimized = true;
            await pass(3000);
            expect(win.minimize).toHaveBeenCalledTimes(3);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(win.showInactive).toHaveBeenCalledTimes(1);
        });

        it('settles a window that never said it lost the focus, while no window has it', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            await pass(15000);
            expect(probes()).toBe(1);
            expect(win.hide).not.toHaveBeenCalled();

            await pass(2000);
            expect(probes()).toBe(2);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(win.showInactive).toHaveBeenCalledTimes(1);
            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['another window', () => ({})],
            ['the window itself', () => win],
        ])('does not settle a window when %s gets the focus between the look and its confirmation', async (_, focused) => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            BrowserWindow.getFocusedWindow.mockReturnValue(focused());
            await pass(2000);
            expect(probes()).toBe(1); // the confirmation is not even asked for
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'not asked'});
            await pass(3000);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.showInactive).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();

            // It is still watched, and settled once no window has the focus any more
            expect(jest.getTimerCount()).toBe(1);
            BrowserWindow.getFocusedWindow.mockReturnValue(null);
            await pass(2000);
            expect(probes()).toBe(2); // 5 s after the look that was not confirmed
            await pass(2000);
            expect(probes()).toBe(3);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it('does not settle a window when another gets the focus between the confirmation and the settle', async () => {
            answers('none');
            let confirm;
            win.emit('blur');
            await pass(2000);
            win.webContents.executeJavaScript.mockReturnValueOnce(new Promise((resolve) => {
                confirm = resolve;
            }));
            await pass(2000);
            expect(probes()).toBe(2);

            BrowserWindow.getFocusedWindow.mockReturnValue({});
            confirm('none');
            await pass(1000);
            expect(log.silly).toHaveBeenLastCalledWith('looked again', {title: 'A window', answer: 'none'});
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.showInactive).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
            expect(log.info).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1); // watched still
        });

        it('asks for the minimise at most 10 times', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            await pass(1500);
            expect(win.minimize).toHaveBeenCalledTimes(10);
            await pass(10000);
            expect(win.minimize).toHaveBeenCalledTimes(10);
        });

        it('keeps asking for the minimise even if the window reports the focus meanwhile', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            // A compositor may give the focus to a window that is mapped
            win.state.focused = true;
            win.emit('focus');
            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(1);
            await pass(300);
            expect(win.minimize).toHaveBeenCalledTimes(3);

            win.state.minimized = true;
            await pass(1500);
            expect(win.minimize).toHaveBeenCalledTimes(3);
        });

        it('stops asking for the minimise when the window is destroyed', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(1);

            win.state.destroyed = true;
            win.emit('closed');
            await pass(3000);
            expect(win.minimize).toHaveBeenCalledTimes(1);

            // And it is not watched again when the 3 s are over
            expect(jest.getTimerCount()).toBe(0);
            await pass(60000);
            expect(probes()).toBe(2);
        });

        it('plans nothing after settling', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            win.state.minimized = true;
            await pass(3000);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('does not watch again a window that is minimised when the 3 s are over', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(1);

            await pass(2850);
            expect(jest.getTimerCount()).toBe(0);

            // Even shown again it would not be looked at, as long as it does not say so
            win.state.minimized = false;
            await pass(120000);
            expect(probes()).toBe(2);
            expect(win.minimize).toHaveBeenCalledTimes(1);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it('watches again, every 15 s, a window that is not minimised when the 3 s are over', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(probes()).toBe(2);

            // The minimise is never reported here
            await pass(2950);
            expect(jest.getTimerCount()).toBe(1); // the end of the 3 s
            await pass(50);
            expect(jest.getTimerCount()).toBe(1); // the next look
            expect(win.minimize).toHaveBeenCalledTimes(10);

            await pass(14950);
            expect(probes()).toBe(2); // no quick looks
            await pass(50);
            expect(probes()).toBe(3);
            await pass(14950);
            expect(probes()).toBe(3);
            await pass(50);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it('watches again a window that was minimised, then brought back unnoticed during the 3 s', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 1000);
            expect(win.minimize).toHaveBeenCalledTimes(1);

            // Its events are taken for the guard's own doing
            win.state.minimized = false;
            win.emit('restore');
            win.emit('show');
            win.emit('focus');
            await pass(2000);
            expect(jest.getTimerCount()).toBe(1);
            expect(win.minimize).toHaveBeenCalledTimes(1); // and it is not minimised again

            await pass(14950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3); // 15 s after the end of the 3 s
        });

        it('settles again a window that is watched again and found unshown once more', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(win.minimize).toHaveBeenCalledTimes(10);

            minimises();
            answers('none', 'none');
            await pass(15000);
            expect(probes()).toBe(3);
            expect(win.hide).toHaveBeenCalledTimes(1);
            await pass(2000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);

            await pass(150);
            expect(win.minimize).toHaveBeenCalledTimes(11);
            await pass(2850);
            expect(jest.getTimerCount()).toBe(0); // minimised this time: left alone
        });

        it.each(['focus', 'restore', 'show'])('looks again every 15 s after a %s of a settled window', async (event) => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(probes()).toBe(2);

            await pass(60000);
            expect(probes()).toBe(2);
            expect(jest.getTimerCount()).toBe(0);

            win.state.minimized = false;
            win.emit(event);
            await pass(14950);
            expect(probes()).toBe(2); // no quick looks
            await pass(50);
            expect(probes()).toBe(3);
            await pass(14950);
            expect(probes()).toBe(3);
            await pass(50);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it('plans one look only when a settled window says that it is restored, shown and focused', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(jest.getTimerCount()).toBe(0);

            win.state.minimized = false;
            win.emit('restore');
            win.emit('show');
            await pass(1000);
            win.emit('focus');
            expect(jest.getTimerCount()).toBe(1);
            await pass(13950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3); // 15 s after the first of them
        });

        it('settles again a window that came back and is found unshown once more', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            answers('none', 'none');
            win.state.minimized = false;
            win.emit('restore');
            await pass(15000 + 2000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);
        });

        it.each(['blur', 'focus', 'restore', 'show'])('takes no notice of a %s during the 3 s after its own mapping', async (event) => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            win.emit(event);
            await pass(2900);
            win.emit(event);
            await pass(100);
            expect(jest.getTimerCount()).toBe(0);

            // Had the event been noticed, the window would be looked at once it is back
            win.state.minimized = false;
            await pass(120000);
            expect(probes()).toBe(2);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['blur', 2000],
            ['focus', 15000],
            ['restore', 15000],
            ['show', 15000],
        ])('takes notice of a %s again once these 3 s are over', async (event, after) => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(probes()).toBe(2);
            expect(jest.getTimerCount()).toBe(0);

            win.state.minimized = false;
            win.emit(event);
            await pass(after - 50);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3);
        });

        it('does not probe again after settling, until the next blur', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(probes()).toBe(2);

            // Shown again without a word: the window is in question but for being settled
            win.state.minimized = false;
            await pass(120000);
            expect(probes()).toBe(2);
            expect(win.hide).toHaveBeenCalledTimes(1);

            win.emit('blur');
            await pass(1950);
            expect(probes()).toBe(2);
            await pass(50);
            expect(probes()).toBe(3);
        });

        it('settles a window again when it is found unshown after another blur', async () => {
            minimises();
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            answers('none', 'none');
            win.state.minimized = false;
            win.emit('blur');
            await pass(4000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);
        });
    });

    describe('giving up', () => {
        const WARNING = 'a window could not be settled; left as it is';

        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        // A window that is never drawn and never reports the minimise it is asked for: settled
        // 4 s after the blur, watched again 3 s later, settled 17 s after that, given up 3 s later
        const givenUp = async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000);
            await pass(15000 + 2000 + 3000);
        };

        it('settles a window that never reports the minimise twice in a row, then leaves it alone', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            // Not minimised when the 3 s are over: watched again, as before
            await pass(3000);
            expect(log.warn).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1);

            await pass(15000 + 2000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);
            expect(win.minimize).toHaveBeenCalledTimes(10);

            // Not minimised the second time either: nothing is planned any more
            await pass(2950);
            expect(log.warn).not.toHaveBeenCalled();
            await pass(50);
            expect(log.warn).toHaveBeenCalledTimes(1);
            expect(log.warn).toHaveBeenCalledWith(WARNING, {title: 'A window'});
            expect(win.minimize).toHaveBeenCalledTimes(20);
            expect(jest.getTimerCount()).toBe(0);

            await pass(300000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);
            expect(win.minimize).toHaveBeenCalledTimes(20);
            expect(log.warn).toHaveBeenCalledTimes(1);
        });

        it('watches and settles the window again, twice, after a focus', async () => {
            await givenUp();
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(log.warn).toHaveBeenCalledTimes(1);

            win.emit('focus');
            expect(jest.getTimerCount()).toBe(1);
            await pass(14950);
            expect(probes()).toBe(4); // no quick looks
            await pass(50);
            expect(probes()).toBe(5);
            await pass(2000);
            expect(win.hide).toHaveBeenCalledTimes(3);

            // The count started over: this one is the first again, and the window is watched again
            await pass(3000);
            expect(log.warn).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(1);

            await pass(15000 + 2000);
            expect(win.hide).toHaveBeenCalledTimes(4);
            await pass(3000);
            expect(log.warn).toHaveBeenCalledTimes(2);
            expect(jest.getTimerCount()).toBe(0);

            await pass(120000);
            expect(win.hide).toHaveBeenCalledTimes(4);
            expect(win.showInactive).toHaveBeenCalledTimes(4);
        });

        it.each(['restore', 'show', 'blur'])('leaves the window alone after a %s without focus: no probe, no mapping again', async (event) => {
            await givenUp();
            expect(win.hide).toHaveBeenCalledTimes(2);
            const asked = probes();

            // The event un-settles it and the looks start over, but a window that could not be
            // settled is not in question until it has been used again
            win.emit(event);
            expect(jest.getTimerCount()).toBe(1);
            await pass(120000);
            expect(probes()).toBe(asked);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(log.warn).toHaveBeenCalledTimes(1);
        });

        it('does not start the count over at a focus that comes during the 3 s', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000);
            await pass(15000 + 2000);
            expect(win.hide).toHaveBeenCalledTimes(2);

            // A compositor may give the focus to a window that is mapped
            await pass(1000);
            win.emit('focus');
            await pass(2000);
            expect(log.warn).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(0);
            await pass(120000);
            expect(win.hide).toHaveBeenCalledTimes(2);
        });

        it('starts the count over at a focus between two settles', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            // Watched already: the focus changes nothing to the looks
            await pass(1000);
            win.emit('focus');
            await pass(14000 + 2000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(log.warn).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1);

            await pass(15000 + 2000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(3);
            expect(log.warn).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('never gives up on a window that reports the minimise, however often it comes back', async () => {
            minimises();
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(1);

            for (let i = 2; i <= 6; i++) {
                expect(jest.getTimerCount()).toBe(0);
                win.state.minimized = false;
                win.emit('restore'); // without the focus
                await pass(15000 + 2000 + 3000); // eslint-disable-line no-await-in-loop
                expect(win.hide).toHaveBeenCalledTimes(i);
                expect(win.showInactive).toHaveBeenCalledTimes(i);
            }
            expect(log.warn).not.toHaveBeenCalled();
        });

        it('starts the count over when a settle leaves the window minimised: fail, success, fail is not given up', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000); // the first settle fails
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(1);

            minimises();
            await pass(15000 + 2000 + 3000); // the second leaves the window minimised
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(log.warn).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(0);

            // Brought back without the focus, and the minimise is not reported any more
            win.minimize.mockImplementation(() => {});
            win.state.minimized = false;
            win.emit('restore');
            await pass(15000 + 2000 + 3000); // the third fails: the first in a row again
            expect(win.hide).toHaveBeenCalledTimes(3);
            expect(log.warn).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1);

            // Only a second failure in a row is given up
            await pass(15000 + 2000 + 3000);
            expect(win.hide).toHaveBeenCalledTimes(4);
            expect(log.warn).toHaveBeenCalledTimes(1);
            expect(log.warn).toHaveBeenCalledWith(WARNING, {title: 'A window'});
            expect(jest.getTimerCount()).toBe(0);
        });

        it('does not warn about a window that is destroyed during the 3 s', async () => {
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(4000 + 3000);
            await pass(15000 + 2000);
            expect(win.hide).toHaveBeenCalledTimes(2);

            win.state.destroyed = true;
            win.emit('closed');
            await pass(60000);
            expect(log.warn).not.toHaveBeenCalled();
        });
    });

    describe('windows that are not in question', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it.each([
            ['minimised', 'minimized', true],
            ['hidden', 'visible', false],
            ['destroyed', 'destroyed', true],
            ['loading', 'loading', true],
        ])('does not probe a window that is %s', async (_, key, value) => {
            win.state[key] = value;
            win.emit('blur');
            await pass(60000);
            expect(probes()).toBe(0);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it.each([
            ['minimised', 'minimized', true],
            ['hidden', 'visible', false],
            ['loading', 'loading', true],
        ])('does not probe a window that is %s and never lost the focus', async (_, key, value) => {
            win.state.focused = true;
            win.state[key] = value;
            await pass(60000);
            expect(probes()).toBe(0);
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
        });

        it.each([
            ['another window', () => ({})],
            ['the window itself', () => win],
        ])('does not probe at all while %s has the focus, and probes at the next look once none has', async (_, focused) => {
            BrowserWindow.getFocusedWindow.mockReturnValue(focused());
            win.webContents.executeJavaScript.mockResolvedValue('none');
            win.emit('blur');
            await pass(2000 + 5000 + 15000 + 15000);
            expect(BrowserWindow.getFocusedWindow).toHaveBeenCalled();
            expect(probes()).toBe(0);
            expect(log.silly).not.toHaveBeenCalled();
            expect(win.hide).not.toHaveBeenCalled();
            expect(win.minimize).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1); // looked at again later all the same

            BrowserWindow.getFocusedWindow.mockReturnValue(null);
            await pass(14950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);

            // And the window is settled as any other
            await pass(2000);
            expect(probes()).toBe(2);
            expect(win.hide).toHaveBeenCalledTimes(1);
        });

        it('asks the application which window has the focus, not the window itself', async () => {
            win.state.focused = true;
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);
            await pass(5000);
            expect(probes()).toBe(2);
            expect(win.isFocused).not.toHaveBeenCalled();
            expect(BrowserWindow.getFocusedWindow).toHaveBeenCalledTimes(2);
        });

        it('does not probe a window whose page is destroyed', async () => {
            win.webContents.isDestroyed.mockReturnValue(true);
            win.emit('blur');
            await pass(60000);
            expect(probes()).toBe(0);
        });

        it('looks again later at a window that is loading', async () => {
            win.state.loading = true;
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(0);

            win.state.loading = false;
            await pass(4950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);
        });

        it('looks again later at a window that is minimised, should it come back without the focus', async () => {
            win.state.minimized = true;
            win.emit('blur');
            await pass(2000 + 5000);
            expect(probes()).toBe(0);

            win.state.minimized = false;
            await pass(15000);
            expect(probes()).toBe(1);
        });

        it.each([
            ['minimised', 'minimized', true, false],
            ['hidden', 'visible', false, true],
            ['loading', 'loading', true, false],
        ])('looks every 15 s at a window that is %s, and probes it once it is back', async (_, key, value, back) => {
            win.state[key] = value;
            win.emit('blur');
            await pass(2000 + 5000 + 15000);
            expect(probes()).toBe(0);
            expect(jest.getTimerCount()).toBe(1);

            win.state[key] = back;
            await pass(14950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);
            await pass(15000);
            expect(probes()).toBe(2);
        });

        it.each([
            ['minimised', 'minimized', true, false],
            ['hidden', 'visible', false, true],
            ['loading', 'loading', true, false],
        ])('does the same for a window that is %s and never lost the focus', async (_, key, value, back) => {
            win.state[key] = value;
            await pass(30000);
            expect(probes()).toBe(0);

            win.state[key] = back;
            await pass(14950);
            expect(probes()).toBe(0);
            await pass(50);
            expect(probes()).toBe(1);
        });
    });
});
