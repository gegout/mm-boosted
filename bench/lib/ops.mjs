// User-level operations against the Mattermost web app inside a server view, each timed from
// the input event to the first frame after the visible result (measured inside the page).
import {sleep, now, sh, shTry, BENCH_HOME, readJSON} from './util.mjs';
import {serverTarget, SHELL} from './session.mjs';
import {secrets} from './app.mjs';

const HELPERS = `(() => {
  if (window.__b) return 'have';
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now()))));
  const waitCond = (fn, timeout = 20000) => new Promise((resolve) => {
    const t0 = performance.now(); let done = false; let obs; let iv;
    const finish = (v) => { if (done) return; done = true; obs && obs.disconnect(); clearInterval(iv); resolve(v); };
    const check = () => { let v = false; try { v = fn(); } catch (e) {} if (v) finish(true); else if (performance.now() - t0 > timeout) finish(false); };
    obs = new MutationObserver(check);
    obs.observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true});
    iv = setInterval(check, 40); check();
  });
  const b = window.__b = {results: {}, waitCond, raf2};
  b.posts = () => document.querySelectorAll('#postListContent [id^="post_"]');
  b.loading = () => !!document.querySelector('#post-list .loading-screen .loading__content:not(.hideAnimation)');
  b.ids = () => new Set([...b.posts()].map((p) => p.id));
  b.fresh = (prev) => { const ps = b.posts(); if (!ps.length) return false; for (const p of ps) { if (prev.has(p.id)) return false; } return true; };
  b.title = () => (document.getElementById('channelHeaderTitle')?.innerText || '').trim();
  b.center = (el) => { el.scrollIntoView({block: 'center', inline: 'nearest'}); const r = el.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height}; };
  // Arm a measurement: the next mouse/key press starts the clock; cond() ends it.
  b.arm = (name, cond, timeout, startOn) => {
    delete b.results[name];
    const types = startOn ? [startOn] : ['mousedown', 'keydown'];
    const onDown = (e) => {
      if (startOn === 'keydown' && e.key !== 'Enter') return;
      const t0 = e.timeStamp || performance.now();
      types.forEach((t) => document.removeEventListener(t, onDown, true));
      waitCond(cond, timeout).then(async (ok) => { const t1 = await raf2(); b.results[name] = {ok, ms: t1 - t0}; });
    };
    types.forEach((t) => document.addEventListener(t, onDown, true));
    return true;
  };
  b.result = (name, timeout = 30000) => new Promise((res) => {
    const t0 = performance.now();
    const iv = setInterval(() => {
      if (b.results[name]) { clearInterval(iv); res(b.results[name]); } else if (performance.now() - t0 > timeout) { clearInterval(iv); res({ok: false, timeout: true}); }
    }, 10);
  });
  b.armSwitch = (name, path) => {
    const prev = b.title(); const ids = b.ids();
    return b.arm(name, () => location.pathname === path && b.title() && b.title() !== prev && b.fresh(ids), 20000);
  };
  b.sidebarLink = (sel) => document.querySelector(sel);
  b.visibleSidebar = () => [...document.querySelectorAll('.SidebarChannel')].filter((e) => getComputedStyle(e).display !== 'none').map((e) => {
    const a = e.querySelector('a.SidebarLink'); if (!a) return null;
    const href = a.getAttribute('href') || '';
    return {href, id: a.id, unread: a.classList.contains('unread-title'), badge: Number(e.querySelector('.badge')?.innerText || 0)};
  }).filter(Boolean);
  // Frame pacing recorder for scroll smoothness.
  b.frames = {on: false, deltas: []};
  b.startFrames = () => { b.frames = {on: true, deltas: [], last: performance.now()}; const tick = (t) => { if (!b.frames.on) return; b.frames.deltas.push(t - b.frames.last); b.frames.last = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick); return true; };
  b.stopFrames = () => { b.frames.on = false; const d = b.frames.deltas.slice(1); return {n: d.length, max: Math.max(0, ...d), long50: d.filter((x) => x > 50).length, long100: d.filter((x) => x > 100).length, total: d.reduce((a, c) => a + c, 0)}; };
  return 'installed';
})()`;

export class Ops {
    constructor(app, server) {
        this.app = app;
        this.cdp = app.cdp;
        this.server = server;
        this.match = serverTarget(server);
        this.seq = 0;
    }

