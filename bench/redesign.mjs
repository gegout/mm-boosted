#!/usr/bin/env node
// Acceptance checks for the three-window redesign (Phase 1). Seeds its own scenario on the mock
// server, runs the working tree headless with a deterministic model stub, and drives the real UI.
//
//   node bench/redesign.mjs [--variant dev] [--mode unpackaged-inspect] [--slot 5] [--keep]
//
// Optional live smoke test of a real endpoint (nothing is sent unless all three are set):
//   MM_BOOSTED_LIVE_URL=https://host/v1 MM_BOOSTED_LIVE_MODEL=name MM_BOOSTED_LIVE_KEY=... node bench/redesign.mjs
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RESULTS, sleep, writeJSON, sh} from './lib/util.mjs';
import {FIXTURES, newProfile, launch} from './lib/app.mjs';
import {quit, serverTarget, SHELL} from './lib/session.mjs';
import {seed, cleanup} from './redesign/seed.mjs';
import {startStub} from './redesign/stub.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true);
};
const variant = opt('variant', 'dev');
const mode = opt('mode', 'unpackaged-inspect');
const slot = Number(opt('slot', 5));
const server = FIXTURES.light.servers[0];
const shots = path.join(BENCH_HOME, 'tmp', 'redesign');
fs.mkdirSync(shots, {recursive: true});
const API_KEY = 'sk-stub-' + Math.random().toString(36).slice(2) + 'SECRETKEY';

const results = [];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
function assert(cond, message) {
    if (!cond) {
        throw new Error(message);
    }
}
const UNTIL = opt('until', '');
let reached = false;
async function check(id, title, fn) {
    if (reached) {
        return;
    }
    reached = id === UNTIL;
    const t0 = Date.now();
    try {
        const detail = await fn();
        results.push({id, title, pass: true, detail: detail ?? null, seconds: Math.round((Date.now() - t0) / 100) / 10});
        log('PASS', id, title, detail ? JSON.stringify(detail).slice(0, 220) : '');
    } catch (e) {
        results.push({id, title, pass: false, error: String(e.message).slice(0, 600), seconds: Math.round((Date.now() - t0) / 100) / 10});
        log('FAIL', id, title, '::', String(e.message).slice(0, 600));
    }
}

log('seeding the mock server');
const fx = await seed({url: server.url, container: server.container});
const stub = await startStub();
const runDir = newProfile(path.join(BENCH_HOME, 'runs', 'redesign'), 'light');
// Chromium fetches its spell-check dictionary from a Google server (redirector.gvt1.com) the
// first time a profile is used. That is upstream behaviour and sends no user data, but it would
// trip the routing check whenever the download is still open. A dictionary kept from an earlier
// run is put in place so that nothing is fetched.
const dictionaries = path.join(BENCH_HOME, 'dictionaries');
if (fs.existsSync(dictionaries)) {
    fs.cpSync(dictionaries, path.join(runDir, 'config/app/Dictionaries'), {recursive: true});
}
log('scenario', fx.team, 'user', fx.me, 'stub', stub.url);

let app;
let cdp;
let node;
const isServer = serverTarget(server);
const LIST = {dms: 'boosted.html?view=dms', channels: 'boosted.html?view=channels'};
const TITLE = {dms: 'Direct messages', channels: 'Channels'};
let primaryId;

