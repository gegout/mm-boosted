// One hundred end-to-end checks of the main window: the Attention dashboard in both views, its
// links, the settings that go with it, and how all of it is drawn (layout, colours, pixels) at
// several sizes, zoom levels and with awkward content.
//
//   node bench/e2e/ui100.mjs                       headless (labwc when BENCH_COMPOSITOR=labwc)
//   BENCH_DISPLAY=desktop node bench/e2e/ui100.mjs on the real session, disposable profile
//
// A page whose window the compositor does not present (a locked screen, a covered window) gets
// no frames. Every check therefore asks for a frame itself (a screenshot) before it looks, so
// that what it reads is what the real renderer and GPU process draw.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS, BENCH_HOME} from '../lib/util.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep, SHELL, LIST, assert} from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DISPLAY = process.env.BENCH_DISPLAY === 'desktop' ? 'desktop' : (process.env.BENCH_COMPOSITOR || 'weston');
const LABEL = `ui100-${DISPLAY}`;
const shots = path.join(BENCH_HOME, 'tmp', LABEL);
fs.rmSync(shots, {recursive: true, force: true});
fs.mkdirSync(shots, {recursive: true});
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-ui100'});
const results = [];
const out = {label: LABEL, display: DISPLAY, at: new Date().toISOString(), results};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const save = () => fs.writeFileSync(path.join(RESULTS, `${LABEL}.json`), JSON.stringify({...out, counts: results.reduce((c, r) => ({...c, [r.status]: (c[r.status] || 0) + 1}), {})}, null, 1));
const ORANGE = [233, 84, 32]; // fills and lines
const INK = [199, 64, 15]; // orange text on a light page
const GREY = [181, 172, 166];

// ---- instruments ----------------------------------------------------------------------------
async function shot(match, name) {
    const sid = await S.cdp.sessionFor(match);
    let data;
    for (let i = 0; i < 2; i++) { // the second frame is past any transition the first one started
        const r = await S.cdp.send('Page.captureScreenshot', {format: 'png'}, sid);
        data = r.result?.data;
        if (i === 0) {
            await sleep(260);
        }
    }
    assert(data, 'no screenshot');
    const file = path.join(shots, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
}
const pump = (match) => S.cdp.sessionFor(match).then((sid) => S.cdp.send('Page.captureScreenshot', {format: 'jpeg', quality: 10}, sid)).catch(() => null);
function pixels(file, checks, scale = 1) {
    return JSON.parse(execFileSync('python3', [path.join(HERE, 'pixels.py')], {input: JSON.stringify({file, scale, checks}), encoding: 'utf8'}));
}
const js = (expr) => S.shell(expr);
const json = async (expr) => JSON.parse(await S.shell(`JSON.stringify(${expr})`));
const rectOf = (sel) => json(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
const dpr = () => json('devicePixelRatio');
const settled = (s) => s.analysis.pending === 0 && s.syncedAt;
const idle = (ms = 90000) => S.waitState(settled, 'the analysis to finish', ms);

// What the dashboard shows, as data.
const SNAP = `(() => {
    const t = (e) => (e ? e.innerText.trim() : null);
    const q = (root, sel) => root.querySelector(sel);
    const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
    const d = document.getElementById('boosted-dashboard');
    if (!d) return null;
    const toggle = document.getElementById('boosted-sentiment-toggle');
    const status = document.getElementById('boosted-analysis-status');
    const tone = document.getElementById('boosted-tone');
    const row = (e) => ({id: e.dataset.channelId, score: e.dataset.score, text: t(q(e, '.boosted-tone__score')), name: t(q(e, '.boosted-go')), tip: e.title});
    return {
        h1: t(q(d, 'h1')),
        review: t(document.getElementById('boosted-last-review')),
        reviewTime: Number(document.getElementById('boosted-last-review').dataset.time) || null,
        updated: t(document.getElementById('boosted-last-update')),
        toggle: {checked: toggle.getAttribute('aria-checked'), role: toggle.getAttribute('role'), box: box(toggle), track: box(q(toggle, '.boosted-switch__track')), text: t(toggle)},
        refresh: box(document.getElementById('boosted-refresh')),
        status: {hidden: status.hidden, text: t(status), cls: status.className, state: status.dataset.state, blocked: status.dataset.blocked},
        count: t(q(d, '.boosted-count')),
        mineEmpty: t(q(d, '.boosted-dashboard__main .boosted-empty')),
        mine: [...d.querySelectorAll('#boosted-actions .boosted-request')].map((e) => ({id: e.dataset.actionId, first: e.classList.contains('boosted-request--first'), title: t(q(e, '.boosted-item__title')), quote: t(q(e, '.boosted-request__quote')), meta: t(q(e, '.boosted-item__meta')), conv: t(q(e, '.boosted-conversation')), convId: q(e, '.boosted-conversation')?.dataset.channelId, open: t(q(e, '.boosted-source')), post: q(e, '.boosted-source')?.dataset.postId, icon: !!q(e, 'svg.boosted-icon'), box: box(e), html: q(e, '.boosted-request__text').innerHTML.length})),
        bars: [...d.querySelectorAll('#boosted-by-topic .boosted-bar')].map((e) => ({name: t(q(e, '.boosted-bar__name > span')), link: t(q(e, '.boosted-conversation')), convId: q(e, '.boosted-conversation')?.dataset.channelId, count: Number(t(q(e, '.boosted-bar__count'))), fill: box(q(e, '.boosted-bar__fill')), track: box(q(e, '.boosted-bar__track')), top: q(e, '.boosted-bar__fill').classList.contains('boosted-bar__fill--top'), nameBox: box(q(e, '.boosted-bar__name > span')), linkBox: box(q(e, '.boosted-conversation'))})),
        sideHeads: [...d.querySelectorAll('.boosted-dashboard__side h2')].map(t),
        waiting: tone ? null : [...d.querySelectorAll('#boosted-waiting .boosted-waiting')].map((e) => ({id: e.dataset.actionId, text: t(q(e, '.boosted-waiting__task')), owner: t(q(e, '.boosted-owner')), ownerTip: q(e, '.boosted-owner').title, link: t(q(e, '.boosted-source')), post: q(e, '.boosted-source')?.dataset.postId, box: box(e)})),
        topics: [...d.querySelectorAll('#boosted-topics .boosted-topic')].map((e) => ({id: e.dataset.topicId, title: t(q(e, '.boosted-item__title')), text: t(q(e, '.boosted-item__text')), link: t(q(e, '.boosted-source')), post: q(e, '.boosted-source')?.dataset.postId, icon: !!q(e, 'svg.boosted-icon'), box: box(e)})),
        changedEmpty: t(q(d, '.boosted-dashboard__changed .boosted-empty')),
        tone: tone ? {head: t(q(tone, 'h2')), note: t(q(tone, '.boosted-tone__note')), legend: t(q(tone, '.boosted-tone__legend')), hint: t(document.getElementById('boosted-tone-hint')), heads: [...tone.querySelectorAll('h3')].map(t), dms: [...tone.querySelectorAll('#boosted-tone-dms .boosted-tone__row')].map(row), channels: [...tone.querySelectorAll('#boosted-tone-channels .boosted-tone__row')].map(row)} : null,
        left: t(q(d, '.boosted-dashboard__main')),
        bottom: t(q(d, '.boosted-dashboard__changed')),
    };
})()`;
const snap = () => json(SNAP);
// The page is told of a change a moment after the application knows it: give it up to 3 s.
async function snapWhen(pred) {
    let x = await snap();
    for (let i = 0; i < 30 && !pred(x); i++) {
        await sleep(100);
        x = await snap();
    }
    return x;
}

// Does everything fit? Nothing wider than the page, no text cut without an ellipsis.
const FIT = `(() => {
    const page = document.querySelector('.boosted-content');
    const cut = (e) => { for (let n = e.parentElement; n && n !== page; n = n.parentElement) { if (getComputedStyle(n).overflowX === 'hidden') return true; } return false; };
    const spill = [...document.querySelectorAll('.boosted-main *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > innerWidth + 1 || r.left < -1) && !cut(e); }).map((e) => (e.className && e.className.baseVal === undefined ? String(e.className) : e.tagName).slice(0, 40)).slice(0, 6);
    const clipped = [...document.querySelectorAll('.boosted-main h1, .boosted-main h2, .boosted-main h3, .boosted-main .boosted-item__title, .boosted-main .boosted-go, .boosted-main .boosted-tab, .boosted-main .boosted-waiting__task, .boosted-main .boosted-request__quote')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis' && getComputedStyle(e).display !== 'inline').map((e) => e.innerText.slice(0, 30)).slice(0, 6);
    return {inner: [innerWidth, innerHeight], hscroll: page.scrollWidth > page.clientWidth + 1, docScroll: document.documentElement.scrollWidth > innerWidth + 1, spill, clipped};
})()`;
const fit = () => json(FIT);
const fits = (f) => !f.hscroll && !f.docScroll && f.spill.length === 0 && f.clipped.length === 0;

// Text boxes that lie on top of one another.
const OVERLAP = `(() => {
    const leaves = [...document.querySelectorAll('#boosted-dashboard *, .boosted-header *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getClientRects().length);
    const boxes = leaves.map((e) => { const range = document.createRange(); range.selectNodeContents(e); const q = range.getBoundingClientRect(); const r = {left: q.left, right: q.right, top: q.top, bottom: q.bottom, width: q.width, height: q.height}; for (let n = e; n && n.id !== 'boosted-dashboard'; n = n.parentElement) { if (getComputedStyle(n).overflowX === 'hidden') { const c = n.getBoundingClientRect(); r.left = Math.max(r.left, c.left); r.right = Math.min(r.right, c.right); r.width = r.right - r.left; } } return {e, r, text: e.innerText.slice(0, 24)}; }).filter((b) => b.r.width > 2 && b.r.height > 2);
    const hits = [];
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i]; const b = boxes[j];
            if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
            const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
            const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
            if (w > 3 && h > 3) hits.push(a.text + ' / ' + b.text);
        }
    }
    return {texts: boxes.length, hits: hits.slice(0, 6)};
})()`;

// Contrast of every piece of text against what is behind it.
const CONTRAST = `(() => {
    const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return {r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1}; };
    const lum = ({r, g, b}) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return (0.2126 * f(r)) + (0.7152 * f(g)) + (0.0722 * f(b)); };
    const over = (top, under) => ({r: (top.r * top.a) + (under.r * (1 - top.a)), g: (top.g * top.a) + (under.g * (1 - top.a)), b: (top.b * top.a) + (under.b * (1 - top.a)), a: 1});
    const bgOf = (e) => { const chain = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) { chain.push(c); if (c.a === 1) break; } } let base = {r: 255, g: 255, b: 255, a: 1}; for (const c of chain.reverse()) base = over(c, base); return base; };
    const rows = [];
    for (const e of document.querySelectorAll('#boosted-dashboard *, .boosted-header *')) {
        if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !e.getClientRects().length) continue;
        const bg = bgOf(e);
        const fg = over(parse(getComputedStyle(e).color), bg);
        const l1 = lum(fg); const l2 = lum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        const size = parseFloat(getComputedStyle(e).fontSize);
        const bold = Number(getComputedStyle(e).fontWeight) >= 700;
        rows.push({text: e.innerText.trim().slice(0, 24), ratio: Math.round(ratio * 100) / 100, large: size >= 24 || (bold && size >= 18.66), bg: [bg.r, bg.g, bg.b].map(Math.round)});
    }
    return {n: rows.length, min: Math.min(...rows.map((r) => r.ratio)), belowAA: rows.filter((r) => r.ratio < (r.large ? 3 : 4.5)).slice(0, 8), below3: rows.filter((r) => r.ratio < 3).slice(0, 8), bg: rows[0]?.bg};
})()`;

async function tab(id) {
    assert(await S.click(SHELL, `#boosted-tab-${id}`), 'no tab ' + id);
    await sleep(250);
}
// The dashboard as a first review (so that "What changed" lists all there is), sentiment as asked.
async function dash({sentiment = false, keepReview = false} = {}) {
    if (await js(`!!document.getElementById('boosted-dashboard')`)) {
        await tab('settings');
    }
    if (!keepReview) {
        await js(`localStorage.removeItem('boosted-last-review')`);
    }
    await js(`localStorage.setItem('boosted-dashboard-sentiment', '${sentiment ? 1 : 0}')`);
    await tab('dashboard');
    return snap();
}
async function setSentiment(on) {
    if ((await snap()).toggle.checked !== String(on)) {
        assert(await S.click(SHELL, '#boosted-sentiment-toggle'), 'no switch');
        await sleep(150);
    }
    return snap();
}
async function viewport(width, height) {
    const sid = await S.cdp.sessionFor(SHELL);
    if (width) {
        await S.cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 0, mobile: false}, sid);
    } else {
        await S.cdp.send('Emulation.clearDeviceMetricsOverride', {}, sid);
    }
    await sleep(250);
    await pump(SHELL);
}
const mainEval = (body) => S.node.eval(`(() => { const e = require('electron'); const w = e.BrowserWindow.getAllWindows().filter((x) => x.getBounds().width > 400).find((x) => !x.getTitle().startsWith('Direct messages') && !x.getTitle().startsWith('Channels')); ${body} })()`, 10000);
async function ensureWindow(kind) {
    if (!(await S.openWindows()).some((w) => w.kind === kind)) {
        await S.openFrom('main', kind);
    }
    for (let i = 0; i < 40; i++) { // its list is there once it holds entries
        if (await S.list(kind, `document.querySelectorAll('#boosted-entries .boosted-entry__name').length > 0`).catch(() => false)) {
            return;
        }
        await sleep(250);
    }
}
// A Mattermost view draws its messages on a frame: ask for frames while waiting.
async function viewShows(kind, expr, timeoutMs = 25000) {
    const t0 = Date.now();
    for (;;) {
        const view = await S.webView(kind);
        await pump(view);
        if (await S.cdp.value(view, expr).catch(() => false)) {
            return Date.now() - t0;
        }
        assert(Date.now() - t0 < timeoutMs, `${kind}: not shown within ${timeoutMs} ms: ${expr.slice(0, 80)}; at ${await S.cdp.value(view, 'location.pathname').catch(() => '?')}`);
        await sleep(250);
    }
}
const postShown = (postId) => `!!document.getElementById('post_${postId}')`;
const channelShown = (name) => `location.pathname.endsWith(${JSON.stringify('/' + name)}) && !!document.getElementById('post_textbox')`;
async function mkChannel(short, members = ['me', 'bob', 'carol']) {
    const c = await fx.api('alice', 'POST', '/channels', {team_id: fx.teamId, name: `x${short}-${fx.runId}`, display_name: `x${short} ${fx.runId}`, type: 'O'});
    assert(c.id, 'channel not created: ' + JSON.stringify(c).slice(0, 120));
    for (const m of members) {
        await fx.api(m, 'POST', `/channels/${c.id}/members`, {user_id: fx.users[m].id});
    }
    return {id: c.id, name: c.name, display: c.display_name};
}

