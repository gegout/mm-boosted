// App-session helpers shared by every scenario: login, readiness milestones, clean quit.
import path from 'node:path';
import {sleep, now} from './util.mjs';
import {FIXTURES, secrets, newProfile, cloneProfile, launch, goldenDir} from './app.mjs';

export const originOf = (server) => new URL(server.url).origin;
export const serverTarget = (server) => (t) => t.url.startsWith(originOf(server));
export const SHELL = 'renderer/index.html';

export async function login(app, server) {
    const cdp = app.cdp;
    const match = serverTarget(server);
    const t = await cdp.waitTarget(match, 60000);
    if (!t) {
        throw new Error('server view did not appear for ' + server.url);
    }
    const state = await cdp.waitFor(match, `(() => {
        if (document.getElementById('input_loginId')) return 'login';
        if (document.querySelector('#sidebarItem_town-square, .SidebarChannel')) return 'in';
        return '';
    })()`, {timeoutMs: 60000});
    if (state.value === 'in') {
        return 'already';
    }
    await cdp.eval(match, `document.getElementById('input_loginId').focus()`);
    await cdp.type(match, server.user);
    await cdp.eval(match, `document.getElementById('input_password-input').focus()`);
    await cdp.type(match, secrets().users[server.user]);
    await cdp.eval(match, `document.getElementById('saveSetting').click()`);
    const ok = await cdp.waitFor(match, `!!document.querySelector('.SidebarChannel') && !location.pathname.startsWith('/login')`, {timeoutMs: 60000});
    if (ok.timeout) {
        throw new Error('login did not complete for ' + server.user);
    }
    return 'logged-in';
}

// Milestones are monotonic ms since process spawn. Polling resolution is 25 ms.
export async function waitReady(app, server, {composerProbe = true, timeoutMs = 90000} = {}) {
    const cdp = app.cdp || await app.connect();
    const m = {cdpUp: cdp.connectedAt - app.t0};
    const shell = await cdp.waitFor(SHELL, `document.visibilityState === 'visible' && !!document.querySelector('.ServerDropdownButton, .topBar, #root > *')`, {timeoutMs});
    m.window = shell.t - app.t0;
    const match = serverTarget(server);
    await cdp.waitTarget(match, timeoutMs);
    const chan = await cdp.waitFor(match, `(() => {
        if (document.getElementById('input_loginId')) return 'login';
        const posts = document.querySelectorAll('#postListContent [id^="post_"]').length;
        const side = document.querySelectorAll('.SidebarChannel').length;
        return posts > 0 && side > 0 ? 'ok' : '';
    })()`, {timeoutMs});
    if (chan.value === 'login') {
        throw new Error('profile is not signed in');
    }
    if (chan.timeout) {
        throw new Error('channel did not populate in time');
    }
    m.channel = chan.t - app.t0;
    const comp = await cdp.waitFor(match, `(() => { const t = document.getElementById('post_textbox'); return !!t && !t.disabled && t.offsetParent !== null; })()`, {timeoutMs});
    m.composerPresent = comp.t - app.t0;
    if (composerProbe) {
        // Scripted input with visible acknowledgement: type a marker, read it back, clear it.
        const tag = 'zq' + Math.floor(now()) % 100000;
        for (let i = 0; i < 40; i++) {
            await cdp.eval(match, `document.getElementById('post_textbox')?.focus()`);
            await cdp.type(match, tag);
            const v = await cdp.value(match, `document.getElementById('post_textbox')?.value || ''`);
            if (v && v.includes(tag)) {
                m.composerUsable = now() - app.t0;
                break;
            }
            await sleep(25);
        }
        await cdp.eval(match, `(() => { const t = document.getElementById('post_textbox'); if (!t) return; t.focus(); t.select(); document.execCommand('delete'); })()`);
        if (m.composerUsable === undefined) {
            throw new Error('composer never accepted input');
        }
    }
    // Page-internal paint marks, as a cross-check that needs no polling.
    m.shellFcpPage = await cdp.value(SHELL, `(() => { const e = performance.getEntriesByName('first-contentful-paint')[0]; return e ? performance.timeOrigin + e.startTime : null; })()`);
    m.serverFcpPage = await cdp.value(match, `(() => { const e = performance.getEntriesByName('first-contentful-paint')[0]; return e ? performance.timeOrigin + e.startTime : null; })()`);
    for (const k of ['shellFcpPage', 'serverFcpPage']) {
        m[k] = m[k] ? m[k] - app.wall0 : null;
    }
    return m;
}

// Quit through the app's own quit path so cookies and state are flushed like a user quit.
export async function quit(app, {graceMs = 15000} = {}) {
    const t0 = now();
    let viaApp = false;
    try {
        if (app.cdp && !app.cdp.closed) {
            const r = await Promise.race([app.cdp.eval(SHELL, `(window.desktop.quit(), 'sent')`, {timeoutMs: 2000}), sleep(2500)]);
            viaApp = r?.value === 'sent';
        }
    } catch { /* fall through to signal */ }
    // A connected main-process debugger keeps Node alive after quit ("Waiting for the debugger
    // to disconnect"), so let go of it first.
    app.node?.close();
    app.node = null;
    if (viaApp) {
        for (let i = 0; i < graceMs / 50 && app.alive(); i++) {
            await sleep(50);
        }
    }
    const mainExitMs = now() - t0;
    const r = await app.stop({graceMs: viaApp ? 5000 : graceMs});
    return {...r, viaApp, mainExitMs};
}

// One signed-in base profile per fixture, created with the upstream build and reused by all variants.
// Packaged builds encrypt cookies (fuse), unpackaged builds do not, so each launch mode has its own.
export const kindFor = (mode, kind) => (mode === 'packaged' ? kind : 'u' + kind);

export async function createBaseProfile(fixture, {variant = 'upstream', slot = 0, mode = 'packaged'} = {}) {
    const fx = FIXTURES[fixture];
    const dir = goldenDir(fixture, kindFor(mode, 'base'));
    newProfile(dir, fixture);
    const app = await launch({variant, runDir: dir, slot, mode});
    try {
        await app.connect();
        const results = [];
        for (const s of fx.servers) {
            results.push(await login(app, s));
        }
        // Land on the fixture's home channel so every later start restores the same view.
        const home = fx.servers[0];
        const m = serverTarget(home);
        await app.cdp.eval(m, `location.assign('/${home.team}/channels/${home.home}')`);
        await sleep(1500);
        await app.cdp.waitFor(m, `location.pathname.endsWith('/${home.home}') && document.querySelectorAll('#postListContent [id^="post_"]').length > 0`, {timeoutMs: 60000});
        // Chromium commits cookies to disk on a 30 s timer; wait it out so the sign-in is
        // on disk even if the process is later stopped by a signal.
        await sleep(35000);
        return {dir, results, routing: app.routingViolations()};
    } finally {
        await quit(app);
    }
}

// A per-variant warmed copy: the variant has started once and visited a few channels.
export async function createWarmProfile(fixture, variant, {slot = 0, mode = 'packaged'} = {}) {
    const fx = FIXTURES[fixture];
    const dir = goldenDir(fixture, kindFor(mode, 'warm'), variant);
    cloneProfile(goldenDir(fixture, kindFor(mode, 'base')), dir);
    const app = await launch({variant, runDir: dir, slot, mode});
    try {
        await app.connect();
        await waitReady(app, fx.servers[0]);
        await sleep(15000);
    } finally {
        await quit(app);
    }
    return dir;
}
