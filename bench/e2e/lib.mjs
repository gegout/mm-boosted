// Shared driver for the end-to-end campaign: one application session against the mock server
// through the relay, driven through the real UI over the debugging port.
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, sleep, median, quantile} from '../lib/util.mjs';
import {execFileSync} from 'node:child_process';
import {newProfile, launch, labwcEnv} from '../lib/app.mjs';
import {quit, SHELL} from '../lib/session.mjs';
import {sampleTree, totals, CpuAccumulator, CLK_TCK} from '../lib/proc.mjs';

export const LIST = {dms: 'boosted.html?view=dms', channels: 'boosted.html?view=channels'};
export const TITLE = {main: 'main', dms: 'Direct messages', channels: 'Channels'};
export {SHELL, sleep};

export function assert(cond, message) {
    if (!cond) {
        throw new Error(message);
    }
}

export function stats(values) {
    const v = values.filter((x) => Number.isFinite(x));
    if (!v.length) {
        return {n: 0};
    }
    return {n: v.length, median: Math.round(median(v)), p95: Math.round(quantile(v, 0.95)), min: Math.round(Math.min(...v)), max: Math.round(Math.max(...v))};
}

export class Session {
    constructor({fx, stub, proxy, variant = 'dev', mode = 'unpackaged-inspect', slot = 5, name = 'e2e'}) {
        Object.assign(this, {fx, stub, proxy, variant, mode, slot});
        this.runDir = path.join(BENCH_HOME, 'runs', name);
        this.serverOrigin = new URL(fx.url).origin;
        this.viewOf = {};
        this.primaryId = null;
    }