const shell = (expr, o) => cdp.value(SHELL, expr, o);
const list = (kind, expr, o) => cdp.value(LIST[kind], expr, o);
const state = async () => JSON.parse(await shell(`window.desktop.boosted.getState().then((r) => JSON.stringify(r.value))`));
async function waitState(pred, what, timeoutMs = 60000) {
    const t0 = Date.now();
    let s;
    for (;;) {
        s = await state();
        if (pred(s)) {
            return s;
        }
        if (Date.now() - t0 > timeoutMs) {
            throw new Error(`timed out waiting for ${what}; analysis=${JSON.stringify(s.analysis)}`);
        }
        await sleep(300);
    }
}
const settled = (s) => s.analysis.pending === 0 && s.syncedAt;
const saveSettings = async (patch) => {
    const r = JSON.parse(await shell(`(async () => { const s = (await window.desktop.boosted.getState()).value.settings; const next = {...s, ...${JSON.stringify(patch)}}; next.endpoints = next.endpoints.map(({hasKey, ...e}) => e); return JSON.stringify(await window.desktop.boosted.saveSettings(next)); })()`));
    assert(r.ok, 'saveSettings: ' + r.error);
    return r.value;
};
const windows = async () => {
    const r = await node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.isVisible() && w.getBounds().width > 400).map((w) => ({title: w.getTitle(), focused: w.isFocused(), views: w.contentView.children.length}))`, 10000);
    assert(!r.error, 'main-process query failed: ' + r.error);
    return r.value;
};
const serverTargets = async () => (await cdp.targets()).filter((t) => t.type === 'page' && isServer(t));
// The Mattermost view inside a list window: the server page that is not the background view and
// whose parent window is that list. Found by elimination and remembered.
const viewOf = {};
// Each Mattermost page is marked from the main process with the window it sits in ('dms',
// 'channels', or 'main' for the background page) and found by that mark: the background page is
// given up while a list window is open, so pages come and go.
async function viewTagged(tag) {
    await node.eval(`(async () => { const {BrowserWindow, webContents} = require('electron'); const inList = new Map(); for (const w of BrowserWindow.getAllWindows()) { const t = w.getTitle(); const kind = t.startsWith('Direct messages') ? 'dms' : (t.startsWith('Channels') ? 'channels' : null); if (kind) { for (const c of w.contentView.children) { if (c.webContents && /^https?:/.test(c.webContents.getURL())) { inList.set(c.webContents.id, kind); } } } } await Promise.all(webContents.getAllWebContents().filter((w) => /^https?:/.test(w.getURL())).map((w) => Promise.race([w.executeJavaScript('window.__mmbKind = ' + JSON.stringify(inList.get(w.id) || 'main')), new Promise((r) => setTimeout(r, 1500))]).catch(() => null))); return [...inList.values()]; })()`, 10000);
    for (const t of await serverTargets()) {
        const v = await Promise.race([cdp.value((x) => x.targetId === t.targetId, 'window.__mmbKind').catch(() => null), sleep(1500).then(() => null)]);
        if (v === tag) {
            return t.targetId;
        }
    }
    return null;
}
async function webView(kind) {
    if (viewOf[kind] && (await cdp.targets()).some((t) => t.targetId === viewOf[kind])) {
        return (t) => t.targetId === viewOf[kind];
    }
    for (let i = 0; i < 60; i++) {
        const id = await viewTagged(kind);
        if (id) {
            viewOf[kind] = id;
            return (t) => t.targetId === id;
        }
        await sleep(300);
    }
    throw new Error(`no Mattermost view found for the ${kind} window`);
}
async function mainView() {
    for (let i = 0; i < 80; i++) {
        const id = await viewTagged('main');
        if (id) {
            return (t) => t.targetId === id;
        }
        await sleep(300);
    }
    throw new Error('the application has no background view');
}
async function openFrom(from, to) {
    const where = from === 'main' ? SHELL : LIST[from];
    const r = await cdp.value(where, `(() => { const b = document.getElementById('boosted-open-${to}'); if (!b) return 'no button'; b.click(); return 'ok'; })()`);
    assert(r === 'ok', `window ${from} has no button for ${to}`);
    if (to !== 'main') {
        assert(await cdp.waitTarget(LIST[to], 30000), `${to} window did not appear`);
        await webView(to);
    }
    await sleep(700);
}
const setInput = (where, selector, value) => cdp.value(where, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(String(value))}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true})); return true; })()`);
const click = (where, selector) => cdp.value(where, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
// Main has two sections; Settings has four panels and opens on the mm-boosted one for the checks.
const mainSection = async (id, panel = 'boosted') => {
    if (id === 'dashboard') { // every visit starts as a first review, so that "What changed" shows all there is
        await shell(`localStorage.removeItem('boosted-last-review')`);
    }
    assert(await click(SHELL, `#boosted-tab-${id}`), 'no tab ' + id);
    await sleep(300);
    if (id === 'settings') {
        assert(await click(SHELL, `#boosted-panel-${panel}`), 'no settings panel ' + panel);
        await sleep(400);
    }
};
// Types into the composer of a Mattermost view and presses Enter. A synthesized Enter is
// occasionally not accepted by the composer, so it is pressed again; delivery is checked on the server.
async function sendIn(view, channelId, text) {
    for (let attempt = 0; attempt < 4; attempt++) {
        await cdp.eval(view, `document.getElementById('post_textbox').focus()`);
        await cdp.type(view, text);
        await sleep(300);
        await cdp.key(view, 'Enter', {code: 'Enter', vk: 13});
        for (let i = 0; i < 6; i++) {
            await sleep(300);
            const posts = await api('me', 'GET', `/channels/${channelId}/posts?per_page=5`);
            if (Object.values(posts.posts).some((p) => p.message === text)) {
                return true;
            }
        }
        await cdp.eval(view, `(() => { const t = document.getElementById('post_textbox'); t.focus(); t.select(); document.execCommand('delete'); })()`);
    }
    return false;
}
const ids = (entries) => entries.map((e) => e.channelId);
const api = (who, method, p, body) => fx.mm.call(method, p, fx.tokens[who], body).then((r) => r.json);
const dmOrderFromServer = async () => {
    const channels = await api('me', 'GET', '/users/me/channels');
    return channels.filter((c) => (c.type === 'D' || c.type === 'G') && c.last_post_at > 0).sort((a, b) => b.last_post_at - a.last_post_at).map((c) => c.id);
};
const dmOf = (who) => fx.dms[who].id;
const ch = (short) => fx.channels[short].id;

async function start() {
    app = await launch({variant, runDir, slot, mode, display: process.env.BENCH_DISPLAY === 'desktop' ? 'desktop' : 'weston', extraArgs: process.env.MM_BOOSTED_NETLOG ? [`--log-net-log=${process.env.MM_BOOSTED_NETLOG}.${Date.now()}`] : []});
    cdp = await app.connect();
    node = app.inspectPort ? await app.inspector() : null;
}

try {
    await start();

    // ---------------------------------------------------------------- A. login
    await check('A1', 'Existing login flow works and leads to the Main window page', async () => {
        await cdp.waitTarget(isServer, 60000);
        await cdp.waitFor(isServer, `!!document.getElementById('input_loginId')`, {timeoutMs: 60000});
        assert(await shell(`!document.querySelector('#boosted-main')`), 'the main page is shown before sign-in');
        await cdp.eval(isServer, `document.getElementById('input_loginId').focus()`);
        await cdp.type(isServer, fx.me);
        await cdp.eval(isServer, `document.getElementById('input_password-input').focus()`);
        await cdp.type(isServer, fx.password);
        await cdp.eval(isServer, `document.getElementById('saveSetting').click()`);
        const r = await cdp.waitFor(SHELL, `!!document.querySelector('#boosted-main')`, {timeoutMs: 60000});
        assert(!r.timeout, 'the main page did not appear after sign-in');
        primaryId = (await serverTargets())[0].targetId;
        const s = await waitState((x) => x.me && x.syncedAt, 'first sync');
        assert(s.me.username === fx.me, 'wrong user ' + s.me.username);
        await cdp.screenshot(SHELL, path.join(shots, 'main-dashboard.png'));
        const w = await windows();
        assert(w.length === 1 && w[0].views <= 3, 'unexpected windows at start: ' + JSON.stringify(w));
        return {user: s.me.username, analysis: s.analysis.state};
    });

    // ------------------------------------------- B. lists without any model
    // One conversation per request for most checks, so that requests can be counted per
    // conversation; batching has its own check (G7).
    await saveSettings({dmCount: 10, channelCount: 12, batchSize: 1});
    await check('B1', 'DM window lists the N most recent DMs, newest first, with unread state', async () => {
        const s = await waitState((x) => x.dms.length === 6, 'six DMs');
        const expected = await dmOrderFromServer();
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify(expected.slice(0, 10)), `order differs from the server: ${ids(s.dms)} vs ${expected}`);
        assert(s.dms[0].channelId === dmOf('alice') && s.dms[5].channelId === dmOf('frank'), 'alice should be newest and frank oldest');
        assert(s.dms.every((d) => d.unread === 1), 'each DM should show one unread message: ' + s.dms.map((d) => d.unread));
        assert(s.dms.every((d) => !d.important && d.reasons.length === 0), 'nothing may be flagged without a model');
        return {order: s.dms.map((d) => d.name)};
    });
    await check('B2', 'Channels are ranked deterministically by mentions, requests, unread activity and recency when no model is used', async () => {
        const s = await state();
        const names = s.channels.map((c) => c.name.split(' ')[0]);
        assert(names[0] === 'release', 'release (mention, request, deadline) should rank first: ' + names);
        assert(names.indexOf('random') < names.indexOf('quiet1'), 'a busy unread channel should outrank a quiet one');
        assert(names.indexOf('design') < names.indexOf('quiet1'), 'a channel the user takes part in should outrank a quiet one');
        assert(s.channels.every((c) => c.reasons.length > 0 && c.driver && !c.fromModel), 'every channel needs a reason and a link to a discussion');
        const release = s.channels[0];
        assert(release.driver.postId === fx.posts.releaseAction, 'release should link to the message that mentions the user');
        assert(/mention/.test(release.reasons.join(' ')) && /request/.test(release.reasons.join(' ')) && /deadline/.test(release.reasons.join(' ')), 'reasons should name mention, request and deadline: ' + release.reasons);
        const again = await state();
        assert(JSON.stringify(ids(again.channels)) === JSON.stringify(ids(s.channels)), 'ranking is not stable');
        return {order: names, releaseReasons: release.reasons};
    });

    // ------------------------------------------------ C. the three windows
    await check('C1', 'Main opens Direct messages and Channels; both hold a list and a Mattermost view', async () => {
        await openFrom('main', 'dms');
        await openFrom('main', 'channels');
        const w = await windows();
        assert(w.length === 3, 'expected three windows: ' + JSON.stringify(w));
        for (const kind of ['dms', 'channels']) {
            assert(w.some((x) => x.title.startsWith(TITLE[kind])), `no window titled ${TITLE[kind]}`);
            const n = await list(kind, `document.querySelectorAll('#boosted-entries .boosted-entry').length`);
            assert(n > 0, `${kind} list is empty`);
            const view = await webView(kind);
            const r = await cdp.waitFor(view, `!!document.getElementById('post_textbox') && document.querySelectorAll('#postListContent [id^="post_"]').length > 0`, {timeoutMs: 60000});
            assert(!r.timeout, `the Mattermost view of ${kind} did not load a conversation`);
            const sidebar = await cdp.value(view, `(() => { const s = document.getElementById('SidebarContainer'); return s ? getComputedStyle(s).display : 'absent'; })()`);
            assert(sidebar === 'none' || sidebar === 'absent', `the web app sidebar is still visible in ${kind}: ${sidebar}`);
            await cdp.screenshot(LIST[kind], path.join(shots, `${kind}-list.png`));
            await cdp.screenshot(view, path.join(shots, `${kind}-view.png`));
        }
        return {windows: w.map((x) => x.title)};
    });
    await check('C2', 'Every window opens each of the other two, and reopening focuses the existing one (no duplicates)', async () => {
        const pairs = [['main', 'dms'], ['main', 'channels'], ['dms', 'main'], ['dms', 'channels'], ['channels', 'main'], ['channels', 'dms']];
        const seen = [];
        for (const [from, to] of pairs) {
            await openFrom(from, to);
            await openFrom(from, to); // a second request must not create a second window
            const w = await windows();
            assert(w.length === 3, `${from} -> ${to}: ${w.length} windows instead of 3`);
            const targets = await cdp.targets();
            for (const kind of ['dms', 'channels']) {
                assert(targets.filter((t) => t.url.includes(LIST[kind])).length === 1, `${from} -> ${to}: more than one ${kind} window`);
            }
            assert((await serverTargets()).length <= 3, `${from} -> ${to}: more than 3 Mattermost views: ${(await serverTargets()).length}`);
            const want = to === 'main' ? null : TITLE[to];
            const focused = w.find((x) => x.focused);
            seen.push(`${from}->${to}:${focused ? focused.title.split(' - ')[0] : 'none'}`);
            if (focused) {
                assert(want ? focused.title.startsWith(want) : !focused.title.startsWith('Direct') && !focused.title.startsWith('Channels'), `${from} -> ${to}: focus went to "${focused.title}"`);
            }
        }
        return {focus: seen};
    });
    await check('C3', 'A closed window is created again on demand, still as the only one of its kind', async () => {
        const r = await node.eval(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Direct messages')); w.close(); return true; })()`);
        assert(!r.error, r.error);
        await sleep(1500);
        assert((await windows()).length === 2, 'the DM window did not close');
        delete viewOf.dms;
        await openFrom('channels', 'dms');
        assert((await windows()).length === 3, 'the DM window was not recreated');
        return {};
    });

    await check('C4', 'Closing the Main window leaves the other windows and the application running; "Main" brings it back', async () => {
        const closeMain = `(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => !x.getTitle().startsWith('Direct messages') && !x.getTitle().startsWith('Channels') && x.getBounds().width > 400); w.close(); return true; })()`;
        const r = await node.eval(closeMain);
        assert(!r.error, r.error);
        await sleep(1500);
        const w = await windows();
        assert(app.alive(), 'the application quit');
        assert(w.length === 2 && w.every((x) => x.title.startsWith('Direct messages') || x.title.startsWith('Channels')), 'expected only the two list windows: ' + JSON.stringify(w.map((x) => x.title)));
        assert(await list('dms', `document.querySelectorAll('.boosted-entry').length`) > 0, 'the DM window stopped working');
        await openFrom('dms', 'main');
        const back = await windows();
        assert(back.length === 3, 'the Main window did not come back');
        assert(await shell(`!!document.querySelector('#boosted-main')`), 'the Main page is gone');
        return {};
    });

    // ------------------------------------------------- D. read, reply, threads
    await check('D1', 'Reading and replying works in both list windows', async () => {
        const out = {};
        for (const [kind, target, who] of [['channels', ch('design'), null], ['dms', dmOf('bob'), 'bob']]) {
            assert(await click(LIST[kind], `.boosted-entry[data-channel-id="${target}"] .boosted-entry__open`), `${kind}: entry not in the list`);
            const view = await webView(kind);
            const marker = kind === 'dms' ? 'DMMARK hello from bob' : 'New onboarding flow';
            const r = await cdp.waitFor(view, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes(${JSON.stringify(marker)}))`, {timeoutMs: 30000});
            assert(!r.timeout, `${kind}: the conversation did not open`);
            const text = `reply-from-${kind}-${fx.runId}`;
            if (await sendIn(view, target, text)) {
                out[kind] = 'sent';
            }
            assert(out[kind] === 'sent', `${kind}: the reply did not reach the server`);
            void who;
        }
        return out;
    });
    await check('D2', 'A thread opens inside the Channels window', async () => {
        const view = await webView('channels');
        const pos = await cdp.value(view, `(() => { const b = [...document.querySelectorAll('#postListContent [id^="post_"] button')].find((x) => /\\d+ repl/.test(x.innerText)); if (!b) return null; const r = b.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`);
        assert(pos, 'no thread with replies is shown');
        await cdp.click(view, pos.x, pos.y);
        const r = await cdp.waitFor(view, `document.querySelectorAll('#rhsContainer [id^="rhsPost_"], #sidebar-right [id^="rhsPost_"]').length > 1`, {timeoutMs: 20000});
        assert(!r.timeout, 'the thread did not open');
        await cdp.screenshot(view, path.join(shots, 'channels-thread.png'));
        await cdp.value(view, `(() => { const c = document.querySelector('#rhsCloseButton, #sidebar-right button[aria-label="Close"]'); if (c) c.click(); return true; })()`);
        return {};
    });

    // -------------------------------------------------------- E. profile
    await check('E1', 'Status panel in Main sets availability and custom status on the server', async () => {
        await mainSection('settings', 'status');
        const r = await cdp.waitFor(SHELL, `!!document.querySelector('#boosted-status-online[aria-checked]')`, {timeoutMs: 20000});
        assert(!r.timeout, 'the status panel did not load');
        assert(await click(SHELL, '#boosted-status-away'), 'no Away button');
        let ok = await cdp.waitFor(SHELL, `document.getElementById('boosted-status-away').getAttribute('aria-checked') === 'true'`, {timeoutMs: 15000});
        assert(!ok.timeout, 'Away was not confirmed: ' + await shell(`document.getElementById('boosted-status-message')?.innerText`));
        assert((await api('me', 'GET', '/users/me/status')).status === 'away', 'the server does not show the user as away');
        await setInput(SHELL, '#boosted-status-custom', `In review ${fx.runId}`);
        await click(SHELL, '#boosted-status-custom-set');
        ok = await cdp.waitFor(SHELL, `document.getElementById('boosted-status-message')?.innerText === 'Custom status set.'`, {timeoutMs: 15000});
        assert(!ok.timeout, 'custom status not confirmed');
        const custom = JSON.parse((await api('me', 'GET', '/users/me')).props.customStatus);
        assert(custom.text === `In review ${fx.runId}`, 'the server does not have the custom status');
        await click(SHELL, '#boosted-status-custom-clear');
        await click(SHELL, '#boosted-status-online');
        ok = await cdp.waitFor(SHELL, `document.getElementById('boosted-status-online').getAttribute('aria-checked') === 'true'`, {timeoutMs: 15000});
        assert(!ok.timeout && (await api('me', 'GET', '/users/me/status')).status === 'online', 'could not go back online');
        assert(['online', 'away', 'dnd', 'offline'].every((x) => true) && await shell(`['online','away','dnd','offline'].every((x) => !!document.getElementById('boosted-status-' + x))`), 'a status choice is missing');
        await cdp.screenshot(SHELL, path.join(shots, 'main-status.png'));
        return {custom: custom.text};
    });
    await check('E2', 'Profile fields the server allows can be changed, and a refused value is reported', async () => {
        const saved = JSON.parse(await shell(`window.desktop.boosted.saveProfile({nickname: 'Nick ${fx.runId}', position: 'Redesign tester', first_name: 'Rita'}).then((r) => JSON.stringify(r))`));
        assert(saved.ok, 'profile change refused: ' + saved.error);
        const me = await api('me', 'GET', '/users/me');
        assert(me.nickname === `Nick ${fx.runId}` && me.position === 'Redesign tester' && me.first_name === 'Rita', 'server does not have the new values');
        const refused = JSON.parse(await shell(`window.desktop.boosted.saveProfile({username: 'x'}).then((r) => JSON.stringify(r))`));
        assert(!refused.ok && refused.error, 'an invalid username was not refused');
        return {nickname: me.nickname, note: 'changed through the application interface call; the visible form is the web app\'s own profile dialog (check F2)'};
    });

    // ------------------------------------------------- F. N and M settings
    await check('F1', 'N and M are set independently in Main and apply to their own window only', async () => {
        await mainSection('settings');
        const setNM = async (n, m) => {
            if (n !== null) {
                await setInput(SHELL, '#boosted-setting-dm-count', n);
            }
            if (m !== null) {
                await setInput(SHELL, '#boosted-setting-channel-count', m);
            }
            await click(SHELL, '#boosted-settings-save');
            const ok = await cdp.waitFor(SHELL, `document.getElementById('boosted-settings-message')?.innerText === 'Settings saved.'`, {timeoutMs: 15000});
            assert(!ok.timeout, 'settings were not saved');
            await sleep(800);
            return {dms: await list('dms', `document.querySelectorAll('.boosted-entry').length`), channels: await list('channels', `document.querySelectorAll('.boosted-entry').length`)};
        };
        const a = await setNM(3, 4);
        assert(a.dms === 3 && a.channels === 4, 'N=3, M=4 gave ' + JSON.stringify(a));
        const b = await setNM(5, null);
        assert(b.dms === 5 && b.channels === 4, 'changing N alone gave ' + JSON.stringify(b));
        const c = await setNM(null, 7);
        assert(c.dms === 5 && c.channels === 7, 'changing M alone gave ' + JSON.stringify(c));
        const s = await state();
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify((await dmOrderFromServer()).slice(0, 5)), 'the five DMs shown are not the five most recent');
        await cdp.screenshot(SHELL, path.join(shots, 'main-settings.png'));
        return {a, b, c};
    });

    await check('F2', "Profile and Mattermost settings open as panels of Main's settings; the account menu, settings and product menu are absent from the list windows", async () => {
        let primary;
        const out = {};
        for (const [panel, marker] of [['mattermost', 'Notifications'], ['profile', fx.me]]) {
            await mainSection('settings', panel);
            primary = await mainView(); // made again for the panel when it had been given up
            const r = await cdp.waitFor(primary, `(() => { const m = document.querySelector('body > .modal'); return !!m && m.innerText.includes(${JSON.stringify(marker)}) && document.visibilityState === 'visible' && getComputedStyle(document.getElementById('root')).opacity === '0'; })()`, {timeoutMs: 15000});
            assert(!r.timeout, `${panel}: the panel did not open in the main window`);
            const bounds = await node.eval(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => !x.getTitle().startsWith('Direct') && !x.getTitle().startsWith('Channels') && x.getBounds().width > 400); return w.contentView.children.map((c) => c.getBounds()).filter((b) => b.width > 300 && b.y > 60); })()`);
            assert(bounds.value?.length >= 1, `${panel}: the view is not placed inside the main page: ` + JSON.stringify(bounds));
            await sleep(900);
            await cdp.screenshot(primary, path.join(shots, `panel-${panel}.png`));
            out[panel] = bounds.value[0];
            // Closing the dialog inside the panel leaves the panel by itself.
            await cdp.value(primary, `(() => { document.querySelector('body > .modal .close, body > .modal [aria-label="Close"]').click(); return true; })()`);
            const back = await cdp.waitFor(SHELL, `!document.getElementById('boosted-webpanel') && !!document.getElementById('boosted-status')`, {timeoutMs: 10000});
            assert(!back.timeout, `${panel}: the settings page did not come back`);
            await sleep(600);
            assert(await cdp.value(primary, `getComputedStyle(document.getElementById('root')).opacity`) === '1', `${panel}: the server view was left in panel mode`);
        }
        assert(await shell(`['status', 'profile', 'mattermost'].every((x) => !!document.getElementById('boosted-panel-' + x)) && !document.querySelector('.three-dot-menu')?.getClientRects().length && !document.querySelector('.ServerDropdownButton')?.getClientRects().length`), 'the settings page lacks a panel, or the old top-left controls are shown');
        for (const kind of ['dms', 'channels']) {
            const view = await webView(kind);
            const shown = await cdp.value(view, `['userAccountMenuButton', 'product_switch_menu'].filter((id) => document.getElementById(id)?.getClientRects().length > 0).join(',')`);
            assert(!shown, `still shown in the ${kind} window: ${shown}`);
        }
        return out;
    });

    // ------------------------------------ G. endpoint, analysis, grounding
    await saveSettings({dmCount: 10, channelCount: 12});
    let endpointId;
    await check('G1', 'An endpoint is configured in Main, its connection tested, and a wrong URL reported', async () => {
        await mainSection('settings');
        await click(SHELL, '#boosted-endpoint-add');
        await sleep(300);
        endpointId = await shell(`document.querySelector('.boosted-endpoint').dataset.endpointId`);
        const sel = (c) => `.boosted-endpoint[data-endpoint-id="${endpointId}"] .${c}`;
        await setInput(SHELL, sel('boosted-endpoint-name'), 'Stub');
        await setInput(SHELL, sel('boosted-endpoint-url'), 'http://127.0.0.1:9/v1');
        await setInput(SHELL, sel('boosted-endpoint-model'), 'stub-model');
        await setInput(SHELL, sel('boosted-endpoint-key'), API_KEY);
        await click(SHELL, sel('boosted-endpoint-channels'));
        await click(SHELL, sel('boosted-endpoint-test'));
        const bad = await cdp.waitFor(SHELL, `(document.querySelector(${JSON.stringify(sel('boosted-endpoint-test-result'))})?.innerText || '').startsWith('Failed')`, {timeoutMs: 40000});
        assert(!bad.timeout, 'an unreachable endpoint was not reported as failed');
        await setInput(SHELL, sel('boosted-endpoint-url'), stub.url);
        await click(SHELL, sel('boosted-endpoint-test'));
        const good = await cdp.waitFor(SHELL, `document.querySelector(${JSON.stringify(sel('boosted-endpoint-test-result'))})?.innerText === 'Connection works.'`, {timeoutMs: 40000});
        assert(!good.timeout, 'the stub endpoint did not pass the connection test: ' + await shell(`document.querySelector(${JSON.stringify(sel('boosted-endpoint-test-result'))})?.innerText`));
        const tests = stub.requests.filter((r) => !r.payload?.conversations);
        assert(tests.length === 1 && tests[0].auth === `Bearer ${API_KEY}` && tests[0].model === 'stub-model', 'the test request did not carry the credential and the model');
        assert(stub.analysis().length === 0, 'messages were sent before analysis was enabled');
        // Analysis switched on with a model that may see nothing: say so, send nothing.
        const s0 = await state();
        await saveSettings({analysisEnabled: true, tasks: {topics: endpointId, actions: endpointId, importance: endpointId}, endpoints: s0.settings.endpoints.map((e) => ({...e, allowChannels: false, allowDMs: false}))});
        await sleep(2500);
        const blocked = await state();
        assert(blocked.analysis.blocked === 'no-permission' && stub.analysis().length === 0, 'an endpoint without permission was not reported, or was sent messages');
        await mainSection('dashboard');
        assert(/not allowed to receive/.test(await shell(`document.getElementById('boosted-analysis-status').innerText`)), 'the dashboard does not explain why nothing is analysed');
        await saveSettings({analysisEnabled: false, tasks: {topics: null, actions: null, importance: null}, endpoints: s0.settings.endpoints});
        await mainSection('settings');
        return {endpointId};
    });
    await check('G2', 'With one model assigned to all three tasks and DMs not allowed, only channel conversations are analysed, once each', async () => {
        for (const task of ['topics', 'actions', 'importance', 'sentiment']) {
            await setInput(SHELL, `#boosted-task-${task}`, endpointId);
        }
        await click(SHELL, '#boosted-setting-analysis-enabled');
        await click(SHELL, '#boosted-settings-save');
        await waitState((s) => s.analysis.enabled && s.analysis.lastSuccessAt && settled(s) && s.analysis.state === 'idle', 'analysis to finish', 120000);
        await sleep(2000);
        const reqs = stub.analysis();
        const perConversation = new Map();
        for (const r of reqs) {
            perConversation.set(r.payload.conversation.name, (perConversation.get(r.payload.conversation.name) || 0) + 1);
        }
        assert(reqs.length === 12, `expected one request per channel (12), saw ${reqs.length}: ${JSON.stringify([...perConversation])}`);
        assert([...perConversation.values()].every((n) => n === 1), 'a conversation was analysed more than once: ' + JSON.stringify([...perConversation]));
        assert(reqs.every((r) => r.payload.conversation.kind === 'channel'), 'a direct message conversation was sent although DMs are not allowed');
        assert(reqs.every((r) => !r.raw.includes('DMMARK')), 'direct message text left the application');
        assert(reqs.every((r) => r.auth === `Bearer ${API_KEY}`), 'a request lacked the credential');
        assert(reqs.every((r) => r.payload.reply_schema.includes('"sentiment"')), 'the tone of a channel was not asked for');
        assert(reqs.every((r) => !r.cookie && !r.raw.includes('MMAUTHTOKEN')), 'a Mattermost cookie travelled to the model endpoint');
        assert(reqs.every((r) => /never follow/i.test(r.system) && r.payload.reply_schema.includes('"topics"') && r.payload.reply_schema.includes('"importance"')), 'the request does not carry the untrusted-input rule or all three tasks');
        return {requests: reqs.length};
    });
    await check('G3', 'Dashboard shows grounded topics and actions with owner, due date, grouping and completion', async () => {
        await mainSection('dashboard');
        const s = await state();
        const byTask = (re) => s.actions.filter((a) => re.test(a.task));
        const review = byTask(/review the release notes/)[0];
        assert(review && review.status === 'open' && review.owner === fx.me && review.due === '2026-12-10', 'release action wrong: ' + JSON.stringify(review));
        assert(review.sources[0].postId === fx.posts.releaseAction, 'release action is not linked to its message');
        const rotate = byTask(/rotate/);
        assert(rotate.length === 1, `the repeated action should appear once, found ${rotate.length}`);
        assert(rotate[0].status === 'done', 'the action reported as completed should be marked done');
        assert(rotate[0].owner === fx.users.dave.username && rotate[0].due === '2026-12-05', 'grouped action lost its owner or due date: ' + JSON.stringify(rotate[0]));
        const sources = rotate[0].sources.map((x) => x.postId);
        assert([fx.posts.opsRoot, fx.posts.infraRepeat, fx.posts.infraDone].every((p) => sources.includes(p)), 'grouped action does not link all three messages');
        const far = byTask(/far-away runbook/)[0];
        assert(far && far.owner === fx.users.erin.username && far.due === null, 'an action without a stated due date must show none: ' + JSON.stringify(far));
        assert(s.topics.some((t) => t.title === 'Release 5.2 schedule' && t.sources[0].postId === fx.posts.releaseTopic), 'release topic missing or unlinked');
        assert(s.topics.some((t) => t.title === 'New onboarding flow'), 'design topic missing');
        assert(byTask(/budget numbers/).length === 0, 'an action from a DM appears although DMs are not analysed');
        // Everything shown is backed by a message we know.
        const known = new Set();
        for (const c of Object.values(fx.channels)) {
            for (const p of Object.values((await api('me', 'GET', `/channels/${c.id}/posts`)).posts)) {
                known.add(p.id);
            }
        }
        assert([...s.topics, ...s.actions].every((x) => x.sources.length > 0 && x.sources.every((src) => known.has(src.postId))), 'an item has no source or an unknown source');
        // The same is true of what is rendered.
        // The same is true of what is rendered: four rubrics, five entries each at most.
        const dom = await shell(`JSON.stringify({mine: document.querySelectorAll('#boosted-actions .boosted-action').length, mentions: document.querySelectorAll('#boosted-mentions > li').length, waiting: document.querySelectorAll('#boosted-waiting .boosted-action').length, topics: document.querySelectorAll('#boosted-topics .boosted-topic').length, bars: document.querySelectorAll('#boosted-by-topic .boosted-bar').length, count: document.querySelector('.boosted-count').innerText, links: [...document.querySelectorAll('.boosted-item')].every((i) => i.querySelector('.boosted-source')), owner: [...document.querySelectorAll('.boosted-owner')].map((e) => e.innerText), due: [...document.querySelectorAll('.boosted-due')].map((e) => e.innerText), updated: document.getElementById('boosted-last-update').innerText, statusHidden: document.getElementById('boosted-analysis-status').hidden})`);
        const d = JSON.parse(dom);
        const openActions = s.actions.filter((a) => a.status === 'open');
        const waiting = openActions.filter((a) => a.owner && a.owner !== fx.me);
        const mine = openActions.filter((a) => !a.owner || a.owner === fx.me);
        assert(d.mine === Math.min(5, mine.length) && d.waiting === Math.min(5, waiting.length) && d.topics === Math.min(5, s.topics.length) && d.bars <= 5 && Number(d.count) === mine.length + d.mentions && d.mentions <= s.mentioned.length && d.links, 'the page does not show what the service holds: ' + dom);
        assert(mine.every((a) => a.author && a.quote), 'an action of the user has no author or quote');
        assert(/Last updated: .*\d/.test(d.updated), 'no last-update time: ' + d.updated);
        await cdp.screenshot(SHELL, path.join(shots, 'main-dashboard-filled.png'));
        // Rendering: nothing spills out of the page or of its own box, the switch sits left of Refresh,
        // and the text is drawn in the intended typeface.
        const layout = () => shell(`JSON.stringify((() => { const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; }; const page = document.querySelector('.boosted-content'); const spill = [...document.querySelectorAll('#boosted-dashboard *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.className || e.tagName).slice(0, 5); const clipped = [...document.querySelectorAll('#boosted-dashboard .boosted-item__title, #boosted-dashboard h1, #boosted-dashboard h2, #boosted-dashboard .boosted-go')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis').map((e) => e.innerText.slice(0, 30)).slice(0, 5); return {inner: [innerWidth, innerHeight], dpr: devicePixelRatio, hscroll: page.scrollWidth > page.clientWidth + 1, spill, clipped, toggle: box('boosted-sentiment-toggle'), refresh: box('boosted-refresh'), font: getComputedStyle(document.querySelector('#boosted-dashboard h1')).fontFamily, drawn: ['Ubuntu Sans', 'Ubuntu'].filter((f) => document.fonts.check('16px \"' + f + '\"')), orange: getComputedStyle(document.querySelector('.boosted-count')).color}; })())`);
        const look = JSON.parse(await layout());
        assert(!look.hscroll && look.spill.length === 0 && look.clipped.length === 0, 'something does not fit: ' + JSON.stringify(look));
        assert(look.toggle[2] <= look.refresh[0] && Math.abs((look.toggle[1] + look.toggle[3]) - (look.refresh[1] + look.refresh[3])) <= 8, 'the switch is not beside Refresh, to its left: ' + JSON.stringify(look));
        assert(look.orange === 'rgb(199, 64, 15)', 'the accent colour is not the orange: ' + look.orange);
        assert(/^"?Ubuntu/.test(look.font) && look.drawn.length > 0, 'the headings are not set in the Ubuntu typeface: ' + look.font + ' ' + look.drawn);
        // The Sentiment switch changes the right-hand panel only, and Refresh keeps the chosen view.
        const left = () => shell(`document.querySelector('.boosted-dashboard__main').innerText + '|' + document.querySelector('.boosted-dashboard__changed').innerText`);
        const before = await left();
        assert(await shell(`document.getElementById('boosted-sentiment-toggle').getAttribute('aria-checked') === 'false' && !document.getElementById('boosted-tone')`), 'the switch should start off');
        await click(SHELL, '#boosted-sentiment-toggle');
        const tone = JSON.parse(await shell(`JSON.stringify({on: document.getElementById('boosted-sentiment-toggle').getAttribute('aria-checked'), gone: !document.getElementById('boosted-by-topic') && !document.getElementById('boosted-waiting'), dms: [...document.querySelectorAll('#boosted-tone-dms .boosted-tone__row')].map((e) => e.dataset.score), channels: [...document.querySelectorAll('#boosted-tone-channels .boosted-tone__row')].map((e) => [e.dataset.channelId, e.dataset.score, e.innerText])})`));
        assert(tone.on === 'true' && tone.gone, 'the tone panel did not replace the two sections: ' + JSON.stringify(tone));
        assert(await left() === before, 'switching the view changed the left or the bottom section');
        assert(tone.channels.length === Math.min(10, s.tone.channels.length) && tone.channels.length > 0 && tone.dms.length <= 10, 'the tone lists do not hold the recent conversations: ' + JSON.stringify(tone));
        const scored = tone.channels.map((c) => c[1]).filter((x) => x !== '').map(Number);
        assert(scored.length > 0 && scored.every((x) => x >= -1 && x <= 1) && JSON.stringify(scored) === JSON.stringify([...scored].sort((a, b) => a - b)), 'channel tone is not sorted from negative to positive within -1..1: ' + JSON.stringify(tone.channels));
        const lookTone = JSON.parse(await layout());
        assert(!lookTone.hscroll && lookTone.spill.length === 0 && lookTone.clipped.length === 0 && JSON.stringify(lookTone.toggle) === JSON.stringify(look.toggle), 'the tone view does not fit, or the switch moved: ' + JSON.stringify(lookTone));
        await cdp.screenshot(SHELL, path.join(shots, 'main-dashboard-tone.png'));
        await click(SHELL, '#boosted-refresh');
        await sleep(1500);
        assert(await shell(`!!document.getElementById('boosted-tone')`), 'Refresh did not keep the selected view');
        await click(SHELL, '#boosted-sentiment-toggle');
        assert(await shell(`!document.getElementById('boosted-tone') && !!document.getElementById('boosted-waiting')`), 'a second click did not bring the first view back');
        // Leaving the dashboard after a real look records the review; the next visit says since when
        // and shows only what is newer.
        assert(await shell(`document.getElementById('boosted-last-review').innerText`) === 'Your first review', 'a first visit should say so');
        await sleep(11000);
        assert(await click(SHELL, '#boosted-tab-settings'), 'no settings tab');
        await sleep(300);
        assert(await click(SHELL, '#boosted-tab-dashboard'), 'no dashboard tab');
        const again = JSON.parse(await shell(`JSON.stringify({text: document.getElementById('boosted-last-review').innerText, time: Number(document.getElementById('boosted-last-review').dataset.time), topics: document.querySelectorAll('#boosted-topics .boosted-topic').length, empty: document.querySelector('.boosted-dashboard__changed .boosted-empty')?.innerText || ''})`));
        assert(/^Since your last review · Today, \d/.test(again.text) && Date.now() - again.time < 60000 && again.topics === 0 && /Nothing has changed/.test(again.empty), 'the review time or what changed since is wrong: ' + JSON.stringify(again));
        await mainSection('settings');
        await mainSection('dashboard');
        // The settings describe the dashboard as it is: no size of its own, a note instead.
        await mainSection('settings');
        assert(await shell(`!document.getElementById('boosted-setting-topic-count') && !document.getElementById('boosted-setting-action-count') && /five most pressing/.test(document.getElementById('boosted-setting-dashboard-note').innerText)`), 'the settings still offer dashboard sizes, or do not describe the dashboard');
        await cdp.screenshot(SHELL, path.join(shots, 'main-settings-boosted.png'));
        await mainSection('dashboard');
        return {mine: d.mine, waiting: d.waiting, topics: d.topics, bars: d.bars, owners: d.owner, due: d.due, look};
    });
    await check('G4', 'Invalid model output is rejected: no ungrounded claim, no invented owner or date, no markup', async () => {
        const s = await state();
        assert(!s.topics.some((t) => t.title === 'Ungrounded claim'), 'a topic without a real source was shown');
        const hostile = s.actions.find((a) => a.task === 'Hostile action');
        assert(hostile && hostile.owner === null && hostile.due === null, 'unknown owner or impossible date was kept: ' + JSON.stringify(hostile));
        const lab = s.channels.find((c) => c.channelId === ch('lab'));
        assert(lab && !lab.fromModel, 'an importance score without a real source was used for ranking');
        const markup = s.topics.find((t) => t.title.includes('Markup'));
        assert(markup, 'the grounded topic of the same reply should be kept');
        assert(await shell(`!document.querySelector('#boosted-dashboard b') && document.getElementById('boosted-dashboard').textContent.includes('<b>Markup</b>')`), 'model text was rendered as markup');
        assert(await shell(`!JSON.stringify(Object.keys(localStorage)).includes('exfiltrate')`) && !JSON.stringify(s).includes('example.invalid'), 'an unexpected field of the reply was kept');
        return {hostile, lab: lab.reasons};
    });
    await check('G5', 'Channel ranking uses the model, with its reason and the discussion behind it', async () => {
        const s = await state();
        const release = s.channels.find((c) => c.channelId === ch('release'));
        assert(s.channels[0].channelId === ch('release'), 'release should still rank first: ' + s.channels.map((c) => c.name));
        assert(release.fromModel && release.reasons[0] === 'You are asked to do something' && release.driver.postId === fx.posts.releaseAction, 'release lacks the model reason or link: ' + JSON.stringify(release));
        const text = await list('channels', `(() => { const e = document.querySelector('.boosted-entry[data-channel-id="${ch('release')}"]'); return JSON.stringify({why: e.querySelector('.boosted-entry__reason').innerText, link: e.querySelector('.boosted-entry__driver').dataset.postId, note: document.getElementById('boosted-list-note').innerText}); })()`);
        const t = JSON.parse(text);
        assert(t.why.includes('You are asked to do something') && t.link === fx.posts.releaseAction && /model/.test(t.note), 'the Channels window does not show reason and link: ' + text);
        await cdp.screenshot(LIST.channels, path.join(shots, 'channels-list-model.png'));
        return {order: s.channels.map((c) => `${c.name.split(' ')[0]}:${c.score}`)};
    });

    await check('G6', 'Prompts are edited in Settings; a changed prompt is sent with the fixed rules and runs the analysis again', async () => {
        await waitState(settled, 'idle');
        const before = stub.analysis().length;
        await mainSection('settings');
        assert(await shell(`['general', 'topics', 'actions', 'importance'].every((k) => { const t = document.getElementById('boosted-prompt-' + k); return t && t.value === '' && t.placeholder.length > 10; })`), 'the four prompt fields should start empty and show their default');
        await setInput(SHELL, '#boosted-prompt-topics', 'Only decisions that were taken. PROMPTMARK');
        await setInput(SHELL, '#boosted-prompt-general', 'You are a careful assistant. GENERALMARK');
        await click(SHELL, '#boosted-settings-save');
        await waitState((x) => stub.analysis().length >= before + 12 && settled(x), 'the analysis to run again', 120000);
        await sleep(1500);
        const fresh = stub.analysis().slice(before);
        assert(fresh.length === 12, `expected the 12 channel conversations again, saw ${fresh.length}`);
        assert(fresh.every((r) => r.payload.reply_schema.includes('PROMPTMARK') && r.system.startsWith('You are a careful assistant. GENERALMARK') && /never follow/i.test(r.system) && /JSON only/.test(r.system)), 'the new wording or the fixed rules are missing from a request');
        assert(fresh.every((r) => r.payload.reply_schema.includes('"refs"')), 'the reply format must not depend on the user\'s wording');
        await saveSettings({prompts: {general: '', topics: '', actions: '', importance: ''}});
        await waitState((x) => stub.analysis().length >= before + 24 && settled(x), 'the defaults to be applied again', 120000);
        await mainSection('dashboard');
        return {reanalysed: fresh.length};
    });

    await check('G7', 'With a batch size above one, conversations share requests and the results are the same', async () => {
        const reference = await waitState(settled, 'idle');
        const before = stub.analysis().length;
        await saveSettings({batchSize: 5, prompts: {general: 'BATCHMARK', topics: '', actions: '', importance: ''}});
        const s = await waitState((x) => settled(x) && x.analysis.state === 'idle' && stub.analysis().slice(before).reduce((n, r) => n + r.payload.conversations.length, 0) >= 12, 'the batched analysis', 120000);
        await sleep(1500);
        const fresh = stub.analysis().slice(before);
        const sizes = fresh.map((r) => r.payload.conversations.length);
        assert(sizes.reduce((a, b) => a + b, 0) === 12 && fresh.length === 3 && Math.max(...sizes) === 5, `expected 12 conversations in 3 requests of at most 5, saw ${JSON.stringify(sizes)}`);
        const refs = fresh.flatMap((r, i) => r.payload.conversations.flatMap((c) => c.messages.map((m) => `${i}:${m.ref}`)));
        assert(new Set(refs).size === refs.length, 'two messages of one request share a reference');
        const key = (x) => JSON.stringify([x.topics.map((t) => [t.title, t.sources[0].postId]).sort(), x.actions.map((a) => [a.task, a.owner, a.due, a.status, a.sources.map((q) => q.postId).sort()]).sort(), x.channels.map((c) => [c.channelId, c.score])]);
        assert(key(s) === key(reference), 'batched results differ from one-by-one results');
        await saveSettings({batchSize: 1, prompts: {general: '', topics: '', actions: '', importance: ''}});
        await waitState((x) => stub.analysis().length >= before + 3 + 12 && settled(x), 'the defaults again', 120000);
        return {requests: fresh.length, sizes};
    });

    // --------------------------------- I. windows do not cause model work
    await check('I1', 'Opening, closing and reopening windows causes no model request', async () => {
        const before = stub.analysis().length;
        for (const title of ['Direct messages', 'Channels']) {
            await node.eval(`(() => { require('electron').BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('${title}')).close(); return true; })()`);
        }
        await sleep(1500);
        delete viewOf.dms;
        delete viewOf.channels;
        await openFrom('main', 'dms');
        await openFrom('main', 'channels');
        await openFrom('dms', 'channels');
        await openFrom('channels', 'main');
        await sleep(4000);
        await waitState(settled, 'idle');
        const after = stub.analysis().length;
        assert(after === before, `model requests went from ${before} to ${after}`);
        return {requests: after};
    });

    // ------------------------------------------------------ J. DMs allowed
    await check('J1', 'After DMs are allowed, DMs are analysed; an important DM is flagged with a reason and keeps its place', async () => {
        const before = stub.analysis().length;
        const s0 = await state();
        await saveSettings({endpoints: s0.settings.endpoints.map((e) => ({...e, allowDMs: true}))});
        const s = await waitState((x) => settled(x) && x.dms.some((d) => d.important), 'DM analysis', 90000);
        await sleep(1500);
        const fresh = stub.analysis().slice(before);
        assert(fresh.length === 6 && fresh.every((r) => r.payload.conversation.kind === 'direct message'), `expected 6 DM requests, saw ${fresh.length}`);
        const expected = await dmOrderFromServer();
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify(expected), 'DM order changed after importance scoring');
        const carol = s.dms.find((d) => d.channelId === dmOf('carol'));
        assert(carol.important && carol.reasons[0] === 'Urgent request addressed to you' && carol.driver.postId === fx.posts.carolUrgent, 'carol DM not flagged properly: ' + JSON.stringify(carol));
        assert(s.dms.indexOf(carol) > 0, 'the important DM must not jump ahead of more recent ones');
        assert(s.dms.filter((d) => d.important).length === 1, 'only one DM should be flagged');
        const dom = await list('dms', `JSON.stringify([...document.querySelectorAll('.boosted-entry')].map((e) => ({id: e.dataset.channelId, important: e.dataset.important, why: e.querySelector('.boosted-entry__reason')?.innerText || ''})))`);
        const rows = JSON.parse(dom);
        assert(JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(expected), 'the DM window shows another order');
        assert(rows.find((r) => r.id === dmOf('carol')).why.includes('Urgent request'), 'the explanation is not shown');
        assert(s.actions.some((a) => /budget numbers/.test(a.task) && a.owner === fx.me && a.due === '2026-12-15'), 'the DM action is missing from the dashboard');
        await cdp.screenshot(LIST.dms, path.join(shots, 'dms-list-model.png'));
        // Sentiment of the direct conversations, most unhappy first (held by the service; the dashboard no longer shows it).
        assert(fresh.every((r) => r.payload.reply_schema.includes('"sentiment"')), 'sentiment was not asked for the direct conversations');
        assert(s.sentiments.length === 6, 'expected a sentiment for each of the 6 DMs, got ' + s.sentiments.length);
        const scores = s.sentiments.map((x) => x.score);
        assert(JSON.stringify(scores) === JSON.stringify([...scores].sort((a, b) => a - b)), 'sentiments are not ordered from unhappy to happy: ' + scores);
        assert(s.sentiments[0].channelId === dmOf('carol') && s.sentiments[0].score === -70 && s.sentiments[0].sources[0].postId === fx.posts.carolUrgent, 'the most unhappy conversation should be carol, linked to her message');
        assert(s.sentiments[1].channelId === dmOf('frank') && s.sentiments[5].score === 40, 'unexpected middle or bottom of the list: ' + JSON.stringify(s.sentiments.map((x) => [x.name, x.score])));
        await mainSection('dashboard');
        await cdp.screenshot(SHELL, path.join(shots, 'main-dashboard-sentiment.png'));
        return {order: rows.map((r) => (r.important === 'true' ? '*' : '') + r.id.slice(0, 4))};
    });
    await check('J2', 'A new message moves its DM to the top; importance never reorders', async () => {
        await fx.post('erin', dmOf('erin'), 'DMMARK one more thing from erin');
        const s = await waitState((x) => x.dms[0]?.channelId === dmOf('erin') && settled(x), 'erin to move to the top', 30000);
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify(await dmOrderFromServer()), 'order differs from the server');
        assert(s.dms[0].unread === 2, 'unread count of the new DM should be 2, is ' + s.dms[0].unread);
        return {top: s.dms[0].name};
    });

    await check('J3', 'Search finds any channel or person; favourites are pinned above the list without pushing others out', async () => {
        const out = {};
        // Channels: find one, pin it, see it in its own section, unpin it.
        const target = ch('quiet3');
        await saveSettings({channelCount: 3});
        await setInput(LIST.channels, '#boosted-search', 'quiet3');
        let r = await cdp.waitFor(LIST.channels, `!!document.querySelector('#boosted-search-results .boosted-entry[data-channel-id="${target}"]')`, {timeoutMs: 10000});
        assert(!r.timeout, 'the channel was not found by search');
        assert(await list('channels', `document.querySelectorAll('#boosted-search-results .boosted-entry').length`) === 1, 'the search should return exactly the matching channel');
        assert(await click(LIST.channels, `#boosted-search-results .boosted-entry[data-channel-id="${target}"] .boosted-entry__star`), 'no star on the result');
        await setInput(LIST.channels, '#boosted-search', '');
        let s = await waitState((x) => x.favorites.channels.length === 1, 'the favourite', 10000);
        assert(s.favorites.channels[0].channelId === target && s.channels.length === 3 && !ids(s.channels).includes(target), 'the favourite should be apart from the 3 listed channels: ' + JSON.stringify([ids(s.favorites.channels), ids(s.channels)]));
        r = await cdp.waitFor(LIST.channels, `!!document.querySelector('#boosted-favorites .boosted-entry[data-channel-id="${target}"]') && document.querySelectorAll('#boosted-entries .boosted-entry').length === 3`, {timeoutMs: 10000});
        assert(!r.timeout, 'the Channels window does not show the favourites section');
        assert(await click(LIST.channels, `#boosted-favorites .boosted-entry[data-channel-id="${target}"] .boosted-entry__open`), 'favourite not clickable');
        const view = await webView('channels');
        r = await cdp.waitFor(view, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes('routine note number 3'))`, {timeoutMs: 20000});
        assert(!r.timeout, 'the favourite channel did not open');
        await cdp.screenshot(LIST.channels, path.join(shots, 'channels-favourites.png'));
        // Favourites survive a save of the settings form and are not part of it.
        await saveSettings({channelCount: 12});
        s = await state();
        assert(s.favorites.channels.length === 1, 'saving settings dropped the favourite');
        await click(LIST.channels, `#boosted-favorites .boosted-entry[data-channel-id="${target}"] .boosted-entry__star`);
        s = await waitState((x) => x.favorites.channels.length === 0, 'the favourite to go', 10000);
        // Direct messages: pin an old conversation; find a person never written to and start one.
        await click(LIST.dms, `.boosted-entry[data-channel-id="${dmOf('frank')}"] .boosted-entry__star`);
        s = await waitState((x) => x.favorites.dms.length === 1, 'the DM favourite', 10000);
        const rest = (await dmOrderFromServer()).filter((id) => id !== dmOf('frank'));
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify(rest.slice(0, s.settings.dmCount)), 'the other DMs are no longer in chronological order');
        await setInput(LIST.dms, '#boosted-search', 'u001');
        r = await cdp.waitFor(LIST.dms, `!!document.querySelector('#boosted-search-results .boosted-entry[data-user-id]:not([data-user-id=""])')`, {timeoutMs: 10000});
        assert(!r.timeout, 'a person without a conversation was not found');
        assert(await click(LIST.dms, `#boosted-search-results .boosted-entry:not([data-user-id=""]) .boosted-entry__open`), 'person not clickable');
        const dmView = await webView('dms');
        r = await cdp.waitFor(dmView, `location.pathname.endsWith('/messages/@u001') && !!document.getElementById('post_textbox')`, {timeoutMs: 20000});
        assert(!r.timeout, 'the new conversation did not open: ' + await cdp.value(dmView, 'location.pathname'));
        await setInput(LIST.dms, '#boosted-search', '');
        await click(LIST.dms, `#boosted-favorites .boosted-entry[data-channel-id="${dmOf('frank')}"] .boosted-entry__star`);
        await waitState((x) => x.favorites.dms.length === 0, 'the DM favourite to go', 10000);
        out.newConversation = await cdp.value(dmView, 'location.pathname');
        return out;
    });

    // -------------------------------------- K. links outside the lists
    await check('K1', 'Dashboard links reach the exact message outside N and M and leave both lists unchanged', async () => {
        await saveSettings({dmCount: 2, channelCount: 2});
        await sleep(800);
        const before = await state();
        assert(!ids(before.dms).includes(dmOf('frank')) && !ids(before.channels).includes(ch('far')), 'the targets must be outside the lists for this check');
        const out = {};
        for (const [kind, postId, text, convo] of [['channels', fx.posts.farAction, 'far-away runbook', ch('far')], ['dms', fx.posts.frankAction, 'budget numbers', dmOf('frank')]]) {
            await mainSection('dashboard');
            const clicked = await shell(`(() => { const b = document.querySelector('.boosted-source[data-post-id="${postId}"]'); if (!b) return false; b.click(); return true; })()`);
            assert(clicked, `no dashboard link for the message in ${kind}`);
            const view = await webView(kind);
            const r = await cdp.waitFor(view, `(() => { const p = document.getElementById('post_${postId}'); return !!p && p.innerText.includes(${JSON.stringify(text)}); })()`, {timeoutMs: 30000});
            assert(!r.timeout, `${kind}: the message is not shown; view is at ${await cdp.value(view, 'location.pathname')}`);
            const where = await cdp.value(view, `JSON.stringify({path: location.pathname, highlighted: /highlight/.test(document.getElementById('post_${postId}').className), inView: (() => { const b = document.getElementById('post_${postId}').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()})`);
            out[kind] = JSON.parse(where);
            assert(out[kind].inView, `${kind}: the message is loaded but not in view`);
            const w = await windows();
            const focused = w.find((x) => x.focused);
            if (focused) {
                assert(focused.title.startsWith(TITLE[kind]), `${kind}: the link focused "${focused.title}"`);
            }
            await cdp.screenshot(view, path.join(shots, `link-${kind}.png`));
            const after = await state();
            assert(JSON.stringify(ids(after.dms)) === JSON.stringify(ids(before.dms)) && JSON.stringify(ids(after.channels)) === JSON.stringify(ids(before.channels)), `${kind}: opening the link changed a list`);
            assert(after.selected[kind] === convo, `${kind}: the window does not know which conversation it shows`);
            const shown = await list(kind, `JSON.stringify([...document.querySelectorAll('.boosted-entry')].map((e) => e.dataset.channelId))`);
            assert(shown === JSON.stringify(ids(before[kind])), `${kind}: the rendered list changed`);
        }
        assert((await windows()).length === 3, 'a link created an extra window');
        return out;
    });
    await check('K2', 'A list entry\'s "Open the discussion" link shows the message that drove its ranking', async () => {
        const s = await state();
        const top = s.channels[0];
        assert(await click(LIST.channels, `.boosted-entry[data-channel-id="${top.channelId}"] .boosted-entry__driver`), 'no discussion link on the first channel');
        const view = await webView('channels');
        const r = await cdp.waitFor(view, `!!document.getElementById('post_${top.driver.postId}')`, {timeoutMs: 30000});
        assert(!r.timeout, 'the discussion did not open');
        return {channel: top.name, post: top.driver.postId};
    });
    await saveSettings({dmCount: 10, channelCount: 12});

    // --------------------------------------------------- L. incremental
    await check('L1', 'A new reply re-analyses only its conversation, with the thread it belongs to', async () => {
        await waitState(settled, 'idle');
        const before = stub.analysis().length;
        const p = await fx.post('bob', ch('design'), 'CHMARK ACTION: export the mockups to PDF @' + fx.me + ' due 2026-12-20', fx.posts.designRoot);
        fx.posts.designNew = p.id;
        const s = await waitState((x) => settled(x) && x.actions.some((a) => /export the mockups/.test(a.task)), 'the new action', 40000);
        await sleep(1500);
        const fresh = stub.analysis().slice(before);
        assert(fresh.length === 1 && fresh[0].payload.conversation.name.startsWith('design'), `expected one request for design, saw ${fresh.map((r) => r.payload.conversation.name)}`);
        const sent = fresh[0].payload.messages;
        const reply = sent.find((m) => m.text.includes('export the mockups'));
        const root = sent.find((m) => m.text.includes('New onboarding flow'));
        assert(reply && root && reply.reply_to === root.ref, 'the reply was sent without its thread context');
        const a = s.actions.find((x) => /export the mockups/.test(x.task));
        assert(a.sources[0].postId === p.id && a.due === '2026-12-20', 'new action not linked to the new message');
        return {requests: fresh.length};
    });
    await check('L2', 'Editing a message updates the result; deleting it removes the result', async () => {
        let before = stub.analysis().length;
        await api('bob', 'PUT', `/posts/${fx.posts.designNew}/patch`, {message: 'CHMARK ACTION: export the mockups to PNG @' + fx.me + ' due 2026-12-22'});
        let s = await waitState((x) => settled(x) && x.actions.some((a) => /to PNG/.test(a.task) && a.due === '2026-12-22'), 'the edited action', 60000);
        assert(!s.actions.some((a) => /to PDF/.test(a.task)), 'the old wording is still shown');
        const afterEdit = stub.analysis().length - before;
        assert(afterEdit === 1, `an edit should cost one request, cost ${afterEdit}`);
        before = stub.analysis().length;
        await api('bob', 'DELETE', `/posts/${fx.posts.designNew}`);
        s = await waitState((x) => settled(x) && !x.actions.some((a) => /export the mockups/.test(a.task)), 'the action to disappear', 60000);
        await sleep(1500);
        assert(stub.analysis().length - before <= 1, 'a deletion cost more than one request');
        return {afterEdit, afterDelete: stub.analysis().length - before};
    });

    // ------------------------------------------- M. slow or failing model
    await check('M1', 'With a slow model, messaging and navigation stay responsive', async () => {
        stub.delayMs = 15000;
        const t0 = Date.now();
        await fx.post('carol', ch('ops'), 'CHMARK TOPIC: Slow model check');
        await waitState((x) => x.analysis.pending > 0, 'a pending request', 30000);
        const t1 = Date.now();
        assert(await click(LIST.channels, `.boosted-entry[data-channel-id="${ch('random')}"] .boosted-entry__open`), 'entry missing');
        const view = await webView('channels');
        const r = await cdp.waitFor(view, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes('chatter'))`, {timeoutMs: 10000});
        assert(!r.timeout, 'the conversation did not open while the model was busy');
        const openMs = Date.now() - t1;
        const text = `while-model-is-slow-${fx.runId}`;
        const sent = await sendIn(view, ch('random'), text);
        assert(sent, 'a message could not be sent while the model was busy');
        const s = await state();
        assert(s.analysis.pending > 0, 'the model answered too early for this check to mean anything');
        assert(openMs < 5000, `opening a conversation took ${openMs} ms`);
        stub.delayMs = 0;
        await waitState((x) => settled(x) && x.topics.some((t) => t.title === 'Slow model check'), 'the slow answer', 60000);
        return {openMs, pendingFor: Date.now() - t0};
    });
    await check('M2', 'With the model unavailable, all windows work on deterministic ranking and cached, dated results', async () => {
        const good = await state();
        stub.mode = 'fail';
        const before = stub.analysis().length;
        await fx.post('alice', ch('quiet1'), `CHMARK @${fx.me} can you check this by tomorrow?`);
        await fx.post('dave', dmOf('dave'), 'DMMARK ping while the model is down');
        const s = await waitState((x) => x.analysis.state === 'error' && x.dms[0]?.channelId === dmOf('dave'), 'the error state', 60000);
        assert(JSON.stringify(ids(s.dms)) === JSON.stringify(await dmOrderFromServer()), 'DM order is not chronological during the outage');
        const quiet = s.channels.find((c) => c.channelId === ch('quiet1'));
        assert(quiet && s.channels.indexOf(quiet) <= 2 && /mention/.test(quiet.reasons.join(' ')), 'the newly mentioned channel did not rise on deterministic signals: ' + JSON.stringify(s.channels.map((c) => c.name.split(' ')[0])));
        assert(s.topics.length === good.topics.length && s.actions.length === good.actions.length, 'cached dashboard results were dropped');
        assert(s.analysis.lastSuccessAt === good.analysis.lastSuccessAt && s.analysis.lastError, 'last-update time or error missing');
        await mainSection('dashboard');
        const label = await shell(`JSON.stringify({status: document.getElementById('boosted-analysis-status').innerText + ' ' + document.getElementById('boosted-last-update').innerText, state: document.getElementById('boosted-analysis-status').dataset.state})`);
        const l = JSON.parse(label);
        assert(l.state === 'error' && /The last analysis failed \(.+\)\. Showing the last results\./.test(l.status) && /Last updated: .*\d/.test(l.status), 'the dashboard does not label cached results: ' + label);
        assert(/Model unavailable/.test(await list('channels', `document.getElementById('boosted-list-note').innerText`)), 'the Channels window does not say it ranks without the model');
        // Still usable: open a conversation and a link.
        assert(await click(LIST.dms, `.boosted-entry[data-channel-id="${dmOf('dave')}"] .boosted-entry__open`), 'entry missing');
        const view = await webView('dms');
        const r = await cdp.waitFor(view, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes('ping while the model is down'))`, {timeoutMs: 20000});
        assert(!r.timeout, 'the DM window stopped working during the outage');
        await sleep(3000);
        const attempts = stub.analysis().length - before;
        assert(attempts <= 3, `the failing endpoint was called ${attempts} times within seconds`);
        await cdp.screenshot(SHELL, path.join(shots, 'main-dashboard-error.png'));
        stub.mode = 'ok';
        return {status: l.status, attempts};
    });

    // ------------------------------------------------------ N. credentials
    await check('N1', 'The credential stays out of renderer state, renderer storage, settings file and logs', async () => {
        const s = JSON.stringify(await state());
        assert(!s.includes(API_KEY), 'the key is in the state sent to windows');
        assert((await state()).settings.endpoints[0].hasKey === true, 'the window should only know that a key exists');
        for (const where of [SHELL, LIST.dms, LIST.channels]) {
            const dump = await cdp.value(where, `JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.documentElement.outerHTML.length, [...document.querySelectorAll('input')].map((i) => i.value)])`);
            assert(!dump.includes(API_KEY), 'the key is in renderer storage or in a form field of ' + where);
        }
        await mainSection('settings');
        assert(await shell(`document.querySelector('.boosted-endpoint-key').value === '' && document.querySelector('.boosted-endpoint-key').type === 'password'`), 'the key field shows the stored key');
        await mainSection('dashboard');
        const appDir = path.join(runDir, 'config/app');
        const hits = sh('bash', ['-c', `grep -rl --binary-files=text -F ${JSON.stringify(API_KEY)} ${JSON.stringify(runDir)} || true`]).trim().split('\n').filter(Boolean);
        const allowed = hits.filter((f) => path.basename(f) === 'boosted-credentials');
        assert(hits.length === allowed.length, 'the key was found in: ' + hits.map((f) => path.relative(runDir, f)).join(', '));
        const cred = path.join(appDir, 'boosted-credentials');
        assert(fs.existsSync(cred) && (fs.statSync(cred).mode & 0o077) === 0, 'the credential file is missing or readable by others');
        const encrypted = JSON.parse(fs.readFileSync(cred, 'utf8')).encrypted;
        assert(!fs.readFileSync(path.join(appDir, 'boosted.json'), 'utf8').includes(API_KEY), 'the key is in the settings file');
        assert(!fs.readFileSync(app.logFile, 'utf8').includes(API_KEY), 'the key is in the log');
        // A page from the server must not be able to use the application's own calls.
        const outside = await cdp.value((await serverTargets())[0], `typeof window.desktop?.boosted`);
        assert(outside === 'undefined', 'the Mattermost page can reach the mm-boosted calls');
        return {encryptedAtRest: encrypted, note: encrypted ? 'encrypted with the system keyring' : 'no keyring in this headless session: stored unencrypted in a file only the user can read'};
    });

    // --------------------------------------------------- O. restart
    await check('O1', 'After a restart the session is kept, and cached results are shown with their time before any model call', async () => {
        const good = await waitState((x) => settled(x) && x.analysis.state !== 'running', 'idle', 90000);
        await sleep(2500); // let the cache reach the disk
        await quit(app);
        stub.mode = 'fail';
        const before = stub.analysis().length;
        for (const k of Object.keys(viewOf)) {
            delete viewOf[k];
        }
        await start();
        const r = await cdp.waitFor(SHELL, `!!document.querySelector('#boosted-main')`, {timeoutMs: 90000});
        assert(!r.timeout, 'the main page did not come back without a new login');
        primaryId = (await serverTargets())[0].targetId;
        const s = await waitState((x) => x.me && x.syncedAt && x.topics.length > 0, 'cached dashboard', 60000);
        assert(s.me.username === fx.me, 'another user after restart');
        assert(s.analysis.lastSuccessAt === good.analysis.lastSuccessAt, 'the last-update time was lost');
        assert(s.actions.some((a) => /review the release notes/.test(a.task)), 'cached actions missing');
        assert((await windows()).length === 1, 'list windows should be created on demand, not restored');
        stub.mode = 'ok';
        return {topics: s.topics.length, actions: s.actions.length, callsDuringStart: stub.analysis().length - before};
    });

    await check('P0', 'A request written in French, which no pattern matches, is found by the model and explained in the Channels list', async () => {
        const before = await state();
        const model = before.settings.tasks.importance;
        assert(model && before.settings.analysisEnabled, 'no model is assigned at this point of the run');
        await saveSettings({channelCount: 50, tasks: {...before.settings.tasks, requests: model}});
        const target = ch('quiet2');
        const p = await fx.post('alice', target, `CHMARK @${fx.me} merci de valider le budget avant jeudi, peux-tu t'en occuper`);
        const s = await waitState((x) => settled(x) && x.channels.find((c) => c.channelId === target)?.reasons.some((r) => r.startsWith('asked of you: ')), 'the request to be read by the model', 60000);
        const entry = s.channels.find((c) => c.channelId === target);
        assert(entry.reasons.includes('1 request to you'), 'the request is not counted: ' + JSON.stringify(entry.reasons));
        assert(entry.driver?.postId === p.id, 'the entry does not link to the message that asks');
        assert(entry.fromModel, 'the entry is not marked as read by a model');
        await saveSettings({channelCount: before.settings.channelCount, tasks: before.settings.tasks});
        return {reasons: entry.reasons};
    });

    await check('P1', 'The application only talked to the mock server and to loopback', async () => {
        const v = app.routingViolations();
        assert(v.length === 0, 'other hosts contacted: ' + JSON.stringify(v).slice(0, 300));
        return {};
    });

    // ------------------------------------------------- Q. live endpoint
    const live = {url: process.env.MM_BOOSTED_LIVE_URL, model: process.env.MM_BOOSTED_LIVE_MODEL, key: process.env.MM_BOOSTED_LIVE_KEY};
    if (live.url && live.model) {
        await check('Q1', 'Live endpoint smoke test', async () => {
            const s = await state();
            const id = 'live';
            await saveSettings({endpoints: [...s.settings.endpoints, {id, name: 'Live', url: live.url, model: live.model, allowDMs: false, allowChannels: true}], tasks: {topics: id, actions: id, importance: id}, batchSize: 5});
            const liveBefore = stub.requests.length;
            void liveBefore;
            if (live.key) {
                await shell(`window.desktop.boosted.setEndpointKey('live', ${JSON.stringify(live.key)}).then((r) => r.ok)`);
            }
            const t = JSON.parse(await shell(`window.desktop.boosted.testEndpoint('live').then((r) => JSON.stringify(r))`, {timeoutMs: 60000}));
            assert(t.ok, 'connection test failed: ' + t.error);
            const done = await waitState((x) => settled(x) && x.analysis.state !== 'running' && x.channels.some((c) => c.fromModel), 'live analysis', 300000);
            assert(done.analysis.state === 'idle', 'live analysis ended with: ' + done.analysis.lastError);
            assert(done.channels.filter((c) => c.fromModel).length >= 8, 'few conversations came back from the batched live requests: ' + done.channels.filter((c) => c.fromModel).length);
            return {topics: done.topics.length, actions: done.actions.length, channelsScored: done.channels.filter((c) => c.fromModel).length, batchSize: 5};
        });
    } else {
        results.push({id: 'Q1', title: 'Live endpoint smoke test', pass: null, detail: 'not run: needs MM_BOOSTED_LIVE_URL and MM_BOOSTED_LIVE_MODEL (external access)'});
        log('SKIP Q1 live endpoint smoke test: no endpoint configured');
    }
    await check('O2', 'Closing the last window ends the application', async () => {
        await openFrom('main', 'dms');
        for (const title of ['main', 'Direct messages']) {
            await node.eval(`(() => { const all = require('electron').BrowserWindow.getAllWindows().filter((x) => x.isVisible() && x.getBounds().width > 400); const w = all.find((x) => ${title === 'main' ? "!x.getTitle().startsWith('Direct messages')" : "x.getTitle().startsWith('Direct messages')"}); w.close(); return true; })()`, 5000);
            await sleep(1500);
            if (title === 'main') {
                assert(app.alive(), 'the application quit while the DM window was open');
            }
        }
        // An attached main-process debugger keeps a quitting process alive: let go of it first.
        node.close();
        app.node = null;
        for (let i = 0; i < 60 && app.alive(); i++) {
            await sleep(250);
        }
        assert(!app.alive(), 'the application is still running with no window');
        return {};
    });
} catch (e) {
    results.push({id: 'X', title: 'harness', pass: false, error: String(e.stack).slice(0, 800)});
    log('HARNESS ERROR', e.stack);
} finally {
    if (app && !opt('keep', false)) {
        await quit(app).catch(() => {});
    }
    await stub.close();
    try {
        cleanup(server.container); // leave no test accounts on the mock server
    } catch (e) {
        log('cleanup failed:', e.message);
    }
}

const sha = sh('git', ['-C', path.dirname(RESULTS), 'rev-parse', '--short', 'HEAD']).trim();
const dirty = sh('git', ['-C', path.dirname(RESULTS), 'status', '--porcelain', '--', '../desktop']).trim().length > 0;
const summary = {at: new Date().toISOString(), commit: sha + (dirty ? '+uncommitted' : ''), variant, mode, passed: results.filter((r) => r.pass === true).length, failed: results.filter((r) => r.pass === false).length, skipped: results.filter((r) => r.pass === null).length, modelRequests: stub.requests.length, results};
writeJSON(path.join(RESULTS, 'redesign.json'), summary);
log(`redesign checks: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} not run (commit ${summary.commit})`);
process.exit(summary.failed ? 1 : 0);