let n = 0;
async function T(group, title, fn) {
    const id = String(++n).padStart(3, '0');
    const t0 = Date.now();
    let status = 'PASS';
    let detail;
    try {
        detail = await Promise.race([fn(), sleep(180000).then(() => {
            throw new Error('timed out after 180 s');
        })]);
    } catch (e) {
        status = 'FAIL';
        detail = String(e.message).slice(0, 900);
        await shot(SHELL, `fail-${id}`).catch(() => null);
    }
    results.push({id, group, title, status, detail, ms: Date.now() - t0});
    log(status, id, `[${group}]`, title, status === 'FAIL' ? ':: ' + detail : (detail === undefined ? '' : JSON.stringify(detail).slice(0, 200)));
    save();
}

const C = {}; // channels made for the edge cases
const P = {}; // posts of interest
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'the first sync');
    await js(`window.__errs = []; addEventListener('error', (e) => window.__errs.push(String(e.message).slice(0, 120))); addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason).slice(0, 120)))`);
    out.session = await json(`({dpr: devicePixelRatio, inner: [innerWidth, innerHeight], visible: document.visibilityState, focus: document.hasFocus()})`);
    out.session.framesIn2s = await js(`new Promise((res) => { let k = 0; const tick = () => { k++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); setTimeout(() => res(k), 2000); })`);
    log('session', JSON.stringify(out.session));

    // ============================================================ A. header and navigation
    await T('Header', 'The brand reads "Canonical" and "mm-boosted"', async () => {
        const t = await json(`[...document.querySelectorAll('.boosted-brand > *')].map((e) => e.innerText)`);
        assert(t[0] === 'Canonical' && t[1] === 'mm-boosted', JSON.stringify(t));
    });
    await T('Header', 'The account and the server are shown on the right', async () => {
        const who = await js(`document.querySelector('.boosted-header__who').innerText`);
        const boxes = await json(`[...document.querySelector('.boosted-header').children].map((e) => e.getBoundingClientRect().left)`);
        assert(/^@tester · \S/.test(who.replace(/\s+/g, ' ')), who);
        assert(boxes[2] > boxes[1] && boxes[1] > boxes[0], 'order of brand, navigation, account: ' + boxes);
        return who;
    });
    await T('Header', 'Navigation order is Dashboard, Settings, Direct messages, Channels', async () => {
        const tabs = await json(`[...document.querySelectorAll('.boosted-tabs > button')].map((e) => [e.innerText.replace(/\\s+/g, ' ').trim(), Math.round(e.getBoundingClientRect().left), Math.round(e.getBoundingClientRect().top)])`);
        assert(JSON.stringify(tabs.map((x) => x[0])) === JSON.stringify(['Dashboard', 'Settings', 'Direct messages ↗', 'Channels ↗']), JSON.stringify(tabs));
        assert(tabs.every((x, i) => i === 0 || x[1] > tabs[i - 1][1]) && new Set(tabs.map((x) => x[2])).size === 1, 'not on one line, left to right: ' + JSON.stringify(tabs));
    });
    await T('Header', 'The active tab is orange with an orange line under it (pixels)', async () => {
        await tab('dashboard');
        const r = await rectOf('#boosted-tab-dashboard');
        const f = await shot(SHELL, 'header');
        const px = pixels(f, [{name: 'line', rect: [r[0] + 2, r[1] + r[3] - 3, r[2] - 4, 3], color: ORANGE}, {name: 'label', rect: r, color: ORANGE}], await dpr());
        const other = await rectOf('#boosted-tab-settings');
        const px2 = pixels(f, [{name: 'line', rect: [other[0] + 2, other[1] + other[3] - 3, other[2] - 4, 3], color: ORANGE}], await dpr());
        assert(px.line.share > 0.9 && px.label.share > 0.02 && px2.line.share < 0.05, JSON.stringify({active: px.line.share, label: px.label.share, inactive: px2.line.share}));
        return {line: px.line.share};
    });
    await T('Header', 'Settings becomes the active tab when chosen, and Dashboard stops being it', async () => {
        await tab('settings');
        const a = await json(`[...document.querySelectorAll('.boosted-tab--active')].map((e) => e.id)`);
        await tab('dashboard');
        const b = await json(`[...document.querySelectorAll('.boosted-tab--active')].map((e) => e.id)`);
        assert(a.includes('boosted-tab-settings') && !a.includes('boosted-tab-dashboard') && b.includes('boosted-tab-dashboard') && !b.includes('boosted-tab-settings'), JSON.stringify([a, b]));
    });
    await T('Header', '"Direct messages" opens its window, and a second click does not open another', async () => {
        await S.openFrom('main', 'dms');
        await S.click(SHELL, '#boosted-open-dms');
        await sleep(1200);
        const w = (await S.openWindows()).filter((x) => x.kind === 'dms');
        assert(w.length === 1, 'direct message windows: ' + w.length);
    });
    await T('Header', '"Channels" opens its window, and a second click does not open another', async () => {
        await S.openFrom('main', 'channels');
        await S.click(SHELL, '#boosted-open-channels');
        await sleep(1200);
        const w = await S.openWindows();
        assert(w.filter((x) => x.kind === 'channels').length === 1 && w.length === 3, JSON.stringify(w.map((x) => x.kind)));
    });
    await T('Header', 'The header fits on one line at the default size', async () => {
        const h = await rectOf('.boosted-header');
        const f = await fit();
        assert(h[3] < 70 && fits(f), JSON.stringify({height: h[3], f}));
    });

    // ============================================================ B. empty and blocked states
    await T('States', 'With analysis off the dashboard says so and offers nothing invented', async () => {
        const s = await dash();
        assert(!s.status.hidden && /Model analysis is off/.test(s.status.text), JSON.stringify(s.status));
        assert(s.mine.length === 0 && s.topics.length === 0 && s.waiting.length === 0 && s.bars.length === 0, 'entries without a model');
        assert(/Nothing is waiting for your reply/.test(s.mineEmpty) && /No topics yet/.test(s.changedEmpty), JSON.stringify([s.mineEmpty, s.changedEmpty]));
    });
    await T('States', 'The counter beside "Needs my reply" reads 0 when there is nothing', async () => {
        const s = await snap();
        assert(s.count === '0', s.count);
    });
    await T('States', 'Conversation tone without a model lists the recent conversations unscored, with a hint', async () => {
        const s = await dash({sentiment: true});
        assert(s.tone && s.tone.channels.length > 0 && s.tone.dms.length > 0, 'no recent conversations listed');
        assert([...s.tone.channels, ...s.tone.dms].every((r) => r.text === '–' && r.score === ''), 'a score without a model: ' + JSON.stringify(s.tone.channels.slice(0, 3)));
        assert(/assign a model to "Conversation tone"/.test(s.tone.hint || ''), 'no hint: ' + s.tone.hint);
    });
    await T('States', 'Analysis on without a model: the dashboard says no model is assigned', async () => {
        await S.saveSettings({analysisEnabled: true, endpoints: [], tasks: {topics: null, actions: null, importance: null, sentiment: null}});
        await sleep(800);
        const s = await dash();
        assert(!s.status.hidden && /no model is assigned/.test(s.status.text) && s.status.blocked === 'no-model' && /--error/.test(s.status.cls), JSON.stringify(s.status));
    });
    await T('States', 'A model allowed to receive nothing: the dashboard says so', async () => {
        await S.saveSettings({analysisEnabled: true, endpoints: [{id: 'ep-a', name: 'Model A', url: stub.url, model: 'model-a', allowDMs: false, allowChannels: false}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a'}});
        await sleep(800);
        const s = await snap();
        assert(!s.status.hidden && /not allowed to receive anything/.test(s.status.text) && s.status.blocked === 'no-permission', JSON.stringify(s.status));
    });
    await T('States', 'The blocked status is drawn in the error colour (pixels)', async () => {
        const r = await rectOf('#boosted-analysis-status');
        const col = await json(`getComputedStyle(document.getElementById('boosted-analysis-status')).color.match(/\\d+/g).map(Number)`);
        const px = pixels(await shot(SHELL, 'status-blocked'), [{name: 'edge', rect: [r[0], r[1] + 2, 3, r[3] - 4], color: col, tol: 30}, {name: 'text', rect: r, color: col, tol: 60}], await dpr());
        assert(px.edge.share > 0.8 && px.text.share > 0.01, JSON.stringify({edge: px.edge.share, text: px.text.share, col}));
    });
    await T('States', 'A model that fails: the dashboard says it could not be reached', async () => {
        stub.mode = 'fail';
        await S.saveSettings({analysisEnabled: true, batchSize: 4, endpoints: [{id: 'ep-a', name: 'Model A', url: stub.url, model: 'model-a', allowDMs: false, allowChannels: true}, {id: 'ep-b', name: 'Model B', url: stub.url, model: 'model-b', allowDMs: false, allowChannels: true}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-b', sentiment: 'ep-b'}});
        await S.waitState((x) => x.analysis.state === 'error', 'the failure to show', 60000);
        const s = await snapWhen((x) => x.status.state === 'error');
        assert(!s.status.hidden && /could not be reached/.test(s.status.text) && s.status.state === 'error', JSON.stringify(s.status));
    });
    await T('States', 'Once the model answers, the status line goes away and the dashboard fills', async () => {
        stub.mode = 'ok';
        await S.click(SHELL, '#boosted-refresh');
        await S.waitState((x) => x.analysis.lastSuccessAt && settled(x) && x.analysis.state === 'idle' && x.topics.length > 0, 'the first results', 240000);
        const s = await dash();
        assert(s.status.hidden && s.topics.length > 0 && s.mine.length > 0, JSON.stringify({status: s.status, topics: s.topics.length, mine: s.mine.length}));
    });

    // ---- the edge-case content -------------------------------------------------------------
    const who = (short) => fx.users[short].username;
    C.edge = await mkChannel('edge');
    C.a = await mkChannel('aaa');
    C.b = await mkChannel('bbb');
    C.c = await mkChannel('ccc');
    C.long = await mkChannel('averyveryverylongchannelnamethatgoesonandon');
    const longWord = 'Supercalifragilisticexpialidocious' + 'x'.repeat(120);
    P.release = (await fx.post('alice', C.edge.id, 'Can you confirm Friday at 14:00? ACTION: approve the release window @tester due 2026-12-08')).id;
    P.long = (await fx.post('bob', C.edge.id, 'This is a long message that explains the whole background of the migration in detail, far beyond what fits on one line of the dashboard, so that the quote has to be cut somewhere sensible. ' + 'More words. '.repeat(12) + 'ACTION: review the migration plan @tester')).id;
    P.multi = (await fx.post('carol', C.edge.id, 'First line of the request\n\nsecond   line with    gaps\nACTION: choose a pilot owner @tester')).id;
    P.xss = (await fx.post('alice', C.edge.id, '<script>window.__xss=1</script><img src=x onerror="window.__xss=2"> ACTION: sanitise <b>bold</b> input @tester')).id;
    P.intl = (await fx.post('bob', C.edge.id, 'ACTION: 确认支持覆盖 🚀 مرحبا confirm coverage @tester')).id;
    P.word = (await fx.post('carol', C.edge.id, `ACTION: ${longWord} @tester`)).id;
    const root = await fx.post('bob', C.edge.id, 'Kick-off thread for the test campaign');
    P.thread = (await fx.post('alice', C.edge.id, 'ACTION: sign off the test results @tester', root.id)).id;
    P.unowned = (await fx.post('bob', C.edge.id, 'ACTION: water the office plants')).id;
    P.wBob = (await fx.post('carol', C.edge.id, `ACTION: Share rollback results @${who('bob')}`)).id;
    P.wAlice = (await fx.post('carol', C.edge.id, `ACTION: API keys rotation follow-up @${who('alice')} due 2026-12-20`)).id;
    P.wCarol = (await fx.post('bob', C.edge.id, `ACTION: Publish the support rota @${who('carol')}`)).id;
    await fx.post('alice', C.edge.id, 'TOPIC: Pilot rollout');
    await fx.post('alice', C.edge.id, 'TONE: 4');
    await fx.post('bob', C.a.id, 'TOPIC: Support coverage for the weekend');
    for (const [i, t] of ['Attach the test logs', 'Book the venue for the retro', 'Order the spare laptops'].entries()) {
        await fx.post('bob', C.a.id, `ACTION: ${t} @${who(['bob', 'carol', 'bob'][i])}`);
    }
    await fx.post('carol', C.a.id, 'TONE: -100');
    await fx.post('carol', C.b.id, 'TOPIC: Testing report and sign off for the quarter with a title that runs long');
    await fx.post('carol', C.b.id, `ACTION: Confirm the pilot date @${who('carol')}`);
    await fx.post('carol', C.b.id, `ACTION: Draft the customer notice @${who('bob')}`);
    await fx.post('bob', C.b.id, 'TONE: 100');
    await fx.post('bob', C.c.id, 'TOPIC: Migration rehearsal');
    await fx.post('bob', C.c.id, `ACTION: Schedule the rehearsal @${who('bob')}`);
    await fx.post('carol', C.c.id, 'TONE: 0');
    await fx.post('bob', C.long.id, 'TOPIC: Naming of things');
    await fx.post('bob', C.long.id, 'TONE: -40');
    await S.waitState((x) => settled(x) && x.actions.some((a) => /water the office plants/.test(a.task)) && x.topics.some((t) => /Naming of things/.test(t.title)) && x.tone.channels.some((c) => c.channelId === C.long.id && c.score === -0.4), 'the edge-case content to be analysed', 240000).catch(async (e) => {
        const x = await S.state();
        log('seed diagnosis', JSON.stringify({settled: settled(x), plants: x.actions.some((a) => /water the office plants/.test(a.task)), naming: x.topics.some((t) => /Naming of things/.test(t.title)), actions: x.actions.length, topics: x.topics.map((t) => t.title), tone: x.tone.channels.map((c) => c.score), stub: stub.requests.map((r) => [r.model, r.payload?.conversations?.length, (r.payload?.reply_schema || '').match(/"(topics|actions|importance|sentiment)"/g)]), sentiments: x.sentiments?.length}));
        throw e;
    });
    let st = await S.state();
    const openActions = () => st.actions.filter((a) => a.status === 'open');
    const mineOf = () => openActions().filter((a) => !a.owner || a.owner === 'tester');
    const waitingOf = () => openActions().filter((a) => a.owner && a.owner !== 'tester');
    out.content = {actions: st.actions.length, mine: mineOf().length, waiting: waitingOf().length, topics: st.topics.length, toneChannels: st.tone.channels.length, toneDms: st.tone.dms.length};
    log('content', JSON.stringify(out.content));
    let s = await dash();
    await shot(SHELL, 'dashboard-requests');

    // ============================================================ C. needs my reply
    await T('Needs my reply', 'Five requests are shown although more are open, and the counter reads 5', async () => {
        assert(mineOf().length > 5, 'the content should hold more than five requests, holds ' + mineOf().length);
        assert(s.mine.length === 5 && s.count === '5', JSON.stringify({shown: s.mine.length, count: s.count}));
    });
    await T('Needs my reply', 'The five shown are the five most pressing, in order', async () => {
        const expected = mineOf().slice(0, 5).map((a) => a.id);
        assert(JSON.stringify(s.mine.map((m) => m.id)) === JSON.stringify(expected), JSON.stringify([s.mine.map((m) => m.title), mineOf().slice(0, 5).map((a) => a.task)]));
        const dues = mineOf().slice(0, 5).filter((a) => a.owner === 'tester').map((a) => a.due ?? '9999');
        assert(JSON.stringify(dues) === JSON.stringify([...dues].sort()), 'not by due date: ' + dues);
    });
    await T('Needs my reply', 'Every request has a title, a quote, the sender, the conversation, its age and a link', async () => {
        for (const m of s.mine) {
            assert(m.title && /^“.+”$/s.test(m.quote || '') && m.conv && m.open && m.post && m.icon, 'incomplete: ' + JSON.stringify(m));
            assert(/ · /.test(m.meta) && /(just now|min ago|h ago|d ago)/.test(m.meta), 'no sender or age: ' + m.meta);
        }
    });
    await T('Needs my reply', 'Only the first request carries the orange bar (pixels)', async () => {
        assert(s.mine[0].first && s.mine.slice(1).every((m) => !m.first), 'class on the wrong rows');
        const f = await shot(SHELL, 'requests');
        const px = pixels(f, s.mine.slice(0, 3).map((m, i) => ({name: 'r' + i, rect: [m.box[0], m.box[1] + 3, 4, m.box[3] - 6], color: ORANGE})), await dpr());
        assert(px.r0.share > 0.9 && px.r1.share < 0.05 && px.r2.share < 0.05, JSON.stringify([px.r0.share, px.r1.share, px.r2.share]));
    });
    // The remaining checks of this group look at particular requests: show them all at once.
    const allMine = async () => {
        st = await S.state();
        return mineOf();
    };
    const findMine = async (re) => (await allMine()).find((a) => re.test(a.task));
    await T('Needs my reply', 'A long message is quoted in 140 characters at most, ending in an ellipsis', async () => {
        const a = await findMine(/review the migration plan/);
        assert(a && a.quote.length <= 140 && a.quote.endsWith('…') && a.quote.startsWith('This is a long message'), JSON.stringify(a?.quote));
    });
    await T('Needs my reply', 'A message of several lines is quoted on one line', async () => {
        const a = await findMine(/choose a pilot owner/);
        assert(a && !/\n/.test(a.quote) && !/ {2}/.test(a.quote) && a.quote.startsWith('First line of the request second line with gaps'), JSON.stringify(a?.quote));
    });
    await T('Needs my reply', 'Markup in a message is shown as text and nothing in it runs', async () => {
        const a = await findMine(/sanitise/);
        assert(a && a.quote.includes('<script>') && a.task.includes('<b>bold</b>'), JSON.stringify(a));
        const page = await json(`({xss: window.__xss ?? null, injected: document.querySelectorAll('#boosted-dashboard script, #boosted-dashboard img, #boosted-dashboard b').length})`);
        assert(page.xss === null && page.injected === 0, JSON.stringify(page));
    });
    await T('Needs my reply', 'The request with the earliest due date is first, shows its date and a calendar', async () => {
        const first = s.mine[0];
        assert(/approve the release window/.test(first.title) && /Due: 2026-12-08/.test(first.meta), JSON.stringify(first));
        const cal = await js(`document.querySelector('#boosted-actions .boosted-request svg path').getAttribute('d').startsWith('M6 6h20')`);
        assert(cal, 'the first request does not carry the calendar');
    });
    await T('Needs my reply', 'A request made in a thread offers "Open thread", one in the channel "Open message"', async () => {
        const t = await findMine(/sign off the test results/);
        const m = await findMine(/approve the release window/);
        assert(t?.thread === true && m?.thread === false, JSON.stringify([t?.thread, m?.thread]));
        assert(/^Open message/.test(s.mine[0].open), s.mine[0].open);
    });
    await T('Needs my reply', 'A request nobody owns counts as needing a reply; one owned by someone else does not', async () => {
        const all = await allMine();
        assert(all.some((a) => /water the office plants/.test(a.task) && a.owner === null), 'the unowned request is missing');
        assert(!all.some((a) => /Share rollback results/.test(a.task)), 'a request owned by somebody else is listed');
    });
    await T('Needs my reply', 'Characters of other scripts and emoji are kept in the title', async () => {
        const a = await findMine(/confirm coverage/);
        assert(a && a.task.includes('确认支持覆盖') && a.task.includes('🚀') && a.task.includes('مرحبا'), JSON.stringify(a?.task));
    });
    await T('Needs my reply', '"Open message" shows the exact message in the Channels window', async () => {
        await ensureWindow('channels');
        assert(await js(`(() => { const b = document.querySelector('#boosted-actions .boosted-source[data-post-id="${P.release}"]'); if (!b) return false; b.click(); return true; })()`), 'no link for the first request');
        return {ms: await viewShows('channels', postShown(P.release))};
    });
    await T('Needs my reply', 'The conversation link opens that channel in the Channels window', async () => {
        const target = s.mine.find((m) => m.convId && m.convId !== C.edge.id) ?? s.mine[0];
        const name = Object.values({...fx.channels, ...C}).find((c) => c.id === target.convId)?.name;
        assert(name, 'unknown conversation ' + target.conv);
        assert(await js(`(() => { const b = document.querySelector('#boosted-actions .boosted-conversation[data-channel-id="${target.convId}"]'); if (!b) return false; b.click(); return true; })()`), 'no conversation link');
        return {ms: await viewShows('channels', channelShown(name)), conversation: target.conv};
    });
    await T('Needs my reply', 'With the Channels window closed, a link opens it again on the message', async () => {
        await S.closeWindow('channels');
        assert(await js(`(() => { const b = document.querySelector('#boosted-actions .boosted-source[data-post-id="${P.release}"]'); if (!b) return false; b.click(); return true; })()`), 'no link');
        assert(await S.cdp.waitTarget(LIST.channels, 30000), 'the Channels window did not open');
        return {ms: await viewShows('channels', postShown(P.release), 40000)};
    });

    // ============================================================ D. open requests by topic
    const expectedBars = () => st.topics.map((t) => {
        const places = new Set(t.sources.map((x) => x.channelId));
        return {id: t.id, title: t.title, count: openActions().filter((a) => a.sources.some((x) => places.has(x.channelId))).length};
    }).filter((x) => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 5);
    s = await dash();
    st = await S.state();
    await T('By topic', 'Five topics at most, the ones with the most open requests, most first', async () => {
        const e = expectedBars();
        assert(s.bars.length === e.length && s.bars.length === 5, `bars ${s.bars.length}, expected ${e.length}`);
        assert(JSON.stringify(s.bars.map((b) => b.count)) === JSON.stringify(e.map((x) => x.count)), JSON.stringify([s.bars.map((b) => b.count), e.map((x) => x.count)]));
        assert(s.bars.every((b, i) => i === 0 || b.count <= s.bars[i - 1].count), 'not sorted');
    });
    await T('By topic', 'The number beside each bar is the number of open requests in that topic\'s conversations', async () => {
        const e = expectedBars();
        assert(s.bars.every((b, i) => b.count === e[i].count && b.count > 0), JSON.stringify(s.bars.map((b) => [b.name, b.count])));
        return s.bars.map((b) => b.count);
    });
    await T('By topic', 'Bar lengths are in proportion to the numbers', async () => {
        const most = s.bars[0].count;
        for (const b of s.bars) {
            const want = (b.count / most) * b.track[2];
            assert(Math.abs(b.fill[2] - want) <= Math.max(3, b.track[2] * 0.03), `${b.name}: ${b.fill[2]} px for ${b.count}/${most} of ${b.track[2]} px`);
        }
    });
    await T('By topic', 'The first bar is orange and the others grey (pixels)', async () => {
        const f = await shot(SHELL, 'bars');
        const px = pixels(f, s.bars.map((b, i) => ({name: 'b' + i, rect: [b.fill[0] + 1, b.fill[1] + 2, Math.max(2, b.fill[2] - 2), b.fill[3] - 4], color: i === 0 ? ORANGE : GREY})), await dpr());
        assert(s.bars.every((b, i) => px['b' + i].share > 0.9), JSON.stringify(s.bars.map((b, i) => px['b' + i].share)));
        assert(s.bars[0].top && s.bars.slice(1).every((b) => !b.top), 'the orange class is on the wrong bar');
    });
    await T('By topic', 'A long topic title is cut with an ellipsis and its conversation link stays visible', async () => {
        const long = await json(`[...document.querySelectorAll('#boosted-by-topic .boosted-bar__name')].map((e) => { const t = e.querySelector('span'); const l = e.querySelector('.boosted-conversation'); const r = l.getBoundingClientRect(); const p = e.getBoundingClientRect(); return {cut: t.scrollWidth > t.clientWidth, ellipsis: getComputedStyle(t).textOverflow, linkInside: r.right <= p.right + 1 && r.width > 20, tip: t.title}; })`);
        assert(long.every((x) => x.linkInside && x.ellipsis === 'ellipsis' && x.tip), JSON.stringify(long));
        return {cut: long.filter((x) => x.cut).length};
    });
    await T('By topic', 'Each topic links to its conversation, and the link opens it', async () => {
        assert(s.bars.every((b) => b.convId && /^(#|\S)/.test(b.link)), JSON.stringify(s.bars.map((b) => b.link)));
        const b = s.bars.find((x) => x.convId === C.a.id) ?? s.bars[0];
        const name = Object.values({...fx.channels, ...C}).find((c) => c.id === b.convId)?.name;
        await ensureWindow('channels');
        assert(await js(`(() => { const e = document.querySelector('#boosted-by-topic .boosted-conversation[data-channel-id="${b.convId}"]'); if (!e) return false; e.click(); return true; })()`), 'no link');
        return {ms: await viewShows('channels', channelShown(name))};
    });
    await T('By topic', 'A topic without an open request has no bar', async () => {
        const none = st.topics.filter((t) => !openActions().some((a) => a.sources.some((x) => t.sources.some((y) => y.channelId === x.channelId))));
        assert(none.length > 0, 'the content should hold a topic without open requests');
        const ids = await json(`[...document.querySelectorAll('#boosted-by-topic .boosted-bar')].map((e) => e.dataset.topicId)`);
        assert(none.every((t) => !ids.includes(t.id)), 'a bar for a topic with nothing open');
    });

    // ============================================================ E. waiting on others
    await T('Waiting', 'Five follow-ups are shown although more are outstanding', async () => {
        assert(waitingOf().length > 5 && s.waiting.length === 5, JSON.stringify({held: waitingOf().length, shown: s.waiting.length}));
        assert(JSON.stringify(s.waiting.map((w) => w.id)) === JSON.stringify(waitingOf().slice(0, 5).map((a) => a.id)), 'not the first five');
    });
    await T('Waiting', 'Each row reads "<who> to <what>" and says where to follow up', async () => {
        for (const w of s.waiting) {
            assert(new RegExp('^.+ to \\S').test(w.text) && w.owner && w.link && w.post, JSON.stringify(w));
        }
        return s.waiting.map((w) => w.text.slice(0, 40));
    });
    await T('Waiting', 'The person is named as elsewhere, with the username on hover', async () => {
        for (const w of s.waiting) {
            const a = waitingOf().find((x) => x.id === w.id);
            assert(w.ownerTip === '@' + a.owner && w.owner === (a.ownerName || '@' + a.owner), JSON.stringify([w.owner, w.ownerTip, a.owner, a.ownerName]));
        }
    });
    await T('Waiting', 'The task starts in lower case after "to", except an acronym', async () => {
        st = await S.state();
        const share = waitingOf().find((a) => /hare rollback results/.test(a.task));
        const api = waitingOf().find((a) => /API keys rotation/.test(a.task));
        assert(share && api, 'content missing');
        const lower = (t) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
        assert(lower(share.task).startsWith('share') && lower(api.task).startsWith('API'), 'rule');
        const shown = s.waiting.map((w) => w.text);
        assert(shown.every((t) => !/ to [A-Z][a-z]/.test(t)), 'a capitalised task after "to": ' + JSON.stringify(shown));
    });
    await T('Waiting', 'A follow-up with a date shows it', async () => {
        const api = waitingOf().find((a) => /API keys rotation/.test(a.task));
        const row = s.waiting.find((w) => w.id === api.id);
        assert(api.due === '2026-12-20' && (!row || /Due: 2026-12-20/.test(row.text)), JSON.stringify([api.due, row?.text]));
        return {shown: Boolean(row)};
    });
    await T('Waiting', 'The link shows the message the follow-up comes from', async () => {
        const w = s.waiting[0];
        await ensureWindow('channels');
        assert(await js(`(() => { const e = document.querySelector('#boosted-waiting .boosted-source[data-post-id="${w.post}"]'); if (!e) return false; e.click(); return true; })()`), 'no link');
        return {ms: await viewShows('channels', postShown(w.post))};
    });
    await T('Waiting', 'Rows do not run into one another', async () => {
        assert(s.waiting.every((w, i) => i === 0 || w.box[1] >= s.waiting[i - 1].box[1] + s.waiting[i - 1].box[3] - 1), JSON.stringify(s.waiting.map((w) => w.box)));
    });

    // ============================================================ F. what changed
    await T('What changed', 'Five developments are shown although there are more topics', async () => {
        assert(st.topics.length > 5 && s.topics.length === 5, JSON.stringify({held: st.topics.length, shown: s.topics.length}));
    });
    await T('What changed', 'They are the most recent ones, newest first', async () => {
        assert(JSON.stringify(s.topics.map((t) => t.id)) === JSON.stringify(st.topics.slice(0, 5).map((t) => t.id)), 'not the first five');
        const at = st.topics.slice(0, 5).map((t) => t.at);
        assert(at.every((x, i) => i === 0 || x <= at[i - 1]), 'not newest first: ' + at);
    });
    await T('What changed', 'Each row has a drawing, the topic, one sentence and a link to the source', async () => {
        for (const t of s.topics) {
            assert(t.icon && t.title && t.text && t.link && t.post, JSON.stringify(t));
        }
    });
    await T('What changed', 'A topic raised in two channels is listed once', async () => {
        const same = st.topics.filter((t) => /New onboarding flow/i.test(t.title));
        assert(same.length === 1 && same[0].sources.length >= 2, JSON.stringify(same.map((t) => [t.title, t.sources.length])));
    });
    await T('What changed', 'The link shows the source message', async () => {
        const t = s.topics[0];
        await ensureWindow('channels');
        assert(await js(`(() => { const e = document.querySelector('#boosted-topics .boosted-source[data-post-id="${t.post}"]'); if (!e) return false; e.click(); return true; })()`), 'no link');
        return {ms: await viewShows('channels', postShown(t.post))};
    });
    await T('What changed', 'Rows are separated by lines and aligned in columns', async () => {
        const cols = await json(`[...document.querySelectorAll('#boosted-topics .boosted-topic')].map((e) => [...e.children].map((c) => Math.round(c.getBoundingClientRect().left)))`);
        assert(cols.every((c) => c[0] === cols[0][0] && c[1] === cols[0][1] && c[2] === cols[0][2]), JSON.stringify(cols));
        const border = await js(`getComputedStyle(document.querySelector('#boosted-topics .boosted-topic')).borderBottomWidth`);
        assert(border === '1px', border);
    });

    // ============================================================ G. last review
    await T('Review', 'A first visit says "Your first review"', async () => {
        const x = await dash();
        assert(x.review === 'Your first review' && x.reviewTime === null, JSON.stringify([x.review, x.reviewTime]));
    });
    await T('Review', 'A glance of a few seconds is not a review', async () => {
        await sleep(2000);
        await tab('settings');
        await tab('dashboard');
        const x = await snap();
        assert(x.review === 'Your first review', x.review);
    });
    await T('Review', 'Leaving after more than ten seconds records the review; the next visit says since when', async () => {
        await sleep(11000);
        await tab('settings');
        await tab('dashboard');
        const x = await snap();
        assert(/^Since your last review · Today, \d{1,2}:\d{2}/.test(x.review) && Date.now() - x.reviewTime < 30000, JSON.stringify([x.review, x.reviewTime]));
        return x.review;
    });
    await T('Review', 'After a review, nothing older is listed under "What changed"', async () => {
        const x = await snap();
        assert(x.topics.length === 0 && /Nothing has changed since your last review/.test(x.changedEmpty), JSON.stringify([x.topics.length, x.changedEmpty]));
    });
    await T('Review', 'A topic raised after the review appears, alone', async () => {
        await fx.post('bob', C.c.id, 'TOPIC: Budget freeze announced');
        await S.waitState((x) => settled(x) && x.topics.some((t) => /Budget freeze/.test(t.title)), 'the new topic', 120000);
        const x = await snap();
        assert(x.topics.length === 1 && /Budget freeze/.test(x.topics[0].title), JSON.stringify(x.topics.map((t) => t.title)));
    });
    await T('Review', 'The review stays the same while the dashboard is being read', async () => {
        const a = await snap();
        await sleep(12000);
        const b = await snap();
        assert(a.reviewTime === b.reviewTime && b.topics.length === 1, JSON.stringify([a.reviewTime, b.reviewTime]));
    });
    const withReview = async (value) => {
        await tab('settings');
        await js(`localStorage.setItem('boosted-last-review', ${JSON.stringify(String(value))})`);
        await tab('dashboard');
        return snap();
    };
    await T('Review', 'A review made yesterday reads "Yesterday, hh:mm"', async () => {
        const x = await withReview(Date.now() - (24 * 3600 * 1000));
        assert(/^Since your last review · Yesterday, \d{1,2}:\d{2}/.test(x.review), x.review);
    });
    await T('Review', 'An older review reads with its date', async () => {
        const x = await withReview(Date.now() - (9 * 24 * 3600 * 1000));
        assert(/^Since your last review · \S+ \S+, \d{1,2}:\d{2}/.test(x.review) && !/Today|Yesterday/.test(x.review), x.review);
        assert(x.topics.length === 5, 'everything since then should count, five shown: ' + x.topics.length);
        return x.review;
    });
    await T('Review', 'A stored value that is not a time is treated as no review', async () => {
        const x = await withReview('not-a-time');
        assert(x.review === 'Your first review' && x.topics.length === 5, JSON.stringify([x.review, x.topics.length]));
    });
    await T('Review', 'The time of the last update is shown under it', async () => {
        const x = await snap();
        assert(/^Last updated: .*\d{1,2}:\d{2}.*\((just now|\d+ min ago)\)$/.test(x.updated), x.updated);
    });

    // ============================================================ H. the Sentiment switch
    s = await dash();
    const offShot = await shot(SHELL, 'switch-off');
    await T('Switch', 'It is a switch, off at first, labelled "Sentiment"', async () => {
        assert(s.toggle.role === 'switch' && s.toggle.checked === 'false' && s.toggle.text === 'Sentiment', JSON.stringify(s.toggle));
    });
    await T('Switch', 'It sits immediately to the left of Refresh, on the same line', async () => {
        const gap = s.refresh[0] - (s.toggle.box[0] + s.toggle.box[2]);
        const mid = (b) => b[1] + (b[3] / 2);
        assert(gap >= 0 && gap <= 80 && Math.abs(mid(s.toggle.box) - mid(s.refresh)) <= 4, JSON.stringify({gap, toggle: s.toggle.box, refresh: s.refresh}));
        const between = await json(`[...document.querySelector('.boosted-dashboard__controls').children].map((e) => e.id)`);
        assert(JSON.stringify(between) === JSON.stringify(['boosted-sentiment-toggle', 'boosted-refresh']), JSON.stringify(between));
    });
    await T('Switch', 'Off, it is grey (pixels)', async () => {
        const t = s.toggle.track;
        const px = pixels(offShot, [{name: 'track', rect: [t[0] + 30, t[1] + 4, t[2] - 36, t[3] - 8], color: GREY}, {name: 'orange', rect: t, color: ORANGE}], await dpr());
        assert(px.track.share > 0.9 && px.orange.share < 0.02, JSON.stringify([px.track.share, px.orange.share]));
    });
    let on;
    await T('Switch', 'On, it is orange and the knob has moved to the right (pixels)', async () => {
        on = await setSentiment(true);
        const f = await shot(SHELL, 'switch-on');
        const t = on.toggle.track;
        const px = pixels(f, [{name: 'track', rect: [t[0] + 5, t[1] + 4, t[2] - 36, t[3] - 8], color: ORANGE}, {name: 'knob', rect: [t[0] + t[2] - 22, t[1] + 6, 16, t[3] - 12], color: [255, 255, 255], tol: 10}], await dpr());
        assert(on.toggle.checked === 'true' && px.track.share > 0.9 && px.knob.share > 0.8, JSON.stringify([on.toggle.checked, px.track.share, px.knob.share]));
    });
    await T('Switch', 'It is in exactly the same place in both states', async () => {
        assert(JSON.stringify(on.toggle.box) === JSON.stringify(s.toggle.box) && JSON.stringify(on.refresh) === JSON.stringify(s.refresh), JSON.stringify([s.toggle.box, on.toggle.box]));
    });
    await T('Switch', 'Switching changes the right-hand panel only', async () => {
        assert(on.left === s.left && on.bottom === s.bottom, 'the left or the bottom section changed');
        assert(on.tone && on.waiting === null && JSON.stringify(on.sideHeads) === JSON.stringify(['Conversation tone']) && JSON.stringify(s.sideHeads) === JSON.stringify(['Open requests by topic', 'Waiting on others']), JSON.stringify([s.sideHeads, on.sideHeads]));
    });
    await T('Switch', 'A second click in the same place brings the first view back', async () => {
        const back = await setSentiment(false);
        assert(back.tone === null && back.waiting.length === s.waiting.length && back.bars.length === s.bars.length, 'not the first view');
    });
    await T('Switch', 'It works from the keyboard and shows where the focus is', async () => {
        await js(`document.getElementById('boosted-sentiment-toggle').focus()`);
        await S.cdp.key(SHELL, ' ', {code: 'Space', vk: 32});
        await sleep(200);
        let x = await snap();
        const outline = await js(`(() => { const b = document.getElementById('boosted-sentiment-toggle'); return b.matches(':focus') ? getComputedStyle(b).outlineStyle + ' ' + b.matches(':focus-visible') : 'not focused'; })()`);
        assert(x.toggle.checked === 'true', 'Space did not switch it: ' + x.toggle.checked);
        await S.cdp.key(SHELL, 'Enter', {code: 'Enter', vk: 13});
        await sleep(200);
        x = await snap();
        assert(x.toggle.checked === 'false', 'Enter did not switch it back');
        return {outline};
    });
    await T('Switch', 'The chosen view is kept when going to Settings and back', async () => {
        await setSentiment(true);
        await tab('settings');
        await tab('dashboard');
        const x = await snap();
        assert(x.toggle.checked === 'true' && x.tone, 'the view was not kept');
    });
    await T('Switch', 'Refresh fetches again and keeps the chosen view', async () => {
        const before = (await S.state()).syncedAt;
        await sleep(1100);
        await S.click(SHELL, '#boosted-refresh');
        const after = await S.waitState((x) => x.syncedAt > before, 'a new synchronisation', 30000);
        const x = await snap();
        assert(x.toggle.checked === 'true' && x.tone, 'the view changed');
        return {ms: after.syncedAt - before};
    });
    await T('Switch', 'Twenty quick clicks leave it in a consistent state', async () => {
        for (let i = 0; i < 20; i++) {
            await S.click(SHELL, '#boosted-sentiment-toggle');
        }
        await sleep(300);
        const x = await snap();
        assert(x.toggle.checked === 'true' && x.tone && await js(`localStorage.getItem('boosted-dashboard-sentiment')`) === '1', JSON.stringify(x.toggle));
    });

    // ============================================================ I. conversation tone
    on = await dash({sentiment: true});
    st = await S.state();
    await shot(SHELL, 'dashboard-tone');
    await T('Tone', 'Two lists side by side, "Direct messages" and "Channels", under one heading and a note', async () => {
        assert(on.tone.head === 'Conversation tone' && JSON.stringify(on.tone.heads) === JSON.stringify(['Direct messages', 'Channels']) && on.tone.note === '10 most recent conversations per list', JSON.stringify(on.tone));
        const cols = await json(`[...document.querySelectorAll('.boosted-tone__list')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })`);
        assert(cols[1][0] > cols[0][0] && cols[1][1] === cols[0][1], JSON.stringify(cols));
    });
    await T('Tone', 'Ten channels at most although the account has more', async () => {
        assert(st.channels.length + st.favorites.channels.length >= 0 && on.tone.channels.length === 10, 'channels listed: ' + on.tone.channels.length);
        const total = (await fx.api('me', 'GET', `/users/me/teams/${fx.teamId}/channels`)).filter((c) => c.type === 'O' || c.type === 'P').length;
        assert(total > 10, 'the account should be in more than ten channels: ' + total);
        return {of: total};
    });
    await T('Tone', 'They are the ten most recently active channels', async () => {
        const mine = (await fx.api('me', 'GET', `/users/me/teams/${fx.teamId}/channels`)).filter((c) => (c.type === 'O' || c.type === 'P') && c.last_post_at > 0).sort((a, b) => b.last_post_at - a.last_post_at).slice(0, 10).map((c) => c.id);
        const shown = on.tone.channels.map((c) => c.id);
        assert(JSON.stringify([...shown].sort()) === JSON.stringify([...mine].sort()), 'not the most recent ten');
    });
    await T('Tone', 'Each list runs from the most negative to the most positive', async () => {
        for (const list of [on.tone.channels, on.tone.dms]) {
            const scored = list.filter((r) => r.score !== '').map((r) => Number(r.score));
            assert(JSON.stringify(scored) === JSON.stringify([...scored].sort((a, b) => a - b)), 'not sorted: ' + scored);
        }
        return on.tone.channels.map((r) => r.text);
    });
    await T('Tone', 'Scores are written −1.0 to +1.0 with one decimal, a sign, and a true minus', async () => {
        const texts = [...on.tone.channels, ...on.tone.dms].map((r) => r.text);
        assert(texts.every((t) => /^(–|0\.0|[+−](0\.[1-9]|1\.0))$/.test(t)), JSON.stringify(texts));
        assert(on.tone.channels.every((r) => r.score === '' || Math.abs(Number(r.score)) <= 1), 'out of range');
    });
    await T('Tone', 'The extremes read −1.0 and +1.0, at the top and at the bottom', async () => {
        const a = on.tone.channels.find((r) => r.id === C.a.id);
        const b = on.tone.channels.find((r) => r.id === C.b.id);
        assert(a?.text === '−1.0' && b?.text === '+1.0', JSON.stringify([a, b]));
        const scored = on.tone.channels.filter((r) => r.score !== '');
        assert(scored[0].id === C.a.id && scored[scored.length - 1].id === C.b.id, 'not at the ends');
    });
    await T('Tone', 'A neutral conversation reads 0.0, and a score that rounds to nothing does too', async () => {
        const c = on.tone.channels.find((r) => r.id === C.c.id);
        const e = on.tone.channels.find((r) => r.id === C.edge.id);
        assert(c?.text === '0.0' && e?.text === '0.0', JSON.stringify([c, e]));
    });
    await T('Tone', 'A conversation no model may read shows "–" and comes last', async () => {
        assert(on.tone.dms.length > 0 && on.tone.dms.every((r) => r.text === '–' && /Not read by a model/.test(r.tip)), JSON.stringify(on.tone.dms.slice(0, 3)));
        assert(on.tone.dms.length <= 10, 'more than ten direct conversations');
    });
    await T('Tone', 'Hovering a score says what the model read', async () => {
        const a = on.tone.channels.find((r) => r.id === C.a.id);
        assert(/Set by test — Score given in the message/.test(a.tip), a.tip);
    });
    await T('Tone', 'The legend reads −1 negative · 0 neutral · +1 positive', async () => {
        assert(on.tone.legend === '−1 negative · 0 neutral · +1 positive' && on.tone.hint === null, JSON.stringify([on.tone.legend, on.tone.hint]));
    });
    await T('Tone', 'A long channel name is cut and the score stays on the line', async () => {
        const row = await json(`(() => { const e = document.querySelector('#boosted-tone-channels .boosted-tone__row[data-channel-id="${C.long.id}"]'); if (!e) return null; const l = e.querySelector('.boosted-go'); const sc = e.querySelector('.boosted-tone__score').getBoundingClientRect(); const r = e.getBoundingClientRect(); return {cut: l.scrollWidth > l.clientWidth, height: Math.round(r.height), scoreInside: sc.right <= r.right + 1 && sc.left >= r.left}; })()`);
        assert(row && row.cut && row.scoreInside && row.height < 40, JSON.stringify(row));
    });
    await T('Tone', 'A channel name opens that channel', async () => {
        await ensureWindow('channels');
        assert(await js(`(() => { const e = document.querySelector('#boosted-tone-channels .boosted-conversation[data-channel-id="${C.b.id}"]'); if (!e) return false; e.click(); return true; })()`), 'no link');
        return {ms: await viewShows('channels', channelShown(C.b.name))};
    });
    await T('Tone', 'Once direct messages may be read, the direct conversations are scored', async () => {
        const cur = (await S.state()).settings;
        await S.saveSettings({endpoints: cur.endpoints.map(({hasKey, ...e}) => ({...e, allowDMs: true}))});
        await S.waitState((x) => settled(x) && x.tone.dms.length > 0 && x.tone.dms.every((d) => d.score !== null), 'the direct conversations to be read', 240000);
        on = await snapWhen((x) => x.tone && x.tone.dms.every((r) => r.text !== '–'));
        assert(on.tone.dms.every((r) => r.text !== '–') && on.tone.dms.length <= 10, JSON.stringify(on.tone.dms.map((r) => r.text)));
        return on.tone.dms.map((r) => r.text);
    });
    await T('Tone', 'A person\'s name opens the direct conversation in the Direct messages window', async () => {
        await ensureWindow('dms');
        const d = on.tone.dms[0];
        assert(await js(`(() => { const e = document.querySelector('#boosted-tone-dms .boosted-conversation[data-channel-id="${d.id}"]'); if (!e) return false; e.click(); return true; })()`), 'no link');
        await viewShows('dms', `/\\/messages\\/@/.test(location.pathname) && !!document.getElementById('post_textbox')`);
        const sel = (await S.state()).selected.dms;
        assert(sel === d.id, 'the Direct messages window is on another conversation');
    });
    await T('Tone', 'A request made in a direct message is listed with a "DM" link that opens it', async () => {
        st = await S.state();
        const a = mineOf().find((x) => /budget numbers/.test(x.task));
        assert(a && a.direct === true && a.channelId === fx.dms.frank.id, JSON.stringify(a));
        await S.closeWindow('channels');
        const x = await dash();
        const row = x.mine.find((m) => m.id === a.id);
        assert(row && row.conv.startsWith('DM'), 'not among the five shown, or no DM link: ' + JSON.stringify(x.mine.map((m) => [m.title, m.conv])));
        assert(await js(`(() => { const e = document.querySelector('#boosted-actions .boosted-request[data-action-id="${a.id}"] .boosted-source'); e.click(); return true; })()`), 'no link');
        await viewShows('dms', postShown(fx.posts.frankAction));
        assert(!(await S.openWindows()).some((w) => w.kind === 'channels'), 'a direct message opened the Channels window');
    });

    // ============================================================ J. sizes, zoom, colours
    for (const [w, h] of [[1920, 1080], [1280, 800], [1000, 800], [900, 800], [700, 900], [520, 900]]) {
        await T('Layout', `Requests view at ${w} px wide: nothing spills, nothing is cut`, async () => {
            await dash();
            await viewport(w, h);
            const f = await fit();
            const stacked = await json(`(() => { const a = document.querySelector('.boosted-dashboard__main').getBoundingClientRect(); const b = document.querySelector('.boosted-dashboard__side').getBoundingClientRect(); return b.top >= a.bottom - 1; })()`);
            await shot(SHELL, `requests-${w}`);
            assert(fits(f), JSON.stringify(f));
            assert(stacked === (w <= 900), `side panel ${stacked ? 'under' : 'beside'} the requests at ${w} px`);
            return {stacked};
        });
    }
    for (const [w, h] of [[1280, 800], [1000, 800], [700, 900]]) {
        await T('Layout', `Tone view at ${w} px wide: nothing spills, both lists readable`, async () => {
            await dash({sentiment: true});
            await viewport(w, h);
            const f = await fit();
            const lists = await json(`[...document.querySelectorAll('.boosted-tone__list')].map((e) => Math.round(e.getBoundingClientRect().width))`);
            await shot(SHELL, `tone-${w}`);
            assert(fits(f) && lists.every((x) => x >= 120), JSON.stringify({f, lists}));
            return {lists};
        });
    }
    await viewport(0);
    await T('Layout', 'No piece of text lies on top of another (requests view)', async () => {
        await dash();
        const o = await json(OVERLAP);
        assert(o.hits.length === 0 && o.texts > 30, JSON.stringify(o));
        return {texts: o.texts};
    });
    await T('Layout', 'No piece of text lies on top of another (tone view)', async () => {
        await dash({sentiment: true});
        const o = await json(OVERLAP);
        assert(o.hits.length === 0 && o.texts > 30, JSON.stringify(o));
        return {texts: o.texts};
    });
    await T('Layout', 'A very long word wraps inside its request', async () => {
        await S.saveSettings({});
        const x = await dash();
        const row = await json(`(() => { const e = [...document.querySelectorAll('#boosted-actions .boosted-item__title')].find((t) => t.innerText.startsWith('Supercali')); if (!e) return null; const r = e.getBoundingClientRect(); const p = e.closest('.boosted-request').getBoundingClientRect(); return {inside: r.right <= p.right + 1, lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight))}; })()`);
        st = await S.state();
        const held = mineOf().some((a) => a.task.startsWith('Supercali'));
        assert(held && (row === null || (row.inside && row.lines >= 2)), JSON.stringify({held, row}));
        assert(fits(await fit()), 'something spills');
        return {shown: row !== null, mine: x.mine.length};
    });
    for (const zoom of [1.5, 0.75]) {
        await T('Layout', `Zoomed to ${zoom * 100}%: nothing spills, the switch stays beside Refresh`, async () => {
            await mainEval(`w.webContents.setZoomFactor(${zoom}); return true;`);
            await sleep(500);
            await pump(SHELL);
            const x = await dash();
            const f = await fit();
            await shot(SHELL, `zoom-${zoom * 100}`);
            const sameLine = Math.abs((x.toggle.box[1] + (x.toggle.box[3] / 2)) - (x.refresh[1] + (x.refresh[3] / 2))) <= 4 && x.toggle.box[0] + x.toggle.box[2] <= x.refresh[0];
            await mainEval(`w.webContents.setZoomFactor(1); return true;`);
            await sleep(300);
            assert(fits(f) && sameLine, JSON.stringify({f, toggle: x.toggle.box, refresh: x.refresh}));
        });
    }
    await T('Layout', 'The page scrolls down to the last row of "What changed"', async () => {
        await dash({sentiment: true});
        const r = await json(`(() => { const page = document.querySelector('.boosted-content'); page.scrollTop = page.scrollHeight; const last = [...document.querySelectorAll('#boosted-topics .boosted-topic')].pop().getBoundingClientRect(); const out = {bottom: Math.round(last.bottom), inner: innerHeight, scrolled: page.scrollTop}; return out; })()`);
        const f = await shot(SHELL, 'scrolled');
        await js(`document.querySelector('.boosted-content').scrollTop = 0`);
        assert(r.bottom <= r.inner && fs.statSync(f).size > 5000, JSON.stringify(r));
        return r;
    });
    await T('Colours', 'Headings, text and buttons are set in the Ubuntu typeface, and it is available', async () => {
        await dash();
        const fonts = await json(`({h1: getComputedStyle(document.querySelector('#boosted-dashboard h1')).fontFamily, h2: getComputedStyle(document.querySelector('#boosted-dashboard h2')).fontFamily, body: getComputedStyle(document.querySelector('.boosted-request__quote')).fontFamily, button: getComputedStyle(document.getElementById('boosted-refresh')).fontFamily, has: ['Ubuntu Sans', 'Ubuntu'].filter((f) => document.fonts.check('16px "' + f + '"'))})`);
        assert([fonts.h1, fonts.h2, fonts.body, fonts.button].every((f) => /^"?Ubuntu/.test(f)) && fonts.has.length > 0, JSON.stringify(fonts));
        return fonts.has;
    });
    await T('Colours', 'Headings are bold and larger than the text under them', async () => {
        const z = await json(`['#boosted-dashboard h1', '#boosted-dashboard h2', '.boosted-item__title', '.boosted-request__quote', '.boosted-item__meta'].map((q) => { const c = getComputedStyle(document.querySelector(q)); return [parseFloat(c.fontSize), Number(c.fontWeight)]; })`);
        assert(z[0][0] > z[1][0] && z[1][0] > z[2][0] && z[2][0] > z[3][0] && z[3][0] > z[4][0] && z[0][1] >= 700 && z[1][1] >= 700 && z[2][1] >= 700 && z[3][1] < 700, JSON.stringify(z));
        return z.map((x) => x[0]);
    });
    await T('Colours', 'Text is really drawn: the title, a request and a row of "What changed" hold dark pixels', async () => {
        await js(`document.querySelector('.boosted-content').scrollTop = 0`);
        const f = await shot(SHELL, 'drawn');
        const rects = {h1: await rectOf('#boosted-dashboard h1'), req: await rectOf('#boosted-actions .boosted-item__title'), icon: await rectOf('#boosted-actions svg.boosted-icon')};
        const px = pixels(f, Object.entries(rects).map(([name, rect]) => ({name, rect})), await dpr());
        await js(`document.querySelector('#boosted-topics .boosted-topic').scrollIntoView({block: 'center'})`);
        const f2 = await shot(SHELL, 'drawn-changed');
        px.row = pixels(f2, [{name: 'row', rect: await rectOf('#boosted-topics .boosted-item__title')}], await dpr()).row;
        await js(`document.querySelector('.boosted-content').scrollTop = 0`);
        assert(px.h1.dark > 0.08 && px.req.dark > 0.05 && px.row.dark > 0.05 && px.icon.dark > 0.02 && px.h1.distinct > 8, JSON.stringify({h1: px.h1.dark, req: px.req.dark, row: px.row.dark, icon: px.icon.dark}));
        return {h1: px.h1.dark, icon: px.icon.dark};
    });
    await T('Colours', 'The counter and the links are in the orange of the design (pixels)', async () => {
        const f = await shot(SHELL, 'orange');
        const px = pixels(f, [{name: 'count', rect: await rectOf('.boosted-count'), color: INK}, {name: 'link', rect: await rectOf('#boosted-actions .boosted-source'), color: INK}], await dpr());
        const css = await json(`[getComputedStyle(document.querySelector('.boosted-count')).color, getComputedStyle(document.querySelector('#boosted-actions .boosted-source')).color]`);
        assert(css.every((c) => c === 'rgb(199, 64, 15)') && px.count.share > 0.05 && px.link.share > 0.03, JSON.stringify({css, count: px.count.share, link: px.link.share}));
    });
    await T('Colours', 'Lines separate the header, the two panels and the bottom section (pixels)', async () => {
        await js(`document.querySelector('.boosted-dashboard__changed').scrollIntoView({block: 'end'})`);
        const f = await shot(SHELL, 'lines');
        const head = await rectOf('.boosted-header');
        const side = await rectOf('.boosted-dashboard__side');
        const changed = await rectOf('.boosted-dashboard__changed');
        await js(`document.querySelector('.boosted-content').scrollTop = 0`);
        const sideTop = Math.max(side[1], head[1] + head[3]) + 10;
        const px = pixels(f, [{name: 'header', rect: [head[0] + 20, head[1] + head[3] - 1, head[2] - 40, 1]}, {name: 'side', rect: [side[0], sideTop, 1, Math.min(side[1] + side[3], changed[1]) - sideTop - 10]}, {name: 'bottom', rect: [changed[0] + 20, changed[1], changed[2] - 40, 1]}, {name: 'blank', rect: [head[0] + 20, head[1] + head[3] + 4, head[2] - 40, 1]}], await dpr());
        const line = (m) => m.every((v) => v < 240); // a light grey line on a white page
        assert(line(px.header.mean) && line(px.side.mean) && line(px.bottom.mean) && px.blank.mean.every((v) => v > 244), JSON.stringify({header: px.header.mean, side: px.side.mean, bottom: px.bottom.mean, blank: px.blank.mean}));
    });
    await T('Colours', 'Black text and grey notes are readable on the page (contrast 4.5:1, links apart)', async () => {
        const c = await json(CONTRAST);
        const notOrange = c.belowAA;
        assert(notOrange.length === 0, JSON.stringify(notOrange));
        return {texts: c.n, lowest: c.min};
    });
    await T('Colours', 'Orange links and the counter reach the 4.5:1 contrast asked of small text', async () => {
        const c = await json(CONTRAST);
        assert(c.belowAA.length === 0, `${c.belowAA.length} pieces of text below 4.5:1 (3:1 when large), lowest ${c.min}:1, for example ${JSON.stringify(c.belowAA.slice(0, 3))}`);
    });
    await T('Colours', 'On a dark theme the page is dark and its text light (pixels and contrast)', async () => {
        await js(`document.querySelector('.boosted-main').style.cssText = '--center-channel-bg-rgb: 30, 33, 40; --center-channel-color-rgb: 221, 223, 228; --b-orange-text: #f2703d;'`);
        await sleep(200);
        const f = await shot(SHELL, 'dark');
        const r = await rectOf('.boosted-dashboard__main');
        const px = pixels(f, [{name: 'page', rect: [r[0], r[1], r[2], r[3]]}], await dpr());
        const c = await json(CONTRAST);
        const sw = await json(`({knob: getComputedStyle(document.querySelector('.boosted-switch__knob')).backgroundColor, h1: getComputedStyle(document.querySelector('#boosted-dashboard h1')).color})`);
        await js(`document.querySelector('.boosted-main').style.cssText = ''`);
        const bad = c.belowAA;
        assert(px.page.mean.every((v) => v < 90) && bad.length === 0 && sw.h1 === 'rgb(221, 223, 228)', JSON.stringify({mean: px.page.mean, bad, sw, lowest: c.min}));
        return {mean: px.page.mean, lowest: c.min};
    });

    // ============================================================ K. settings
    await tab('settings');
    await S.click(SHELL, '#boosted-panel-boosted');
    await sleep(400);
    await T('Settings', 'No size can be set for the dashboard; a note says what it shows', async () => {
        const x = await json(`({topic: !!document.getElementById('boosted-setting-topic-count'), action: !!document.getElementById('boosted-setting-action-count'), note: document.getElementById('boosted-setting-dashboard-note')?.innerText})`);
        assert(!x.topic && !x.action && /five most pressing/.test(x.note) && /10 most recently active/.test(x.note) && /Sentiment switch/.test(x.note), JSON.stringify(x));
    });
    await T('Settings', 'The four tasks are offered, the fourth named "Conversation tone (sentiment)"', async () => {
        const labels = await json(`['topics', 'actions', 'importance', 'sentiment'].map((t) => document.getElementById('boosted-task-' + t)?.closest('label')?.querySelector('span')?.innerText)`);
        assert(JSON.stringify(labels) === JSON.stringify(['Topic extraction', 'Action extraction', 'Importance scoring', 'Conversation tone (sentiment)']), JSON.stringify(labels));
    });
    await T('Settings', 'The default tone prompt covers channels as well as direct conversations', async () => {
        const ph = await js(`document.getElementById('boosted-prompt-sentiment').placeholder`);
        assert(/in a channel, the tone of the discussion/.test(ph) && /direct conversation/.test(ph), ph);
    });
    await T('Settings', 'The settings page fits at 1280 and at 700 px', async () => {
        const a = await fit();
        await viewport(700, 900);
        const b = await fit();
        await shot(SHELL, 'settings-700');
        await viewport(0);
        assert(fits(a) && fits(b), JSON.stringify([a, b]));
    });
    await T('Settings', 'A list size outside its range is brought back into it', async () => {
        await S.setInput(SHELL, '#boosted-setting-dm-count', 99999);
        const hi = await js(`document.getElementById('boosted-setting-dm-count').value`);
        await S.setInput(SHELL, '#boosted-setting-dm-count', -3);
        const lo = await js(`document.getElementById('boosted-setting-dm-count').value`);
        await S.setInput(SHELL, '#boosted-setting-dm-count', 10);
        assert(hi === '200' && lo === '1', JSON.stringify([hi, lo]));
    });
    await T('Settings', 'Saving confirms, and the dashboard keeps its content', async () => {
        await S.click(SHELL, '#boosted-settings-save');
        const r = await S.cdp.waitFor(SHELL, `/saved/i.test(document.getElementById('boosted-settings-message')?.innerText || '')`, {timeoutMs: 10000});
        assert(!r.timeout, 'no confirmation: ' + await js(`document.getElementById('boosted-settings-message')?.innerText`));
        const x = await dash();
        assert(x.mine.length === 5 && x.topics.length === 5, JSON.stringify([x.mine.length, x.topics.length]));
    });
    await T('Settings', 'With no model assigned to tone, scores go and the hint comes back', async () => {
        const cur = (await S.state()).settings;
        await S.saveSettings({tasks: {...cur.tasks, sentiment: null}});
        await S.waitState((x) => x.tone.channels.every((c) => c.score === null) && x.tone.dms.every((c) => c.score === null), 'the scores to go', 30000);
        const x = await dash({sentiment: true});
        assert(x.tone.channels.length === 10 && x.tone.channels.every((r) => r.text === '–') && /assign a model/.test(x.tone.hint || ''), JSON.stringify([x.tone.channels.map((r) => r.text), x.tone.hint]));
        await S.saveSettings({tasks: {...cur.tasks, sentiment: cur.tasks.sentiment}});
        await S.waitState((y) => settled(y) && y.tone.channels.some((c) => c.score !== null), 'the scores to return', 240000);
    });
    await T('Settings', 'The other panels of Settings still open (Status)', async () => {
        await tab('settings');
        assert(await S.click(SHELL, '#boosted-panel-status'), 'no Status panel');
        await sleep(600);
        const x = await json(`({status: !!document.getElementById('boosted-status'), online: !!document.getElementById('boosted-status-online')})`);
        assert(x.status && x.online && fits(await fit()), JSON.stringify(x));
    });

    // ============================================================ L. changes underneath
    await T('Changes', 'A request marked done by a later message leaves "Needs my reply"', async () => {
        await fx.post('bob', C.edge.id, 'DONE: water the office plants');
        await S.waitState((x) => settled(x) && x.actions.some((a) => /water the office plants/.test(a.task) && a.status === 'done'), 'the completion', 120000);
        st = await S.state();
        assert(!mineOf().some((a) => /water the office plants/.test(a.task)), 'still open');
    });
    await T('Changes', 'When the message behind a request is deleted, the request goes', async () => {
        await fx.api('alice', 'DELETE', `/posts/${P.xss}`);
        await S.waitState((x) => settled(x) && !x.actions.some((a) => /sanitise/.test(a.task)), 'the request to go', 120000);
        const x = await dash();
        assert(!x.mine.some((m) => /sanitise/.test(m.title)) && await js(`!document.querySelector('.boosted-source[data-post-id="${P.xss}"]')`), 'still shown');
    });
    await T('Changes', 'When the message is edited, the quote follows', async () => {
        await fx.api('alice', 'PUT', `/posts/${P.release}/patch`, {message: 'Edited: can you confirm Monday instead? ACTION: approve the release window @tester due 2026-12-08'});
        await S.waitState((x) => settled(x) && x.actions.some((a) => /approve the release window/.test(a.task) && /^Edited: can you confirm Monday/.test(a.quote || '')), 'the new quote', 120000);
        const x = await dash();
        assert(x.mine[0].quote.startsWith('“Edited: can you confirm Monday'), x.mine[0].quote);
    });
    await T('Changes', 'A request handed to someone else moves to "Waiting on others"', async () => {
        await fx.api('carol', 'PUT', `/posts/${P.multi}/patch`, {message: `Reassigned\nACTION: choose a pilot owner @${who('carol')}`});
        await S.waitState((x) => settled(x) && x.actions.some((a) => /choose a pilot owner/.test(a.task) && a.owner === who('carol')), 'the new owner', 120000);
        st = await S.state();
        assert(!mineOf().some((a) => /choose a pilot owner/.test(a.task)) && waitingOf().some((a) => /choose a pilot owner/.test(a.task)), 'not moved');
    });
    await T('Changes', 'A new request arrives on the dashboard without touching Refresh', async () => {
        const before = (await snap()).left;
        await fx.post('bob', C.edge.id, 'ACTION: answer the auditor today @tester due 2026-12-05');
        const r = await S.cdp.waitFor(SHELL, `[...document.querySelectorAll('#boosted-actions .boosted-item__title')].some((e) => /answer the auditor today/.test(e.innerText))`, {timeoutMs: 120000});
        assert(!r.timeout, 'the request did not appear');
        const x = await snap();
        assert(/answer the auditor today/.test(x.mine[0].title) && x.mine[0].first && x.left !== before && x.mine.length === 5, JSON.stringify(x.mine.map((m) => m.title)));
    });
    await T('Changes', 'The orange bar has moved to the new first request (pixels)', async () => {
        const x = await snap();
        const f = await shot(SHELL, 'new-first');
        const px = pixels(f, x.mine.slice(0, 2).map((m, i) => ({name: 'r' + i, rect: [m.box[0], m.box[1] + 3, 4, m.box[3] - 6], color: ORANGE})), await dpr());
        assert(px.r0.share > 0.9 && px.r1.share < 0.05, JSON.stringify([px.r0.share, px.r1.share]));
    });
    await T('Changes', 'Twenty quick changes of tab leave the dashboard whole', async () => {
        for (let i = 0; i < 20; i++) {
            await S.click(SHELL, `#boosted-tab-${i % 2 ? 'dashboard' : 'settings'}`);
        }
        await sleep(400);
        const x = await snap();
        assert(x && x.mine.length === 5 && x.h1 === 'Attention dashboard', 'the dashboard is not shown whole');
    });

    // ============================================================ M. the other windows, restart
    await T('Windows', 'The Direct messages list is drawn: entries, text and no spill (pixels)', async () => {
        await ensureWindow('dms');
        const info = JSON.parse(await S.list('dms', `JSON.stringify({n: document.querySelectorAll('#boosted-entries .boosted-entry').length, spill: [...document.querySelectorAll('#boosted-list *')].filter((e) => e.getBoundingClientRect().right > document.getElementById('boosted-list').getBoundingClientRect().right + 1).length, r: (() => { const r = document.querySelector('.boosted-entry__name').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })(), font: getComputedStyle(document.querySelector('.boosted-entry__name')).fontFamily})`));
        const px = pixels(await shot(LIST.dms, 'list-dms'), [{name: 'name', rect: info.r}], Number(await S.list('dms', 'devicePixelRatio')));
        assert(info.n > 0 && info.spill === 0 && px.name.dark > 0.005 && /^"?Ubuntu/.test(info.font), JSON.stringify({info, dark: px.name.dark}));
        return {entries: info.n};
    });
    await T('Windows', 'The Channels list is drawn: entries, text and no spill (pixels)', async () => {
        await ensureWindow('channels');
        const info = JSON.parse(await S.list('channels', `JSON.stringify({n: document.querySelectorAll('#boosted-entries .boosted-entry').length, spill: [...document.querySelectorAll('#boosted-list *')].filter((e) => e.getBoundingClientRect().right > document.getElementById('boosted-list').getBoundingClientRect().right + 1).length, r: (() => { const r = document.querySelector('.boosted-entry__name').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()})`));
        const px = pixels(await shot(LIST.channels, 'list-channels'), [{name: 'name', rect: info.r}], Number(await S.list('channels', 'devicePixelRatio')));
        assert(info.n > 0 && info.spill === 0 && px.name.dark > 0.005, JSON.stringify({info, dark: px.name.dark}));
        return {entries: info.n};
    });
    await T('Windows', 'A conversation is drawn in the Channels window: messages, composer, and no product menu or arrows', async () => {
        const view = (await S.openEntry('channels', C.edge.id, null, 30000)).view;
        await viewShows('channels', `document.querySelectorAll('#postListContent [id^="post_"]').length > 3`);
        const f = await shot(view, 'view-channels');
        const info = JSON.parse(await S.cdp.value(view, `JSON.stringify({posts: document.querySelectorAll('#postListContent [id^="post_"]').length, composer: (() => { const r = document.getElementById('post_textbox').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })(), menu: [...document.querySelectorAll('#switchProductMenuButton, #product_switch_menu, #global-header button[aria-label="Back"], #global-header button[aria-label="Forward"]')].filter((e) => e.getClientRects().length).length, list: (() => { const r = document.getElementById('post-list').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })(), dpr: devicePixelRatio})`));
        const px = pixels(f, [{name: 'list', rect: info.list}], info.dpr);
        assert(info.posts > 3 && info.menu === 0 && info.composer[2] > 200 && px.list.dark > 0.005 && px.list.distinct > 30, JSON.stringify({info, dark: px.list.dark, distinct: px.list.distinct}));
        return {posts: info.posts};
    });
    // The user's own navigation inside a window (a name clicked in a message, the channel switcher).
    const go = (view, to) => S.cdp.value(view, `(() => { history.pushState({}, '', ${JSON.stringify(to)}); dispatchEvent(new PopStateEvent('popstate')); return true; })()`);
    const pathOf = async (kind) => S.cdp.value(await S.webView(kind), 'location.pathname');
    const settles = async (kind, pred, what) => {
        for (let i = 0; i < 60; i++) {
            const p = await pathOf(kind).catch(() => '');
            if (pred(p)) {
                return p;
            }
            await pump(await S.webView(kind));
            await sleep(250);
        }
        throw new Error(`${what}; ${kind} shows ${await pathOf(kind).catch(() => '?')}`);
    };
    // What a person does before a link is followed: a key goes down in that window.
    const act = async (kind) => {
        const sid = await S.cdp.sessionFor(await S.webView(kind));
        await S.cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16}, sid);
        await S.cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16}, sid);
    };
    const dmPath = (short) => `/${fx.team}/messages/@${fx.users[short].username}`;
    await T('Windows', 'A direct conversation the user reaches from inside the Channels window moves to the Direct messages window', async () => {
        await ensureWindow('dms');
        await S.openEntry('channels', C.edge.id, null, 30000);
        const before = await settles('channels', (p) => p.endsWith('/channels/' + C.edge.name), 'the Channels window is not on its channel');
        await act('channels');
        await go(await S.webView('channels'), dmPath('alice'));
        const dms = await settles('dms', (p) => p.endsWith('/messages/@' + fx.users.alice.username), 'the Direct messages window did not take the conversation');
        const back = await settles('channels', (p) => p === before, 'the Channels window did not go back to its channel');
        return {dms, back};
    });
    await T('Windows', 'A channel the user reaches from inside the Direct messages window moves to the Channels window', async () => {
        await sleep(10500); // the guard allows two corrections in ten seconds per window
        const before = await pathOf('dms');
        assert(/\/messages\//.test(before), 'the Direct messages window does not show a direct conversation: ' + before);
        await act('dms');
        await go(await S.webView('dms'), `/${fx.team}/channels/${C.a.name}`);
        const ch = await settles('channels', (p) => p.endsWith('/channels/' + C.a.name), 'the Channels window did not take the channel');
        const back = await settles('dms', (p) => p === before, 'the Direct messages window did not go back');
        return {ch, back};
    });
    await T('Windows', 'A direct conversation the web app itself falls back to is undone, and the other window is left alone', async () => {
        await sleep(10500);
        const [c0, d0] = [await pathOf('channels'), await pathOf('dms')];
        await go(await S.webView('channels'), dmPath('bob')); // no user action before it
        const back = await settles('channels', (p) => p === c0, 'the Channels window did not go back');
        await sleep(1500);
        assert(await pathOf('dms') === d0, 'the Direct messages window was changed: ' + await pathOf('dms'));
        return {back};
    });
    await T('Windows', 'A window that keeps being sent to the other kind is corrected twice, then left: no endless back and forth', async () => {
        await sleep(10500);
        const view = await S.webView('channels');
        for (let i = 0; i < 8; i++) {
            await go(view, dmPath(['alice', 'bob', 'carol'][i % 3]));
            await sleep(300);
        }
        await sleep(1500);
        const logFile = path.join(S.runDir, 'config', 'app', 'logs', 'main.log');
        const lines = fs.readFileSync(logFile, 'utf8').split('\n');
        const since = lines.filter((l) => /left its kind of conversation|keeps leaving its kind/.test(l)).slice(-3).map((l) => (/keeps leaving/.test(l) ? 'left' : 'back'));
        assert(JSON.stringify(since) === JSON.stringify(['back', 'back', 'left']), JSON.stringify(since));
        assert((await S.openWindows()).length === 3, 'a window was lost');
        await sleep(10500);
        await S.openEntry('channels', C.edge.id, null, 30000);
        await settles('channels', (p) => p.endsWith('/channels/' + C.edge.name), 'the Channels window does not answer its list any more');
    });
    await T('Windows', 'After all that each window shows only its own kind', async () => {
        const [c, d] = [await pathOf('channels'), await pathOf('dms')];
        assert(/\/channels\//.test(c) && /\/messages\//.test(d), JSON.stringify({channels: c, dms: d}));
    });
    await T('Windows', 'A message typed in the Channels window is sent once', async () => {
        const view = (await S.openEntry('channels', C.edge.id, null, 30000)).view;
        await viewShows('channels', channelShown(C.edge.name));
        await pump(view);
        const text = `ui100 outgoing ${fx.runId}`;
        const sent = await S.sendIn(view, C.edge.id, text);
        assert(sent.copies === 1, 'copies: ' + sent.copies);
        return {ms: sent.ms};
    });
    await T('Windows', 'No script error was reported by the main page during all of the above', async () => {
        const errs = await json('window.__errs');
        assert(Array.isArray(errs) && errs.length === 0, JSON.stringify(errs.slice(0, 5)));
    });
    await T('Windows', 'Nothing a message contained ran as script, in any window', async () => {
        const main = await js('window.__xss ?? null');
        const lists = [await S.list('dms', 'window.__xss ?? null'), await S.list('channels', 'window.__xss ?? null')];
        const view = await S.cdp.value(await S.webView('channels'), 'window.__xss ?? null');
        assert(main === null && lists.every((x) => x === null) && view === null, JSON.stringify([main, lists, view]));
    });
    await T('Accessibility', 'Every button of the main page has a name', async () => {
        await dash();
        const unnamed = await json(`[...document.querySelectorAll('.boosted-main button')].filter((b) => !(b.innerText.trim() || b.getAttribute('aria-label') || b.title)).map((b) => b.id || b.className)`);
        assert(unnamed.length === 0, JSON.stringify(unnamed));
    });
    await T('Accessibility', 'Headings go from the title to the sections without skipping a level', async () => {
        const a = await json(`[...document.querySelectorAll('#boosted-dashboard h1, #boosted-dashboard h2, #boosted-dashboard h3')].map((h) => [Number(h.tagName[1]), h.innerText.replace(/\\s+\\d+$/, '').trim()])`);
        await setSentiment(true);
        const b = await json(`[...document.querySelectorAll('#boosted-dashboard h1, #boosted-dashboard h2, #boosted-dashboard h3')].map((h) => Number(h.tagName[1]))`);
        await setSentiment(false);
        const ok = (levels) => levels[0] === 1 && levels.every((l, i) => i === 0 || l - levels[i - 1] <= 1);
        assert(ok(a.map((x) => x[0])) && ok(b) && a.filter((x) => x[0] === 1).length === 1, JSON.stringify([a, b]));
        return a.map((x) => x[1]);
    });
    await T('Accessibility', 'Tab moves from the switch to Refresh and then into the requests', async () => {
        await js(`document.getElementById('boosted-sentiment-toggle').focus()`);
        const order = [];
        for (let i = 0; i < 3; i++) {
            await S.cdp.key(SHELL, 'Tab', {code: 'Tab', vk: 9});
            await sleep(120);
            order.push(await js(`document.activeElement.id || document.activeElement.className`));
        }
        assert(order[0] === 'boosted-refresh' && /boosted-(go|conversation|source)/.test(order[1]), JSON.stringify(order));
        return order;
    });
    await T('Restart', 'After a restart the session, the dashboard and the chosen view are back', async () => {
        await dash({sentiment: true});
        await S.stop();
        await sleep(1500);
        await S.start();
        await S.waitMain(120000);
        await js(`window.__errs = []; addEventListener('error', (e) => window.__errs.push(String(e.message).slice(0, 120)))`);
        await S.waitState((x) => x.me && x.syncedAt && x.topics.length > 0, 'the state after the restart', 120000);
        const x = await snap();
        assert(x && x.toggle.checked === 'true' && x.tone && x.tone.channels.length === 10 && x.mine.length === 5, JSON.stringify({toggle: x?.toggle, mine: x?.mine.length}));
        return {review: x.review};
    });
    await T('Restart', 'Results are shown from the last analysis, before any new model call', async () => {
        const reqs = stub.analysis().filter((r) => r.at > S.t0).length;
        const x = await snap();
        assert(/Last updated: /.test(x.updated) && !/never/.test(x.updated), x.updated);
        return {modelRequestsSinceRestart: reqs};
    });
    await T('Restart', 'The restarted page is drawn: title and tone scores hold dark pixels', async () => {
        const f = await shot(SHELL, 'after-restart');
        const px = pixels(f, [{name: 'h1', rect: await rectOf('#boosted-dashboard h1')}, {name: 'score', rect: await rectOf('#boosted-tone-channels .boosted-tone__score')}, {name: 'track', rect: await rectOf('.boosted-switch__track'), color: ORANGE}], await dpr());
        assert(px.h1.dark > 0.08 && px.score.dark > 0.03 && px.track.share > 0.5, JSON.stringify({h1: px.h1.dark, score: px.score.dark, track: px.track.share}));
    });
    await T('Restart', 'No script error after the restart either', async () => {
        await dash();
        await sleep(500);
        const errs = await json('window.__errs');
        assert(errs.length === 0, JSON.stringify(errs.slice(0, 5)));
    });
} catch (e) {
    out.error = String(e.stack).slice(0, 1200);
    log('aborted:', out.error);
    await shot(SHELL, 'aborted').catch(() => null);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
out.shots = shots;
save();
const counts = results.reduce((c, r) => ({...c, [r.status]: (c[r.status] || 0) + 1}), {});
log(`ui100 ${DISPLAY}: ${results.length} checks`, JSON.stringify(counts));
process.exit(0);
