// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EventEmitter} from 'events';

import {UnshownGuard} from 'app/windows/unshownGuard';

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

    beforeEach(() => {
        jest.useFakeTimers();
        delete process.env.MM_BOOSTED_NO_UNSHOWN_GUARD;
        win = makeWindow();
        probes = () => win.webContents.executeJavaScript.mock.calls.length;
    });
    afterEach(() => {
        win.state.destroyed = true;
        win.emit('closed');
        jest.clearAllTimers();
        jest.useRealTimers();
        delete process.env.MM_BOOSTED_NO_UNSHOWN_GUARD;
    });

    describe('switched off', () => {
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

        it('registers blur, focus and closed otherwise', () => {
            const guard = new UnshownGuard(win);
            expect(guard).toBeDefined();
            expect(win.on).toHaveBeenCalledTimes(3);
            expect(win.on).toHaveBeenCalledWith('blur', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('focus', expect.any(Function));
            expect(win.on).toHaveBeenCalledWith('closed', expect.any(Function));
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    describe('schedule', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it('looks at the window 2 s and 5 s after a blur, then every 15 s', async () => {
            await pass(10000);
            expect(probes()).toBe(0); // nothing before a blur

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

        it('stops at a focus', async () => {
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            win.state.focused = true;
            win.emit('focus');
            await pass(60000);
            expect(probes()).toBe(1);
        });

        it('stops at a focus that comes before the first look', async () => {
            win.emit('blur');
            await pass(1000);
            win.emit('focus');
            await pass(60000);
            expect(probes()).toBe(0);
        });

        it('stops at a close', async () => {
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            win.state.destroyed = true;
            win.emit('closed');
            await pass(60000);
            expect(probes()).toBe(1);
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

        it('does not ask for a confirmation from a window that got the focus meanwhile', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);

            win.state.focused = true;
            win.emit('focus');
            await pass(60000);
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
        });

        it('does not probe again after settling, until the next blur', async () => {
            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(win.hide).toHaveBeenCalledTimes(1);
            expect(probes()).toBe(2);

            // The minimise is never reported here: the window stays in question but for being settled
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
            answers('none', 'none');
            win.emit('blur');
            await pass(4000 + 1500);
            expect(win.hide).toHaveBeenCalledTimes(1);

            answers('none', 'none');
            win.emit('blur');
            await pass(4000);
            expect(probes()).toBe(4);
            expect(win.hide).toHaveBeenCalledTimes(2);
            expect(win.showInactive).toHaveBeenCalledTimes(2);
        });
    });

    describe('windows that are not in question', () => {
        beforeEach(() => {
            new UnshownGuard(win); // eslint-disable-line no-new
        });

        it.each([
            ['minimised', 'minimized', true],
            ['hidden', 'visible', false],
            ['focused', 'focused', true],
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
            ['hidden', 'visible', false, true],
            ['focused', 'focused', true, false],
        ])('gives up on a window that is %s until the next blur', async (_, key, value, back) => {
            win.state[key] = value;
            win.emit('blur');
            await pass(2000);

            win.state[key] = back;
            await pass(60000);
            expect(probes()).toBe(0);

            win.emit('blur');
            await pass(2000);
            expect(probes()).toBe(1);
        });
    });
});