    async ev(expr, opts) {
        const r = await this.cdp.eval(this.match, expr, opts);
        if (r.error) {
            throw new Error('page eval failed: ' + String(r.error).slice(0, 300) + ' :: ' + expr.slice(0, 120));
        }
        return r.value;
    }

    async init() {
        await this.ev(HELPERS);
        return this;
    }

    path(target) {
        return target.dm ? `/${this.server.team}/messages/@${target.dm}` : `/${this.server.team}/channels/${target.name}`;
    }

    selector(target) {
        return target.dm ? `.SidebarChannel a[href$="/messages/@${target.dm}"]` : `#sidebarItem_${target.name}`;
    }

    async current() {
        return this.ev('location.pathname');
    }

    // Click a sidebar entry. Returns latency in ms, or null if we are already there.
    async switchSidebar(target) {
        await this.init();
        const p = this.path(target);
        if (await this.current() === p) {
            return null;
        }
        const name = 'sw' + (++this.seq);
        const pos = await this.ev(`(() => { const el = __b.sidebarLink(${JSON.stringify(this.selector(target))}); if (!el || getComputedStyle(el.closest('.SidebarChannel') || el).display === 'none') return null; return __b.center(el); })()`);
        if (!pos) {
            throw new Error('sidebar entry not visible: ' + JSON.stringify(target));
        }
        await sleep(60);
        await this.ev(`__b.armSwitch(${JSON.stringify(name)}, ${JSON.stringify(p)})`);
        await this.cdp.click(this.match, pos.x, pos.y);
        const r = await this.ev(`__b.result(${JSON.stringify(name)})`);
        if (!r.ok) {
            throw new Error('switch did not complete: ' + JSON.stringify(target));
        }
        return r.ms;
    }

    // Quick switcher (the "Find channel" box): how a user reaches a channel that is not in the sidebar.
    async quickSwitch(target) {
        await this.init();
        const p = this.path(target);
        if (await this.current() === p) {
            return null;
        }
        const name = 'qs' + (++this.seq);
        const pos = await this.ev(`__b.center(document.getElementById('SidebarChannelNavigatorButton'))`);
        await this.cdp.click(this.match, pos.x, pos.y);
        const input = await this.cdp.waitFor(this.match, `!!document.querySelector('#quickSwitchInput')`, {timeoutMs: 8000});
        if (input.timeout) {
            throw new Error('quick switcher did not open');
        }
        await this.ev(`document.querySelector('#quickSwitchInput').focus()`);
        await this.cdp.type(this.match, target.dm ? '@' + target.dm : target.name);
        const want = target.dm ? target.dm : target.name;
        const sug = await this.cdp.waitFor(this.match, `(() => { const s = document.querySelector('.suggestion-list__item.suggestion--selected, #suggestionList .suggestion--selected, [id^="switchChannel_"].suggestion--selected'); return !!s && s.innerText.toLowerCase().includes(${JSON.stringify(want.replace(/^bc-/, ''))}.toLowerCase().slice(0, 3)); })()`, {timeoutMs: 8000});
        if (sug.timeout) {
            throw new Error('quick switcher had no suggestion for ' + want);
        }
        await this.ev(`__b.arm(${JSON.stringify(name)}, (() => { const prev = __b.title(); const ids = __b.ids(); return () => location.pathname === ${JSON.stringify(p)} && __b.title() && __b.title() !== prev && __b.fresh(ids); })(), 20000, 'keydown')`);
        await this.cdp.key(this.match, 'Enter', {code: 'Enter', vk: 13});
        const r = await this.ev(`__b.result(${JSON.stringify(name)})`);
        if (!r.ok) {
            throw new Error('quick switch did not complete: ' + want);
        }
        return r.ms;
    }