    // A brand-new, signed-out profile for the mock server.
    freshProfile() {
        // Anything still running on this run directory is a leftover of an interrupted run: it
        // would be counted in this run's measurements.
        // The same goes for an instance left by any other end-to-end run (a killed probe): its
        // windows sit in the same compositor and are counted with this run's windows.
        const runs = path.dirname(this.runDir) + path.sep;
        const leftover = (v) => v.startsWith(`XDG_CONFIG_HOME=${runs}`) && /^(e2e-|campaign-)/.test(v.slice(`XDG_CONFIG_HOME=${runs}`.length));
        for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d) && Number(d) !== process.pid)) {
            try {
                // (Chromium overwrites its environment block, so the command line is checked too:
                // only one end-to-end run at a time can hold the relay's port.)
                if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').some(leftover) || fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(this.proxy.arg)) {
                    process.kill(Number(pid), 'SIGKILL');
                }
            } catch { /* not ours, or gone */ }
        }
        newProfile(this.runDir, 'light');
        const dictionaries = path.join(BENCH_HOME, 'dictionaries');
        if (fs.existsSync(dictionaries)) {
            fs.cpSync(dictionaries, path.join(this.runDir, 'config/app/Dictionaries'), {recursive: true});
        }
    }

    isServer = (t) => t.url.startsWith(this.serverOrigin);

    async start() {
        this.t0 = Date.now();
        this.app = await launch({variant: this.variant, runDir: this.runDir, slot: this.slot, mode: this.mode, extraArgs: [this.proxy.arg], ...(process.env.BENCH_DISPLAY === 'desktop' ? {display: 'desktop'} : {})});
        this.cdp = await this.app.connect();
        this.node = this.app.inspectPort ? await this.app.inspector() : null;
        this.viewOf = {};
        this.primaryId = null;
        return this.app;
    }

    async stop() {
        if (this.app) {
            return quit(this.app).catch(() => null);
        }
        return null;
    }

    shell = (expr, o) => this.cdp.value(SHELL, expr, o);
    list = (kind, expr, o) => this.cdp.value(LIST[kind], expr, o);
    click = (where, selector) => this.cdp.value(where, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
    setInput = (where, selector, value) => this.cdp.value(where, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(String(value))}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true})); return true; })()`);

    async state() {
        return JSON.parse(await this.shell(`window.desktop.boosted.getState().then((r) => JSON.stringify(r.value))`));
    }

    async waitState(pred, what, timeoutMs = 60000) {
        const t0 = Date.now();
        for (;;) {
            const s = await this.state();
            if (pred(s)) {
                return s;
            }
            if (Date.now() - t0 > timeoutMs) {
                throw new Error(`timed out waiting for ${what}; analysis=${JSON.stringify(s.analysis)}`);
            }
            await sleep(300);
        }
    }

    async saveSettings(patch) {
        const r = JSON.parse(await this.shell(`(async () => { const s = (await window.desktop.boosted.getState()).value.settings; const next = {...s, ...${JSON.stringify(patch)}}; next.endpoints = next.endpoints.map(({hasKey, ...e}) => e); return JSON.stringify(await window.desktop.boosted.saveSettings(next)); })()`));
        assert(r.ok, 'saveSettings: ' + r.error);
        return r.value;
    }

    async serverTargets() {
        return (await this.cdp.targets()).filter((t) => t.type === 'page' && this.isServer(t));
    }

    // Types the credentials into the web app's own login page.
    async loginUI(username, password) {
        const m = this.isServer;
        await this.cdp.waitTarget(m, 60000);
        const r = await this.cdp.waitFor(m, `!!document.getElementById('input_loginId')`, {timeoutMs: 60000});
        assert(!r.timeout, 'the login page did not appear');
        await this.cdp.eval(m, `(() => { for (const id of ['input_loginId', 'input_password-input']) { const el = document.getElementById(id); el.focus(); el.select(); document.execCommand('delete'); } })()`);
        await this.cdp.eval(m, `document.getElementById('input_loginId').focus()`);
        await this.cdp.type(m, username);
        await this.cdp.eval(m, `document.getElementById('input_password-input').focus()`);
        await this.cdp.type(m, password);
        await this.cdp.eval(m, `document.getElementById('saveSetting').click()`);
    }

    async waitMain(timeoutMs = 60000) {
        const r = await this.cdp.waitFor(SHELL, `!!document.querySelector('#boosted-main')`, {timeoutMs});
        assert(!r.timeout, 'the main page did not appear');
        this.primaryId = (await this.serverTargets())[0]?.targetId ?? null;
        return r.t;
    }

    // Native windows as the main process sees them: one entry per top-level window of ours,
    // with its native id and whether it is visible, minimised or focused.
    async windows() {
        const r = await this.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).map((w) => ({id: w.id, title: w.getTitle(), shown: w.isVisible(), minimized: w.isMinimized(), focused: w.isFocused()}))`, 10000);
        assert(!r.error, 'main-process query failed: ' + r.error);
        return r.value.map((w) => {
            const kind = w.title.startsWith('Direct messages') ? 'dms' : w.title.startsWith('Channels') ? 'channels' : 'main';
            if (this.realCompositor) {
                // Wayland does not tell a window that it is minimised: ask the compositor.
                w.minimized = this.inCompositorState(kind, 'minimized');
                w.focused = this.inCompositorState(kind, 'focused');
            }
            // A window that knows it is minimised says it is not visible: it is still an open window.
            return {kind, windowId: w.id, state: w.minimized ? 'minimized' : 'normal', visible: w.shown && !w.minimized ? 'visible' : 'hidden', shown: w.shown || w.minimized, focused: w.focused};
        }).filter((w) => w.shown || w.kind !== 'main' || true);
    }

    // Only windows the user can see or has minimised count as open; a hidden Main does not.
    async openWindows() {
        return (await this.windows()).filter((w) => w.shown);
    }

    // The compositor's own view of the windows (labwc only): what a task bar would show and do.
    get realCompositor() {
        return process.env.BENCH_COMPOSITOR === 'labwc';
    }

    wl(...args) {
        const env = labwcEnv(this.app.slot);
        return execFileSync(path.join(BENCH_HOME, 'labwc/root/usr/bin/wlrctl'), args, {env: {...process.env, ...env}, encoding: 'utf8', timeout: 10000});
    }

    toplevels() {
        return this.wl('toplevel', 'list').split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(': ') + 2));
    }

    // Whether the compositor itself holds the window minimised.
    minimizedInCompositor(kind) {
        return this.inCompositorState(kind, 'minimized');
    }

    inCompositorState(kind, state) {
        const title = this.toplevels().find((t) => (kind === 'main' ? !t.startsWith('Direct messages') && !t.startsWith('Channels') : t.startsWith(TITLE[kind])));
        if (!title) {
            return false;
        }
        try {
            this.wl('toplevel', 'find', `title:${title}`, `state:${state}`);
            return true;
        } catch {
            return false;
        }
    }

    // Restores and activates a window the way a task bar does.
    activate(kind) {
        const title = this.toplevels().find((t) => (kind === 'main' ? !t.startsWith('Direct messages') && !t.startsWith('Channels') : t.startsWith(TITLE[kind])));
        assert(title, `${kind}: the compositor lists no such window`);
        this.wl('toplevel', 'focus', `title:${title}`);
    }

    // A click with the compositor's pointer (labwc only): real input, with the serial that a
    // window needs to ask for focus on another window. The pointer is steered by reading back
    // where the page sees it, so no knowledge of window positions is needed.
    async realClick(where, selector) {
        await this.cdp.eval(where, `window.__mm = null; if (!window.__mmOn) { window.__mmOn = true; addEventListener('mousemove', (e) => { window.__mm = [e.clientX, e.clientY]; }, true); }`);
        const target = JSON.parse(await this.cdp.value(where, `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return JSON.stringify(r ? [Math.round(r.x + (r.width / 2)), Math.round(r.y + (r.height / 2))] : null); })()`));
        assert(target, 'nothing to click: ' + selector);
        this.wl('pointer', 'move', '-5000', '-5000');
        this.wl('pointer', 'move', '150', '300'); // inside the main page and inside a list window's list
        for (let i = 0; i < 6; i++) {
            await sleep(150);
            const at = JSON.parse(await this.cdp.value(where, 'JSON.stringify(window.__mm)'));
            assert(at, 'the pointer is not over the page that holds ' + selector);
            if (Math.abs(at[0] - target[0]) <= 2 && Math.abs(at[1] - target[1]) <= 2) {
                this.wl('pointer', 'click');
                return true;
            }
            this.wl('pointer', 'move', String(target[0] - at[0]), String(target[1] - at[1]));
        }
        throw new Error('the pointer did not reach ' + selector);
    }

    async setWindowState(kind, state) {
        if (state !== 'closed' && this.realCompositor) {
            // As a user does it: through the compositor (title bar button, task bar).
            for (let attempt = 0; ; attempt++) { // a title can change between reading it and using it
                try {
                    if (state === 'normal') {
                        this.activate(kind);
                    } else {
                        const title = this.toplevels().find((t) => (kind === 'main' ? !t.startsWith('Direct messages') && !t.startsWith('Channels') : t.startsWith(TITLE[kind])));
                        assert(title, `${kind}: the compositor lists no such window`);
                        this.wl('toplevel', 'minimize', `title:${title}`);
                    }
                    break;
                } catch (e) {
                    if (attempt >= 8) {
                        throw new Error(`${kind} -> ${state}: ${String(e.message).split('\n')[0]} | ${this.toplevels().join(' ; ')}`);
                    }
                    await sleep(400);
                }
            }
            await sleep(300);
            return;
        }
        const title = kind === 'main' ? null : TITLE[kind];
        const pick = title ? `w.getTitle().startsWith('${title}')` : `!w.getTitle().startsWith('Direct messages') && !w.getTitle().startsWith('Channels')`;
        let r;
        for (let i = 0; i < 25; i++) { // a window that was just created gets its title when its page has loaded
            r = await this.node.eval(`(() => { const w = require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).find((w) => ${pick}); if (!w) return 'missing'; ${state === 'minimized' ? 'w.minimize()' : state === 'closed' ? 'w.close()' : 'w.restore(); w.show()'}; return 'ok'; })()`, 10000);
            if (r.value !== 'missing' || state === 'closed') {
                break;
            }
            await sleep(200);
        }
        assert(r.value === 'ok', `${kind}: ${r.error || r.value}`);
    }

    async visibleKinds() {
        return (await this.windows()).filter((w) => w.shown).map((w) => w.kind).sort();
    }

    // Which Mattermost page serves which window. The application keeps one page per list
    // window, and a background page only while no list window is open (or while Main borrows
    // one of the web app's dialogs), so pages come and go: each is marked from the main
    // process with the window it sits in ('dms', 'channels', or 'main' for the background
    // page), and found by that mark.
    async viewTagged(tag) {
        await this.node.eval(`(async () => { const {BrowserWindow, webContents} = require('electron'); const inList = new Map(); for (const w of BrowserWindow.getAllWindows()) { const t = w.getTitle(); const kind = t.startsWith('Direct messages') ? 'dms' : (t.startsWith('Channels') ? 'channels' : null); if (kind) { for (const c of w.contentView.children) { if (c.webContents && /^https?:/.test(c.webContents.getURL())) { inList.set(c.webContents.id, kind); } } } } await Promise.all(webContents.getAllWebContents().filter((w) => /^https?:/.test(w.getURL())).map((w) => Promise.race([w.executeJavaScript('window.__mmbKind = ' + JSON.stringify(inList.get(w.id) || 'main')), new Promise((r) => setTimeout(r, 1500))]).catch(() => null))); return [...inList.values()]; })()`, 10000);
        for (const t of await this.serverTargets()) {
            const v = await Promise.race([this.cdp.value((x) => x.targetId === t.targetId, 'window.__mmbKind').catch(() => null), sleep(1500).then(() => null)]);
            if (v === tag) {
                return t.targetId;
            }
        }
        return null;
    }

    async webView(kind) {
        const targets = await this.cdp.targets();
        if (this.viewOf[kind] && targets.some((t) => t.targetId === this.viewOf[kind])) {
            return (t) => t.targetId === this.viewOf[kind];
        }
        for (let i = 0; i < 60; i++) {
            const id = await this.viewTagged(kind);
            if (id) {
                this.viewOf[kind] = id;
                return (t) => t.targetId === id;
            }
            await sleep(300);
        }
        throw new Error(`no Mattermost view found for the ${kind} window`);
    }

    // The background page (made again on demand when it had been given up).
    async mainView(timeoutMs = 25000) {
        const t0 = Date.now();
        for (;;) {
            const id = await this.viewTagged('main');
            if (id) {
                this.primaryId = id;
                return (t) => t.targetId === id;
            }
            assert(Date.now() - t0 < timeoutMs, 'the application has no background view');
            await sleep(300);
        }
    }

    // Clicks the button for a window and returns the time until that window and its Mattermost
    // view exist. Which page is which is worked out afterwards (webView), outside the time
    // returned: that is the harness's own business and takes it a few hundred milliseconds.
    async openFrom(from, to) {
        const where = from === 'main' ? SHELL : LIST[from];
        const hasView = `(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=${to}')); return Boolean(w && w.contentView.children.some((c) => c.webContents && /^https?:/.test(c.webContents.getURL()))); })()`;
        await this.cdp.waitFor(where, `!!document.getElementById('boosted-open-${to}')`, {timeoutMs: 15000});
        const t0 = Date.now();
        const r = await this.cdp.value(where, `(() => { const b = document.getElementById('boosted-open-${to}'); if (!b) return 'no button'; b.click(); return 'ok'; })()`);
        assert(r === 'ok', `window ${from} has no button for ${to}`);
        let ms = Date.now() - t0;
        if (to !== 'main') {
            assert(await this.cdp.waitTarget(LIST[to], 30000), `${to} window did not appear`);
            for (let i = 0; i < 1500; i++) {
                if ((await this.node.eval(hasView, 5000)).value) {
                    break;
                }
                await sleep(20);
            }
            ms = Date.now() - t0;
            await this.webView(to);
        }
        return ms;
    }

    async closeWindow(kind) {
        await this.setWindowState(kind, 'closed').catch(() => {});
        if (kind !== 'main') {
            delete this.viewOf[kind];
        }
        await sleep(1200);
    }

    async openEntry(kind, channelId, marker, timeoutMs = 30000) {
        const t0 = Date.now();
        // The list is drawn from a state broadcast: allow it one second to show a new entry.
        const shown = await this.cdp.waitFor(LIST[kind], `!!document.querySelector('.boosted-entry[data-channel-id="${channelId}"] .boosted-entry__open')`, {timeoutMs: 1000});
        this.listLagMs = Math.max(this.listLagMs || 0, Date.now() - t0);
        assert(!shown.timeout && await this.click(LIST[kind], `.boosted-entry[data-channel-id="${channelId}"] .boosted-entry__open`), `${kind}: entry ${channelId} is not in the list`);
        const view = await this.webView(kind);
        const r = await this.cdp.waitFor(view, marker ? `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes(${JSON.stringify(marker)}))` : `!!document.getElementById('post_textbox')`, {timeoutMs});
        assert(!r.timeout, `${kind}: the conversation did not open`);
        this.openedAt = Date.now();
        return {view, ms: Date.now() - t0};
    }

    // Types into the composer and presses Enter; delivery is confirmed on the server through the
    // account given in `as` (by default the sender), and the post id is returned.
    async sendIn(view, channelId, text, {as = 'me', retries = 4} = {}) {
        // The web application ignores Enter for a moment after a conversation is opened (the key
        // reaches the composer and is left unhandled: measured on 21 of 100 sends made 0.3 s
        // after opening). Nobody types a message that fast: start as a person would.
        const since = Date.now() - (this.openedAt || 0);
        if (since < 1000) {
            await sleep(1000 - since);
        }
        const t0 = Date.now();
        for (let attempt = 0; attempt < retries; attempt++) {
            await this.cdp.eval(view, `document.getElementById('post_textbox').focus()`);
            await this.cdp.type(view, text);
            await sleep(250);
            await this.cdp.eval(view, `(() => { if (!window.__keys) { window.__keys = []; window.addEventListener('keydown', (e) => { window.__keys.push([e.key, Date.now(), e.target?.id || e.target?.tagName, e.isTrusted]); window.__keys = window.__keys.slice(-4); setTimeout(() => window.__keys.length && window.__keys[window.__keys.length - 1].push(e.defaultPrevented), 0); }, true); } window.__keys.length = 0; })()`);
            await this.cdp.key(view, 'Enter', {code: 'Enter', vk: 13});
            for (let i = 0; i < 8; i++) {
                await sleep(250);
                const posts = await this.fx.api(as, 'GET', `/channels/${channelId}/posts?per_page=10`);
                const hit = Object.values(posts.posts).filter((p) => p.message === text);
                if (hit.length) {
                    return {id: hit[0].id, copies: hit.length, ms: Date.now() - t0, attempts: attempt + 1};
                }
            }
            // Why the message did not go: what the composer holds, and where the page is.
            (this.sendMisses ||= []).push(await this.cdp.value(view, `JSON.stringify({value: document.getElementById('post_textbox')?.value?.length ?? null, active: document.activeElement?.id || document.activeElement?.tagName, path: location.pathname.split('/').pop(), vis: document.visibilityState, focus: document.hasFocus(), keys: window.__keys, disabled: !!document.querySelector('[data-testid="SendMessageButton"]')?.disabled, err: document.querySelector('.post-error, .has-error')?.innerText?.slice(0, 60) || null, modal: !!document.querySelector('.modal.in, [role="dialog"]'), sugg: !!document.querySelector('.suggestion-list__content')})`).catch((e) => String(e.message)));
            await this.cdp.eval(view, `(() => { const t = document.getElementById('post_textbox'); t.focus(); t.select(); document.execCommand('delete'); })()`);
        }
        throw new Error('the message did not reach the server: ' + text.slice(0, 40));
    }

    async mainSection(id, panel = 'boosted') {
        if (id === 'dashboard') { // every visit starts as a first review
            await this.shell(`localStorage.removeItem('boosted-last-review')`);
        }
        assert(await this.click(SHELL, `#boosted-tab-${id}`), 'no tab ' + id);
        await sleep(300);
        if (id === 'settings') {
            assert(await this.click(SHELL, `#boosted-panel-${panel}`), 'no settings panel ' + panel);
            await sleep(400);
        }
    }

    // Process-tree CPU (percent of one logical core) and memory over a period.
    async measure(seconds, {every = 5} = {}) {
        const acc = new CpuAccumulator();
        const pss = [];
        const uss = [];
        let last;
        const first = sampleTree(this.app.pid, this.app.marker, {memory: false});
        acc.update(first);
        const t0 = Date.now();
        while (Date.now() - t0 < seconds * 1000) {
            await sleep(Math.min(every * 1000, (seconds * 1000) - (Date.now() - t0)));
            last = sampleTree(this.app.pid, this.app.marker, {memory: true});
            acc.update(last);
            const t = totals(last);
            pss.push(t.pss / 1024);
            uss.push(t.uss / 1024);
        }
        const wall = (Date.now() - t0) / 1000;
        const t = totals(last);
        const ticks = new Map(first.procs.map((p) => [p.pid, p.cpuTicks]));
        this.lastCpuByPid = Object.fromEntries(last.procs.map((p) => [p.pid, Math.round((((p.cpuTicks - (ticks.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100]));
        return {seconds: Math.round(wall), cpuPct: Math.round((acc.total / CLK_TCK / wall) * 10000) / 100, pssMiB: Math.round(median(pss)), ussMiB: Math.round(median(uss)), peakPssMiB: Math.round(Math.max(...pss)), processes: t.n, renderers: t.renderers, byRole: Object.fromEntries(Object.entries(t.byRole).map(([k, v]) => [k, {n: v.n, pssMiB: Math.round(v.pss / 1024)}]))};
    }

    // Memory by process, with what each renderer shows and how much JavaScript heap its pages use.
    async pages() {
        const r = await this.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getOSProcessId(), w.getType() + ' ' + w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').replace(/^file:.*\\//, '').slice(0, 60)])`, 10000);
        const names = {};
        for (const [pid, what] of r.value || []) {
            (names[pid] ||= []).push(what);
        }
        const heaps = {};
        for (const t of (await this.cdp.targets()).filter((x) => x.type === 'page')) {
            const key = t.url.replace(/^https?:\/\/[^/]+/, 'server').replace(/^file:.*\//, '').slice(0, 60);
            const v = await this.cdp.value(t, `JSON.stringify([performance.memory.usedJSHeapSize, document.getElementsByTagName('*').length])`).catch(() => null);
            if (v) {
                const [heap, nodes] = JSON.parse(v);
                (heaps[key] ||= []).push({heapMiB: Math.round(heap / 1048576), nodes});
            }
        }
        const procs = sampleTree(this.app.pid, this.app.marker, {memory: true}).procs.
            map((p) => ({role: p.role, cpuPct: this.lastCpuByPid?.[p.pid], pssMiB: Math.round(p.pss / 1024), what: (names[p.pid] || []).join(' | ')})).
            filter((p) => p.pssMiB >= 5).sort((a, b) => b.pssMiB - a.pssMiB);
        const main = await this.node.eval(`(() => { const m = process.memoryUsage(); return [m.heapUsed, m.external, m.arrayBuffers].map((n) => Math.round(n / 1048576)); })()`, 10000).catch(() => ({}));
        return {procs, heaps, mainHeapExternalBuffersMiB: main.value};
    }

    // The harness polls the application's own pages through the debugging interface, and every poll leaves garbage there (measured: 3000 state polls add about
    // 50 MiB to the main window's page). Collect it, so that memory checkpoints show the
    // application and not the instrument.
    async tidy() {
        const within = (p, ms = 15000) => Promise.race([p, sleep(ms).then(() => 'timeout')]);
        const slow = [];
        for (const t of (await this.cdp.targets()).filter((x) => x.type === 'page' && !this.isServer(x))) {
            const sid = await within(this.cdp.session(t.targetId).catch(() => null));
            if (sid && sid !== 'timeout') {
                if (await within(this.cdp.send('HeapProfiler.collectGarbage', {}, sid)) === 'timeout') {
                    slow.push(t.url.slice(-30));
                }
            }
        }
        return slow;
    }

    snapshot() {
        const t = totals(sampleTree(this.app.pid, this.app.marker, {memory: true}));
        return {pssMiB: Math.round(t.pss / 1024), ussMiB: Math.round(t.uss / 1024), processes: t.n, renderers: t.renderers};
    }
}