    // Open the reply thread of a root post that has replies, then close it. Returns open latency.
    async openThread(index = 0) {
        await this.init();
        const name = 'th' + (++this.seq);
        const pos = await this.ev(`(() => {
            const btns = [...document.querySelectorAll('#postListContent [id^="post_"] button')].filter((x) => /\\d+ repl/.test(x.innerText));
            if (!btns.length) return null;
            const el = btns[${index} % btns.length];
            const p = __b.center(el); p.n = btns.length; return p; })()`);
        if (!pos) {
            throw new Error('no thread with replies in the current channel');
        }
        await sleep(80);
        await this.ev(`__b.arm(${JSON.stringify(name)}, () => document.querySelectorAll('#rhsContainer [id^="rhsPost_"], #sidebar-right [id^="rhsPost_"]').length > 1 && !document.querySelector('#sidebar-right .loading-screen, #rhsContainer .loading-screen'), 20000)`);
        await this.cdp.click(this.match, pos.x, pos.y);
        const r = await this.ev(`__b.result(${JSON.stringify(name)})`);
        if (!r.ok) {
            throw new Error('thread did not open');
        }
        const replies = await this.ev(`document.querySelectorAll('#rhsContainer [id^="rhsPost_"], #sidebar-right [id^="rhsPost_"]').length`);
        const close = await this.ev(`(() => { const c = document.querySelector('#rhsCloseButton, #sidebar-right button[aria-label="Close"], #sidebar-right .sidebar--right__close'); return c ? __b.center(c) : null; })()`);
        if (close) {
            await this.cdp.click(this.match, close.x, close.y);
            await this.cdp.waitFor(this.match, `!document.querySelector('#rhsContainer [id^="rhsPost_"], #sidebar-right [id^="rhsPost_"]')`, {timeoutMs: 5000});
        }
        return {ms: r.ms, replies};
    }

    // Type and send a message in the current channel; ends when the post is shown as delivered.
    async send(text) {
        await this.init();
        const name = 'sd' + (++this.seq);
        await this.ev(`document.getElementById('post_textbox').focus()`);
        await this.cdp.type(this.match, text);
        await this.cdp.waitFor(this.match, `(document.getElementById('post_textbox')?.value || '').includes(${JSON.stringify(text)})`, {timeoutMs: 5000});
        await sleep(250); // let the composer's state settle, as a human pause before Enter would
        // Occasionally a synthesized Enter is not accepted by the composer (the text stays in the
        // box and nothing is sent). That is a harness artefact, so the key is pressed again and
        // only the accepted press is timed; the number of retries is reported.
        let retries = 0;
        for (;;) {
            const nm = name + '_' + retries;
            await this.ev(`__b.arm(${JSON.stringify(nm)}, () => { const p = [...__b.posts()].reverse().find((x) => x.innerText.includes(${JSON.stringify(text)})); return !!p && !/pending|failed/.test(p.className) && !document.getElementById('post_textbox').value.includes(${JSON.stringify(text)}); }, 6000, 'keydown')`);
            await this.cdp.key(this.match, 'Enter', {code: 'Enter', vk: 13});
            const r = await this.ev(`__b.result(${JSON.stringify(nm)}, 8000)`);
            if (r.ok) {
                this.sendRetries = (this.sendRetries || 0) + retries;
                return r.ms;
            }
            const still = await this.ev(`document.getElementById('post_textbox').value.includes(${JSON.stringify(text)})`);
            if (!still || ++retries > 3) {
                throw new Error('message was not delivered: ' + text);
            }
            await this.ev(`document.getElementById('post_textbox').focus()`);
            await sleep(300);
        }
    }

    // Wheel-scroll up through history until older posts load. Returns load latency and frame pacing.
    async scrollHistory({steps = 12, delta = -900} = {}) {
        await this.init();
        const box = await this.ev(`(() => { const s = document.getElementById('postListScrollContainer'); const r = s.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: __b.posts().length, top: s.scrollTop}; })()`);
        const s = await this.cdp.sessionFor(this.match);
        await this.ev('__b.startFrames()');
        const t0 = now();
        for (let i = 0; i < steps; i++) {
            await this.cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: delta}, s);
            await sleep(60);
        }
        const more = await this.cdp.waitFor(this.match, `__b.posts().length > ${box.n} || document.getElementById('postListScrollContainer').scrollTop > 200`, {timeoutMs: 15000, pollMs: 20});
        await sleep(300);
        const frames = await this.ev('__b.stopFrames()');
        const after = await this.ev(`({n: __b.posts().length, imgs: document.querySelectorAll('#postListContent img').length, imgsLoaded: [...document.querySelectorAll('#postListContent img')].filter((i) => i.complete && i.naturalWidth > 0).length})`);
        return {ms: more.t - t0, loaded: !more.timeout, before: box.n, ...after, frames};
    }

    async visibleSidebar() {
        await this.init();
        return this.ev('__b.visibleSidebar()');
    }

    async hasPostWith(text) {
        await this.init();
        return this.ev(`[...__b.posts()].some((x) => x.innerText.includes(${JSON.stringify(text)}))`);
    }

    async visibility() {
        return {
            server: await this.cdp.value(this.match, `document.visibilityState + '/' + document.hasFocus()`),
            shell: await this.cdp.value(SHELL, `document.visibilityState + '/' + document.hasFocus()`),
        };
    }
}

// ---- server-side helpers (run inside the container) -------------------------
export function mmfx(container, args, user) {
    const env = user ? ['--env', `BENCH_PW=${secrets().users[user]}`] : [];
    const r = shTry('lxc', ['exec', container, ...env, '--', 'python3', '/root/mmfx.py', ...args], {timeout: 3600000});
    if (r.code !== 0) {
        throw new Error('mmfx failed: ' + r.err.slice(-400));
    }
    return JSON.parse(r.out.trim().split('\n').pop());
}

// Long-running variant (traffic generation). `lxc exec` occasionally fails right at the start
// with no output; such an early failure is retried, a late one is reported.
export async function mmfxAsync(container, args, user) {
    const {execFile} = await import('node:child_process');
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
        const t0 = now();
        const r = await new Promise((resolve) => {
            execFile('lxc', ['exec', container, '--env', `BENCH_PW=${secrets().users[user]}`, '--', 'python3', '/root/mmfx.py', ...args], {maxBuffer: 64 * 1024 * 1024, timeout: 3 * 3600000}, (err, out, stderr) => resolve({err, out, stderr}));
        });
        if (!r.err) {
            return JSON.parse(r.out.trim().split('\n').pop());
        }
        last = `mmfx failed after ${Math.round((now() - t0) / 1000)} s: ${String(r.stderr).slice(-300) || r.err.message}`;
        if (now() - t0 > 20000) {
            break;
        }
        await sleep(2000);
    }
    throw new Error(last);
}

export async function waitServer(url, timeoutMs = 120000) {
    const t0 = now();
    for (;;) {
        try {
            const r = await fetch(new URL('/api/v4/system/ping', url), {signal: AbortSignal.timeout(2000)});
            if (r.ok) {
                return now() - t0;
            }
        } catch { /* not yet */ }
        if (now() - t0 > timeoutMs) {
            throw new Error('server did not come back: ' + url);
        }
        await sleep(500);
    }
}

// The lxc client occasionally hangs without starting an operation; bound every call and retry.
export function lxc(args, {timeoutMs = 120000, retries = 3} = {}) {
    let last;
    for (let i = 0; i < retries; i++) {
        last = shTry('lxc', args, {timeout: timeoutMs});
        if (last.code === 0) {
            return last.out;
        }
    }
    throw new Error(`lxc ${args.join(' ')} failed: ${String(last.err).slice(-200)}`);
}

// Roll a mock server back to a named fixture snapshot so every session starts from the same data.
export async function restoreServer(container, snapshot, url) {
    const t0 = now();
    lxc(['restore', container, snapshot]);
    // `lxc restore` restarts a running instance by itself; start it only if it stayed down.
    await sleep(1500);
    if (shTry('lxc', ['list', container, '-c', 's', '--format', 'csv'], {timeout: 30000}).out.trim() !== 'RUNNING') {
        shTry('lxc', ['start', container], {timeout: 60000});
    }
    await waitServer(url);
    await sleep(3000);
    return now() - t0;
}

// Exact byte counters of the host side of the container's network link. Harness calls run inside
// the container over localhost, so this is the desktop app's traffic (rx = sent by the container).
const vethCache = new Map();
export function linkBytes(container) {
    if (!vethCache.has(container)) {
        const m = /Host interface:\s+(\S+)/.exec(shTry('lxc', ['info', container]).out);
        vethCache.set(container, m ? m[1] : null);
    }
    const veth = vethCache.get(container);
    if (!veth) {
        return null;
    }
    const rd = (f) => Number(shTry('cat', [`/sys/class/net/${veth}/statistics/${f}`]).out.trim());
    return {fromServer: rd('rx_bytes'), toServer: rd('tx_bytes'), fromServerPkts: rd('rx_packets'), toServerPkts: rd('tx_packets')};
}
