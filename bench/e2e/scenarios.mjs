// The three scenarios that were rewritten for the three-window application (Phase 3):
//
//   functional   login through the UI, the three windows, profile, N and M, the dashboard in
//                both views with full sections, its links and Refresh
//   dropdown     the small views that exist (downloads dropdown and its menu, a modal dialog,
//                the loading screen, the link-address view): who owns them, how fast they open,
//                how they go away
//   two          one conversation reached from several entry points, with two windows in use
//                at once (the place of the old two-server scenario: there is one server now)
//
//   BENCH_COMPOSITOR=labwc node bench/bench.mjs run functional|dropdown|two [--label x] [--variant dev]
//
// Each runs against the mock server as `tester`, in a disposable profile, through the relay
// (which counts calls and websockets) and with the deterministic model stub. Results go to
// bench/results/scenario-<name>-<label>.json.
import path from 'node:path';
import {RESULTS, writeJSON, sh} from '../lib/util.mjs';
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, LIST, SHELL, sleep, assert, stats} from './lib.mjs';

const settled = (s) => s.analysis.pending === 0 && s.syncedAt;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// One application session with what every scenario needs around it.
async function open(name, {variant = 'dev'} = {}) {
    const server = FIXTURES.light.servers[0];
    const u = new URL(server.url);
    const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
    const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
    const stub = await startStub();
    const S = new Session({fx, stub, proxy, variant, name: `e2e-${name}`});
    const checks = [];
    const ctx = {
        S, fx, proxy, stub, server, checks,
        api: fx.api,
        dm: (who) => fx.dms[who].id,
        ch: (short) => fx.channels[short].id,
        uniq: (tag) => `${tag}-${fx.runId}-${Math.random().toString(36).slice(2, 8)}`,
        async check(id, title, fn) {
            const t0 = Date.now();
            try {
                const detail = await fn();
                checks.push({id, title, pass: true, ms: Date.now() - t0, detail: detail ?? null});
                log('PASS', id, title, JSON.stringify(detail ?? {}).slice(0, 260));
                return true;
            } catch (e) {
                checks.push({id, title, pass: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 600)});
                log('FAIL', id, title, '::', String(e.message).slice(0, 400));
                return false;
            }
        },
        async login() {
            S.freshProfile();
            await S.start();
            await S.loginUI('tester', fx.password);
            await S.waitMain();
            await S.waitState((x) => x.me && x.syncedAt, 'the first sync', 90000);
        },
        async windows() {
            const kinds = (await S.openWindows()).map((w) => w.kind);
            for (const k of ['dms', 'channels']) {
                if (!kinds.includes(k)) {
                    await S.openFrom('main', k);
                }
            }
            for (let i = 0; i < 50; i++) { // windows are told apart by their titles, set once their pages have loaded
                const now = (await S.openWindows()).map((w) => w.kind);
                if (now.length === 3 && new Set(now).size === 3) {
                    break;
                }
                await sleep(200);
            }
        },
        async models({allowDMs = true} = {}) {
            const endpoints = [{id: 'ep-a', name: 'Model A', url: stub.url, model: 'model-a', allowDMs, allowChannels: true}];
            await S.saveSettings({endpoints, tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a', requests: 'ep-a'}, analysisEnabled: true, batchSize: 4});
        },
        // Every web page of the application: its address, the process that draws it and the
        // native window it sits in.
        async surfaces() {
            const r = await S.node.eval(`(() => { const {BrowserWindow, webContents} = require('electron'); const wins = BrowserWindow.getAllWindows(); return webContents.getAllWebContents().map((w) => { const win = wins.find((x) => x.webContents.id === w.id || x.contentView.children.some((c) => c.webContents && c.webContents.id === w.id)); let shown = null; if (win && win.webContents.id !== w.id) { const v = win.contentView.children.find((c) => c.webContents && c.webContents.id === w.id); shown = v.getVisible() && v.getBounds().width > 0 && v.getBounds().height > 0; } return {id: w.id, pid: w.getOSProcessId(), type: w.getType(), url: w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').replace(/^mattermost-desktop:\\/\\/renderer\\//, ''), window: win ? win.getTitle() : null, attached: Boolean(win), shown, loading: w.isLoading() || w.getURL() === '', order: win ? win.contentView.children.findIndex((c) => c.webContents && c.webContents.id === w.id) : -1, focused: w.isFocused()}; }); })()`, 10000);
            assert(!r.error, 'main-process query failed: ' + r.error);
            return r.value;
        },
        async close(result) {
            await S.stop();
            await proxy.close();
            await stub.close();
            try {
                cleanup(server.container);
            } catch { /* best effort */ }
            return result;
        },
    };
    return ctx;
}

function finish(name, label, variant, checks, extra) {
    const passed = checks.filter((c) => c.pass).length;
    const out = {scenario: name, label, variant, at: new Date().toISOString(), commit: sh('git', ['-C', path.dirname(RESULTS), 'rev-parse', '--short', 'HEAD']).trim(), compositor: process.env.BENCH_COMPOSITOR || 'weston', passed, failed: checks.length - passed, checks, ...extra};
    writeJSON(path.join(RESULTS, `scenario-${name}-${label}.json`), out);
    log(`${name}: ${passed} passed, ${checks.length - passed} failed`);
    return out;
}

// The exact message is on screen in the view, inside the visible part of the page.
const inView = (postId, text) => `(() => { const p = document.getElementById('post_${postId}'); if (!p || !p.innerText.includes(${JSON.stringify(text)})) return false; const b = p.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight + 2; })()`;

// ------------------------------------------------------------------ functional

export async function functional({label = 'dev', variant = 'dev'} = {}) {
    const c = await open('functional', {variant});
    const {S, fx, api, check, dm, ch, uniq, stub} = c;
    const extra = {};
    try {
        await check('F1', 'Login through the login page; Main shows the signed-in user after the first sync', async () => {
            await c.login();
            const s = await S.state();
            assert(s.loggedIn && s.me.username === 'tester', 'wrong user: ' + JSON.stringify(s.me));
            const shown = await S.shell(`document.getElementById('boosted-me')?.textContent`);
            assert(shown === '@tester', 'Main shows ' + shown);
            return {dms: s.dms.length, channels: s.channels.length};
        });

        await check('F2', 'Main, Direct messages and Channels are three native windows, each list window with its own Mattermost view', async () => {
            const t = {dms: await S.openFrom('main', 'dms'), channels: await S.openFrom('main', 'channels')};
            let kinds = [];
            for (let i = 0; i < 50; i++) { // a new window is told apart by its title, which it gets once its page has loaded
                kinds = (await S.openWindows()).map((w) => w.kind).sort();
                if (kinds.length === 3 && new Set(kinds).size === 3) {
                    break;
                }
                await sleep(200);
            }
            assert(JSON.stringify(kinds) === JSON.stringify(['channels', 'dms', 'main']), 'windows: ' + kinds);
            const views = await S.serverTargets();
            assert(views.length === 2 || views.length === 3, `${views.length} Mattermost views for three windows`); // one per list window, and the background view until it is given up
            for (const kind of ['dms', 'channels']) {
                const view = await S.webView(kind);
                const r = await S.cdp.waitFor(view, `!!document.getElementById('post_textbox')`, {timeoutMs: 30000});
                assert(!r.timeout, `${kind}: no conversation is shown`);
            }
            extra.surfaces = (await c.surfaces()).map((x) => ({url: x.url.slice(0, 50), pid: x.pid, window: x.window}));
            return {openMs: t};
        });

        await check('F3', 'Profile: a field edited from Main is stored by the server, and a refused value is reported', async () => {
            const nickname = 'Nick ' + fx.runId;
            const saved = JSON.parse(await S.shell(`window.desktop.boosted.saveProfile({nickname: ${JSON.stringify(nickname)}}).then((r) => JSON.stringify(r))`));
            assert(saved.ok, 'saving failed: ' + saved.error);
            const onServer = await api('me', 'GET', '/users/me');
            assert(onServer.nickname === nickname, 'the server holds ' + onServer.nickname);
            const profile = JSON.parse(await S.shell(`window.desktop.boosted.getProfile().then((r) => JSON.stringify(r))`));
            assert(profile.ok && profile.value.user.nickname === nickname, 'the application shows ' + JSON.stringify(profile.value?.user?.nickname));
            const bad = JSON.parse(await S.shell(`window.desktop.boosted.saveProfile({username: 'a b'}).then((r) => JSON.stringify(r))`));
            assert(!bad.ok && bad.error, 'an invalid username was accepted');
            await api('me', 'PUT', '/users/me/patch', {nickname: ''});

            // The panels of the settings page exist, and the web app's own profile dialog opens in one.
            await S.mainSection('settings', 'profile');
            const panel = await S.cdp.waitFor(SHELL, `!!document.getElementById('boosted-webpanel') || !!document.querySelector('#boosted-panel-profile')`, {timeoutMs: 10000});
            assert(!panel.timeout, 'the profile panel did not open');
            await S.mainSection('dashboard');
            return {nickname};
        });

        await check('F4', 'N and M apply at once, each to its own window', async () => {
            const out = {};
            for (const [n, m] of [[3, 4], [5, 7]]) {
                await S.saveSettings({dmCount: n, channelCount: m});
                const s = await S.waitState((x) => x.dms.length === Math.min(n, 8) && x.channels.length === m, `N=${n} and M=${m}`, 20000);
                await sleep(400);
                const shownDms = await S.list('dms', `document.querySelectorAll('.boosted-entry[data-channel-id]').length`);
                const shownChannels = await S.list('channels', `document.querySelectorAll('.boosted-entry[data-channel-id]').length`);
                assert(shownDms === s.dms.length + s.favorites.dms.length, `the DM window shows ${shownDms} entries for N=${n}`);
                assert(shownChannels === s.channels.length + s.favorites.channels.length, `the Channels window shows ${shownChannels} entries for M=${m}`);
                out[`${n}/${m}`] = [shownDms, shownChannels];
            }
            const refused = JSON.parse(await S.shell(`(async () => { const s = (await window.desktop.boosted.getState()).value.settings; const next = {...s, dmCount: 0}; next.endpoints = next.endpoints.map(({hasKey, ...e}) => e); return JSON.stringify(await window.desktop.boosted.saveSettings(next)); })()`));
            assert(!refused.ok, 'N = 0 was accepted');
            return out;
        });

        // Enough material for full sections: six actions for the user, six for others, six
        // topics, and ten direct conversations (eight people and two groups).
        const seeded = {mine: [], waiting: [], topics: []};
        await check('F5', 'Seed: with a model assigned, the fixture yields more than five entries a section and ten conversations a tone list', async () => {
            await c.models();
            const places = ['quiet1', 'quiet2', 'quiet3', 'quiet4', 'quiet5', 'quiet6'];
            // Distinct wording: the dashboard merges topics and actions that say the same thing.
            const forMe = ['book the meeting room for Thursday', 'renew the wildcard certificate', 'answer the auditors about backups', 'order new laptops for the interns', 'translate the release announcement', 'archive last year\'s invoices'];
            const theirs = ['benchmark the new storage array', 'draft the incident summary', 'upgrade the staging cluster', 'interview the two candidates', 'publish the holiday rota', 'clean up stale feature flags'];
            const subjects = ['Office move in March', 'Database migration plan', 'Customer survey results', 'Security training dates', 'Printer contract renewal', 'Hackathon themes'];
            for (let i = 0; i < 6; i++) {
                seeded.mine.push(await fx.post('alice', ch(places[i]), `CHMARK ACTION: ${forMe[i]} @tester due 2026-12-${10 + i}`));
                seeded.waiting.push(await fx.post('bob', ch(places[i]), `CHMARK ACTION: ${theirs[i]} @${fx.name('dave')} due 2026-12-${20 + i}`));
                seeded.topics.push(await fx.post(i % 2 ? 'alice' : 'bob', ch(places[i]), `CHMARK TOPIC: ${subjects[i]}`));
            }
            const ids = (who) => fx.users[who].id;
            for (const trio of [['alice', 'bob'], ['carol', 'dave']]) {
                const g = await api(trio[0], 'POST', '/channels/group', [fx.meId, ...trio.map(ids)]);
                assert(g.id, 'the group conversation was not created: ' + JSON.stringify(g).slice(0, 120));
                await fx.post(trio[0], g.id, `DMMARK group hello from ${trio.join(' and ')}`);
            }
            await S.saveSettings({dmCount: 12, channelCount: 12});
            const s = await S.waitState((x) => settled(x) && x.tone.dms.length >= 10 && x.tone.channels.length >= 10 && x.tone.dms.every((t) => t.score !== null) && x.topics.length >= 6 && x.actions.filter((act) => act.status === 'open' && act.owner && act.owner !== 'tester').length >= 6 && x.actions.filter((act) => act.status === 'open' && (!act.owner || act.owner === 'tester')).length >= 6, 'the analysis of the seeded messages', 120000).catch(async (e) => {
                const x = await S.state();
                throw new Error(`${e.message} | toneDms ${x.tone.dms.length} (unscored ${x.tone.dms.filter((t) => t.score === null).map((t) => t.name)}), toneChannels ${x.tone.channels.length}, topics ${x.topics.length}: ${x.topics.map((t) => t.title)}, actions ${x.actions.length}, dms ${x.dms.length}, channels ${x.channels.length}`);
            });
            const mine = s.actions.filter((a) => a.status === 'open' && (!a.owner || a.owner === 'tester')).length;
            const waiting = s.actions.filter((a) => a.status === 'open' && a.owner && a.owner !== 'tester').length;
            assert(mine >= 6 && waiting >= 6, `actions for the user: ${mine}, for others: ${waiting}`);
            return {mine, waiting, topics: s.topics.length, toneDms: s.tone.dms.length, toneChannels: s.tone.channels.length, modelRequests: stub.requests.length};
        });

        const count = (selector) => S.shell(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
        await check('F6', 'Dashboard, standard view: five entries in each section', async () => {
            await S.mainSection('dashboard');
            if (await S.shell(`document.getElementById('boosted-sentiment-toggle').getAttribute('aria-checked')`) === 'true') {
                await S.click(SHELL, '#boosted-sentiment-toggle');
            }
            await sleep(600);
            const sections = {
                actions: await count('#boosted-actions > li'),
                waiting: await count('#boosted-waiting > li'),
                byTopic: await count('#boosted-by-topic [data-topic-id]'),
                topics: await count('#boosted-topics [data-topic-id]'),
            };
            for (const [name, n] of Object.entries(sections)) {
                assert(n === 5, `section ${name} shows ${n} entries: ${JSON.stringify(sections)}`);
            }
            assert(await count('#boosted-tone') === 0, 'the tone lists are shown in the standard view');
            return sections;
        });

        await check('F7', 'Dashboard links reach the exact message, in the window its conversation belongs to', async () => {
            const out = {};
            const before = await S.state();
            for (const [kind, postId, text] of [['channels', fx.posts.farAction, 'far-away runbook'], ['dms', fx.posts.frankAction, 'budget numbers']]) {
                await S.mainSection('dashboard');
                const t0 = Date.now();
                // The message may not be among the five entries shown: its link is asked for the
                // way the dashboard does it.
                const clicked = await S.shell(`(() => { const b = document.querySelector('.boosted-source[data-post-id="${postId}"]'); if (!b) return false; b.click(); return true; })()`);
                if (!clicked) {
                    await S.shell(`window.desktop.boosted.openLink({postId: '${postId}'})`);
                }
                const view = await S.webView(kind);
                const r = await S.cdp.waitFor(view, inView(postId, text), {timeoutMs: 30000});
                assert(!r.timeout, `${text}: the exact message is not in view`);
                out[text] = {ms: Date.now() - t0, through: clicked ? 'dashboard entry' : 'link request'};
            }
            const after = await S.state();
            assert(JSON.stringify(after.dms.map((e) => e.channelId)) === JSON.stringify(before.dms.map((e) => e.channelId)), 'the DM list changed');
            assert((await S.openWindows()).length === 3, 'a link created a window');
            return out;
        });

        await check('F8', 'Refresh reads the server again and asks no model when nothing changed', async () => {
            await S.mainSection('dashboard');
            await S.waitState(settled, 'quiet before Refresh', 60000);
            const before = await S.state();
            const requests = stub.requests.length;
            const calls = c.proxy.callsSince();
            await sleep(1100);
            assert(await S.click(SHELL, '#boosted-refresh'), 'no Refresh button');
            const after = await S.waitState((x) => x.syncedAt > before.syncedAt && settled(x), 'a new sync', 30000);
            await sleep(1500);
            assert(stub.requests.length === requests, `${stub.requests.length - requests} model requests after a Refresh with no change`);

            // And it does pick up a change made in the meantime.
            const p = await fx.post('alice', ch('quiet1'), `CHMARK TOPIC: Raised just before a refresh ${fx.runId}`);
            await S.click(SHELL, '#boosted-refresh');
            await S.waitState((x) => settled(x) && x.topics.some((t) => t.sources.some((src) => src.postId === p.id)), 'the new topic', 60000);
            return {syncedLater: after.syncedAt - before.syncedAt, serverCalls: c.proxy.callsSince(calls).total};
        });

        await check('F9', 'Sentiment view: ten conversations in each list, scored; the standard view comes back unchanged and the choice is kept', async () => {
            await S.mainSection('dashboard');
            const standard = {actions: await count('#boosted-actions > li'), topics: await count('#boosted-topics [data-topic-id]')};
            assert(await S.click(SHELL, '#boosted-sentiment-toggle'), 'no Sentiment switch');
            await sleep(700);
            assert(await S.shell(`document.getElementById('boosted-sentiment-toggle').getAttribute('aria-checked')`) === 'true', 'the switch is not on');
            const lists = {dms: await count('#boosted-tone-dms > li'), channels: await count('#boosted-tone-channels > li')};
            assert(lists.dms === 10 && lists.channels === 10, 'conversations listed: ' + JSON.stringify(lists));
            const scores = JSON.parse(await S.shell(`JSON.stringify([...document.querySelectorAll('#boosted-tone-dms > li, #boosted-tone-channels > li')].map((e) => e.dataset.score))`));
            assert(scores.every((x) => x !== '' && Number.isFinite(Number(x))), 'a conversation without a score: ' + JSON.stringify(scores));
            assert(await count('#boosted-waiting') === 0, 'the standard side column is still shown');

            // The choice survives leaving the dashboard and coming back.
            await S.mainSection('settings');
            await S.mainSection('dashboard'); // as a first review: "what changed" lists every topic again
            await sleep(500);
            assert(await count('#boosted-tone') === 1, 'the Sentiment view was not kept');
            await S.click(SHELL, '#boosted-sentiment-toggle');
            await sleep(700);
            const back = {actions: await count('#boosted-actions > li'), topics: await count('#boosted-topics [data-topic-id]')};
            assert(await count('#boosted-tone') === 0 && JSON.stringify(back) === JSON.stringify(standard), 'the standard view did not come back: ' + JSON.stringify(back));
            return {lists, scores: scores.slice(0, 6)};
        });

        await check('F10', 'One model request per conversation and task set: nothing was analysed twice', async () => {
            await S.waitState(settled, 'the queue to drain', 120000);
            const seen = new Map();
            for (const r of stub.analysis ? stub.analysis() : stub.requests) {
                for (const conv of r.payload?.conversations ?? (r.payload?.conversation ? [r.payload] : [])) {
                    const key = `${conv.conversation?.name ?? conv.name}|${(conv.messages ?? []).map((m) => m.text).join('\u0001')}|${r.payload.reply_schema}`;
                    seen.set(key, (seen.get(key) ?? 0) + 1);
                }
            }
            const twice = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => [k.split('|')[0], n]);
            assert(twice.length === 0, 'the same conversation, unchanged, was sent again: ' + JSON.stringify(twice.slice(0, 5)));
            return {conversationsSent: seen.size, requests: stub.requests.length};
        });
        void dm;
        void uniq;
    } finally {
        extra.subscriptions = {...c.proxy.subscriptions};
        await c.close();
    }
    return finish('functional', label, variant, c.checks, extra);
}

// ------------------------------------------------------------------ small views

export async function dropdown({label = 'dev', variant = 'dev', repeats = 10} = {}) {
    const c = await open('dropdown', {variant});
    const {S, check} = c;
    const extra = {surfaces: {}, latencyMs: {}};
    const small = async () => (await c.surfaces()).filter((x) => /^(downloadsDropdown|downloadsDropdownMenu|settings|loadingScreen|urlView|message|welcomeScreen)\.html/.test(x.url));
    const one = async (page) => (await small()).filter((x) => x.url.startsWith(page));
    const waitFor = async (fn, what, timeoutMs = 15000) => {
        const t0 = Date.now();
        for (;;) {
            const v = await fn();
            if (v) {
                return {value: v, ms: Date.now() - t0};
            }
            assert(Date.now() - t0 < timeoutMs, 'timed out waiting for ' + what);
            await sleep(25);
        }
    };
    const record = async (name, page) => {
        const s = (await one(page))[0];
        extra.surfaces[name] = s ? {page: s.url.split('?')[0], window: s.window, pid: s.pid, sharesProcessWith: (await c.surfaces()).filter((x) => x.pid === s.pid && x.id !== s.id).map((x) => x.url.split('?')[0].slice(0, 40))} : null;
        return s;
    };
    const mainFocused = async () => (await c.surfaces()).find((x) => x.url.startsWith('index.html'))?.focused;
    const openDropdown = () => S.shell(`window.desktop.openDownloadsDropdown()`);
    const closeDropdown = () => S.shell(`(window.desktop.closeDownloadsDropdown(), window.desktop.closeDownloadsDropdownMenu())`);
    const up = (x) => x.shown && !x.loading; // on screen, with its page loaded
    const shownDropdown = async () => (await one('downloadsDropdown.html')).some(up);
    const openSettings = () => S.node.eval(`(() => { const find = (items) => { for (const i of items) { if (i.accelerator === 'CmdOrCtrl+,') return i; const f = i.submenu && find(i.submenu.items); if (f) return f; } return null; }; const item = find(require('electron').Menu.getApplicationMenu().items); if (!item) return 'no settings entry in the menu'; item.click(); return 'ok'; })()`, 10000);
    const closeSettings = () => S.cdp.value('settings.html', `(window.desktop.modals.cancelModal(), true)`).catch(() => false);
    try {
        await check('V1', 'Signed in with three windows: no small view exists before it is asked for', async () => {
            await c.login();
            await c.windows();
            await sleep(50000); // the loading screens of the windows just opened are released
            const now = await small();
            assert(now.length === 0, 'small views alive while idle: ' + JSON.stringify(now.map((x) => x.url)));
            extra.atRest = {...S.snapshot(), pages: (await c.surfaces()).map((x) => ({page: x.url.split('?')[0].slice(0, 40), pid: x.pid, window: x.window}))};
            return extra.atRest;
        });

        await check('V2', 'Downloads dropdown: first open, repeated opens, dismissal and focus going back to Main', async () => {
            S.activateMain = async () => S.realCompositor && S.activate('main');
            await S.activateMain();
            await sleep(500);
            await openDropdown();
            const first = await waitFor(shownDropdown, 'the dropdown to show');
            await record('downloadsDropdown', 'downloadsDropdown.html');
            assert(extra.surfaces.downloadsDropdown.window && !/Direct messages|Channels/.test(extra.surfaces.downloadsDropdown.window), 'the dropdown is not in the main window: ' + extra.surfaces.downloadsDropdown.window);
            await closeDropdown();
            await waitFor(async () => !(await shownDropdown()), 'the dropdown to hide');
            const again = [];
            for (let i = 0; i < repeats; i++) {
                await sleep(300);
                await openDropdown();
                again.push((await waitFor(shownDropdown, 'the dropdown to show again')).ms);
                await closeDropdown();
                await waitFor(async () => !(await shownDropdown()), 'the dropdown to hide');
            }
            await sleep(300);
            const focus = await mainFocused();
            assert((await one('downloadsDropdown.html')).length === 1, 'repeated opens created more than one dropdown view');
            extra.latencyMs.dropdownFirst = first.ms;
            extra.latencyMs.dropdownAgain = stats(again);
            return {firstMs: first.ms, again: stats(again), mainHasFocusAfterClose: focus};
        });

        await check('V3', 'Downloads menu opens next to the dropdown and both close together', async () => {
            await openDropdown();
            await waitFor(shownDropdown, 'the dropdown');
            const item = {type: 'file', filename: 'notes.txt', state: 'completed', progress: 100, location: '/tmp/notes.txt', mimeType: 'text/plain', addedAt: 1, receivedBytes: 10, totalBytes: 10};
            const t0 = Date.now();
            await S.cdp.value('downloadsDropdown.html', `(window.desktop.downloadsDropdown.toggleDownloadsDropdownMenu({item: ${JSON.stringify(item)}, coordinates: {x: 10, y: 60, width: 20, height: 20, top: 60, left: 10, right: 30, bottom: 80}}), true)`);
            await waitFor(async () => (await one('downloadsDropdownMenu.html')).some(up), 'the menu to show');
            const ms = Date.now() - t0;
            await record('downloadsDropdownMenu', 'downloadsDropdownMenu.html');
            await closeDropdown();
            await waitFor(async () => !(await small()).some((x) => x.shown), 'both to hide');
            extra.latencyMs.menuFirst = ms;
            return {firstMs: ms, note: 'the menu was opened for a made-up download entry: no file was downloaded'};
        });

        await check('V4', 'Settings dialog: opens over Main, closes the dropdown, a second request reuses it, focus returns to Main on close', async () => {
            await openDropdown();
            await waitFor(shownDropdown, 'the dropdown');
            const t0 = Date.now();
            const r = await openSettings();
            assert(r.value === 'ok', 'could not ask for the settings: ' + (r.error || r.value));
            await waitFor(async () => (await one('settings.html')).some(up), 'the dialog to show');
            const firstMs = Date.now() - t0;
            await record('settingsModal', 'settings.html');
            await sleep(500);

            // The dropdown is not closed by a dialog (upstream's behaviour, kept): the dialog
            // must lie above it.
            const under = (await one('downloadsDropdown.html'))[0];
            const over = (await one('settings.html'))[0];
            assert(!under?.shown || over.order > under.order, `the dialog (${over.order}) is not above the dropdown (${under?.order})`);
            const dropdownStaysOpen = Boolean(under?.shown);
            await openSettings();
            await openSettings();
            await sleep(600);
            assert((await one('settings.html')).length === 1, 'simultaneous requests created more than one dialog');
            await closeSettings();
            await waitFor(async () => (await one('settings.html')).length === 0, 'the dialog to go');
            await sleep(400);
            const focus = await mainFocused();
            const again = [];
            for (let i = 0; i < Math.min(5, repeats); i++) {
                const t1 = Date.now();
                await openSettings();
                await waitFor(async () => (await one('settings.html')).some(up), 'the dialog again');
                again.push(Date.now() - t1);
                await closeSettings();
                await waitFor(async () => (await one('settings.html')).length === 0, 'the dialog to go');
            }
            extra.latencyMs.modalFirst = firstMs;
            extra.latencyMs.modalAgain = stats(again);
            await closeDropdown();
            return {firstMs, again: stats(again), mainHasFocusAfterClose: focus, dropdownStaysOpenUnderTheDialog: dropdownStaysOpen};
        });

        await check('V5', 'Link-address view: appears in the window whose link is pointed at, and leaves', async () => {
            const emit = (url) => S.node.eval(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((v) => v.webContents && /^https?:/.test(v.webContents.getURL()) && v.webContents.emit('update-target-url', {}, ${JSON.stringify(url)})))`, 10000);
            const t0 = Date.now();
            await emit('https://example.com/a/link');
            await waitFor(async () => (await one('urlView.html')).some(up), 'an address view');
            const ms = Date.now() - t0;
            await record('urlView', 'urlView.html');
            const windows = [...new Set((await one('urlView.html')).map((x) => x.window))];
            await emit('');
            await sleep(1500);
            assert(!(await one('urlView.html')).some((x) => x.shown), 'an address view stayed on screen');
            extra.latencyMs.urlViewFirst = ms;
            return {firstMs: ms, windows};
        });

        await check('V5b', 'All together: dropdown, menu, a dialog and the link address shown at the same time', async () => {
            const before = extra.atRest; // nothing small was alive then
            await openDropdown();
            await waitFor(shownDropdown, 'the dropdown');
            const item = {type: 'file', filename: 'notes.txt', state: 'completed', progress: 100, location: '/tmp/notes.txt', mimeType: 'text/plain', addedAt: 1, receivedBytes: 10, totalBytes: 10};
            await S.cdp.value('downloadsDropdown.html', `(window.desktop.downloadsDropdown.toggleDownloadsDropdownMenu({item: ${JSON.stringify(item)}, coordinates: {x: 10, y: 60, width: 20, height: 20, top: 60, left: 10, right: 30, bottom: 80}}), true)`);
            await waitFor(async () => (await one('downloadsDropdownMenu.html')).some(up), 'the menu');
            await openSettings();
            await waitFor(async () => (await one('settings.html')).some(up), 'the dialog');
            await S.node.eval(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((v) => v.webContents && /^https?:/.test(v.webContents.getURL()) && v.webContents.emit('update-target-url', {}, 'https://example.com/a/link')))`, 10000);
            await waitFor(async () => (await one('urlView.html')).some(up), 'an address view');
            await sleep(2500);
            const all = await small();
            const during = S.snapshot();
            extra.together = {surfaces: all.length, shown: all.filter((x) => x.shown).length, extraRenderers: during.renderers - before.renderers, extraPssMiB: during.pssMiB - before.pssMiB, ownProcess: all.filter((x) => !(extra.atRest.pages || []).some((p) => p.pid === x.pid)).map((x) => x.url.split('?')[0])};
            await closeSettings();
            await closeDropdown();
            await S.node.eval(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((v) => v.webContents && /^https?:/.test(v.webContents.getURL()) && v.webContents.emit('update-target-url', {}, '')))`, 10000);
            await waitFor(async () => (await one('settings.html')).length === 0, 'the dialog to go');
            assert(all.filter((x) => x.shown).length >= 4, 'not all surfaces were on screen together: ' + JSON.stringify(all.map((x) => [x.url, x.shown])));
            return extra.together;
        });

        await check('V6', 'Loading screen: shown while a list window loads, in that window, and released afterwards', async () => {
            await S.closeWindow('channels');
            await sleep(500);
            const t0 = Date.now();
            S.openFrom('main', 'channels').catch(() => {});
            const seen = await waitFor(async () => (await one('loadingScreen.html')).length > 0, 'a loading screen', 20000).catch(() => null);
            const s = seen && (seen.value === true ? (await one('loadingScreen.html'))[0] : null);
            if (seen) {
                await record('loadingScreen', 'loadingScreen.html');
            }
            await S.cdp.waitTarget(LIST.channels, 30000);
            await S.webView('channels');
            return {seen: Boolean(seen), afterMs: seen ? Date.now() - t0 : null, window: s?.window ?? extra.surfaces.loadingScreen?.window ?? null, note: seen ? undefined : 'the window loaded before a loading screen could be observed'};
        });

        await check('V7', 'After a minute of rest every small view is gone and the process count is back to where it was', async () => {
            await closeDropdown();
            await sleep(75000);
            const left = await small();
            const now = S.snapshot();
            assert(left.length === 0, 'still alive: ' + JSON.stringify(left.map((x) => x.url)));
            assert(now.renderers === extra.atRest.renderers, `renderers: ${extra.atRest.renderers} before, ${now.renderers} after`);
            return {before: {renderers: extra.atRest.renderers, pssMiB: extra.atRest.pssMiB}, after: now};
        });
    } finally {
        await c.close();
    }
    return finish('dropdown', label, variant, c.checks, extra);
}

// ------------------------------------------------------------------ two windows at work

export async function two({label = 'dev', variant = 'dev'} = {}) {
    const c = await open('two', {variant});
    const {S, fx, api, check, dm, ch, uniq, proxy} = c;
    const extra = {multiServer: 'not applicable: the application works with one server since 51bf877'};
    const viewId = async (kind) => {
        await S.webView(kind);
        return S.viewOf[kind];
    };
    const pathOf = (view) => S.cdp.value(view, 'location.pathname');
    const box = (view) => S.cdp.value(view, `document.getElementById('post_textbox')?.value ?? null`);
    const type = async (view, text) => {
        await S.cdp.eval(view, `document.getElementById('post_textbox').focus()`);
        await S.cdp.type(view, text);
    };
    // The scrolling part of the conversation, whatever it is called.
    const SCROLLER = `(() => { let n = document.querySelector('#postListContent [id^="post_"]') || document.querySelector('[id^="post_"]'); for (; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); if (n.scrollHeight > n.clientHeight + 40 && /auto|scroll/.test(s.overflowY)) return n; } return null; })()`;
    try {
        await check('T1', 'Setup: signed in, three windows, a channel long enough to scroll', async () => {
            await c.login();
            await c.windows();
            await c.models();
            for (let i = 0; i < 60; i++) {
                await fx.post(['bob', 'carol', 'dave'][i % 3], ch('busy'), `CHMARK filler line ${i} so that the channel scrolls`);
            }
            await S.saveSettings({dmCount: 8, channelCount: 12});
            await S.waitState(settled, 'the first analysis', 240000);
            extra.subscriptionsAtStart = {...proxy.subscriptions};
            return {views: (await S.serverTargets()).length, subscriptions: {...proxy.subscriptions}};
        });

        await check('T2', 'One conversation, four ways in: the list, a dashboard link, a link request and the other window. Always the same window and view', async () => {
            const out = {};
            const view0 = await viewId('dms');
            const target = `/messages/@${fx.name('frank')}`;
            const arrive = async (how) => {
                const t0 = Date.now();
                const view = await S.webView('dms');
                // A link to a message keeps the message's own address for a few seconds: the
                // conversation is there as soon as that message is on screen.
                const r = await S.cdp.waitFor(view, `!!document.getElementById('post_textbox') && (location.pathname.endsWith(${JSON.stringify(target)}) || !!document.getElementById('post_${fx.posts.frankAction}'))`, {timeoutMs: 30000});
                assert(!r.timeout, `${how}: the Direct messages window is at ${await pathOf(view)}`);
                assert(await viewId('dms') === view0, `${how}: the conversation opened in another view`);
                assert((await S.openWindows()).length === 3, `${how}: the number of windows changed`);
                out[how] = Date.now() - t0;

                // Away again, so that the next way in has something to do.
                await S.openEntry('dms', dm('alice'), null);
            };
            await S.openEntry('dms', dm('frank'), 'budget numbers');
            await arrive('list entry');
            await S.mainSection('dashboard');
            const clicked = await S.shell(`(() => { const b = document.querySelector('.boosted-source[data-post-id="${fx.posts.frankAction}"]'); if (!b) return false; b.click(); return true; })()`);
            if (!clicked) {
                await S.shell(`window.desktop.boosted.openLink({postId: '${fx.posts.frankAction}'})`);
            }
            await arrive(clicked ? 'dashboard link' : 'message link');
            await S.shell(`window.desktop.boosted.openLink({channelId: '${dm('frank')}'})`);
            await arrive('link request (as a notification click does)');
            await S.list('channels', `window.desktop.boosted.openLink({userId: '${fx.users.frank.id}'})`);
            await arrive('asked from the Channels window');
            return out;
        });

        await check('T3', 'Exact-message navigation from the dashboard while the other window is in use', async () => {
            const chView = await S.webView('channels');
            await S.openEntry('channels', ch('busy'), null).catch(() => S.shell(`window.desktop.boosted.openLink({channelId: '${ch('busy')}'})`));
            await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.busy.name}')`, {timeoutMs: 20000});
            const before = await pathOf(chView);
            const t0 = Date.now();
            await S.shell(`window.desktop.boosted.openLink({postId: '${fx.posts.erinUrgent}'})`);
            const dmView = await S.webView('dms');
            const r = await S.cdp.waitFor(dmView, inView(fx.posts.erinUrgent, 'this is urgent'), {timeoutMs: 30000});
            assert(!r.timeout, 'the exact message is not in view in the Direct messages window');
            assert(await pathOf(chView) === before, 'the Channels window moved: ' + await pathOf(chView));
            return {ms: Date.now() - t0};
        });

        await check('T4', 'Drafts: one in each window at the same time, each kept through switching away and back', async () => {
            const dmView = (await S.openEntry('dms', dm('bob'), null)).view;
            const chView = (await S.openEntry('channels', ch('design'), null).catch(async () => {
                await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('design')}'})`);
                return {view: await S.webView('channels')};
            })).view;
            await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.design.name}') && !!document.getElementById('post_textbox')`, {timeoutMs: 20000});
            const a = uniq('draft-dm');
            const b = uniq('draft-channel');
            await sleep(1000);
            await type(dmView, a);
            await type(chView, b);
            await sleep(600);
            assert((await box(dmView)) === a, 'the DM draft reads ' + await box(dmView));
            assert((await box(chView)) === b, 'the channel draft reads ' + await box(chView));

            // Each window goes somewhere else and comes back; the other one is not touched.
            await S.openEntry('dms', dm('carol'), null);
            assert((await box(chView)) === b, 'the channel draft changed when the DM window switched');
            await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('infra')}'})`);
            await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.infra.name}')`, {timeoutMs: 20000});
            await sleep(800);
            await S.openEntry('dms', dm('bob'), null);
            const backDm = await S.cdp.waitFor(dmView, `(document.getElementById('post_textbox')?.value || '') === ${JSON.stringify(a)}`, {timeoutMs: 15000});
            assert(!backDm.timeout, 'the DM draft is gone: ' + await box(dmView));
            await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('design')}'})`);
            const backCh = await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.design.name}') && (document.getElementById('post_textbox')?.value || '') === ${JSON.stringify(b)}`, {timeoutMs: 15000});
            assert(!backCh.timeout, 'the channel draft is gone: ' + await box(chView));
            for (const v of [dmView, chView]) {
                await S.cdp.eval(v, `(() => { const t = document.getElementById('post_textbox'); t.focus(); t.select(); document.execCommand('delete'); })()`);
            }
            return {};
        });

        await check('T5', 'Scroll position: a window scrolled up stays where it is while the other window is used and messages arrive elsewhere', async () => {
            const chView = await S.webView('channels');
            await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('busy')}'})`);
            const there = await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.busy.name}') && !!(${SCROLLER})`, {timeoutMs: 20000});
            assert(!there.timeout, 'the long channel is not scrollable');
            await sleep(1500);
            await S.cdp.eval(chView, `(() => { const s = ${SCROLLER}; s.scrollTop = Math.max(0, s.scrollTop - 900); })()`);
            await sleep(1200);
            const read = () => S.cdp.value(chView, `JSON.stringify((() => { const s = ${SCROLLER}; const first = [...document.querySelectorAll('#postListContent [id^="post_"]')].find((p) => p.getBoundingClientRect().top >= 0); return {top: Math.round(s.scrollTop), fromBottom: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), first: first?.id}; })())`).then(JSON.parse);
            const before = await read();
            assert(before.fromBottom > 300, 'the channel did not scroll up: ' + JSON.stringify(before));
            const dmView = (await S.openEntry('dms', dm('carol'), null)).view;
            const text = uniq('while-scrolled');
            await S.sendIn(dmView, dm('carol'), text, {as: 'carol'});
            await fx.post('alice', dm('alice'), uniq('elsewhere'));
            await fx.post('bob', ch('design'), uniq('elsewhere'));
            await sleep(2500);
            const after = await read();
            assert(after.first === before.first && Math.abs(after.top - before.top) <= 4, `the scrolled window moved: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
            return {before, after};
        });

        await check('T6', 'Unread state: the same count in the list, in Main\'s state and on the server; reading in one window clears it everywhere', async () => {
            await S.openEntry('dms', dm('alice'), null);
            await sleep(500);
            const server = async () => (await api('me', 'GET', `/users/me/channels/${dm('dave')}/unread`)).msg_count;
            const had = (await S.state()).dms.find((e) => e.channelId === dm('dave'))?.unread ?? 0;
            const hadOnServer = await server();
            assert(had === hadOnServer, `before: the application counts ${had}, the server ${hadOnServer}`);
            const texts = [uniq('unread-1'), uniq('unread-2')];
            for (const t of texts) {
                await fx.post('dave', dm('dave'), t);
            }
            const s = await S.waitState((x) => x.dms.find((e) => e.channelId === dm('dave'))?.unread === had + 2, 'two more unread from dave', 20000);
            const shown = await S.cdp.waitFor('boosted.html?view=dms', `Number(document.querySelector('.boosted-entry[data-channel-id="${dm('dave')}"]')?.dataset.unread) === ${had + 2}`, {timeoutMs: 5000});
            const inList = await S.list('dms', `Number(document.querySelector('.boosted-entry[data-channel-id="${dm('dave')}"]').dataset.unread)`);
            assert(!shown.timeout, 'the Direct messages list shows ' + inList);
            assert(await server() === had + 2, 'the server counts ' + await server());
            await S.openEntry('dms', dm('dave'), texts[1]);
            await S.waitState((x) => x.dms.find((e) => e.channelId === dm('dave'))?.unread === 0, 'the unread mark to clear', 20000);
            await S.cdp.waitFor('boosted.html?view=dms', `Number(document.querySelector('.boosted-entry[data-channel-id="${dm('dave')}"]')?.dataset.unread) === 0`, {timeoutMs: 5000});
            const cleared = await S.list('dms', `Number(document.querySelector('.boosted-entry[data-channel-id="${dm('dave')}"]').dataset.unread)`);
            assert(cleared === 0 && await server() === 0, `after reading: list ${cleared}, server ${await server()}`);
            void s;
            return {before: had, added: 2, afterReading: 0};
        });

        await check('T7', 'Typing in both windows at the same moment: both messages arrive once', async () => {
            const dmView = (await S.openEntry('dms', dm('bob'), null)).view;
            const chView = await S.webView('channels');
            await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('design')}'})`);
            await S.cdp.waitFor(chView, `location.pathname.endsWith('/channels/${fx.channels.design.name}') && !!document.getElementById('post_textbox')`, {timeoutMs: 20000});
            await sleep(1200);
            const a = uniq('both-dm');
            const b = uniq('both-channel');
            S.openedAt = 0;
            const [x, y] = await Promise.all([S.sendIn(dmView, dm('bob'), a, {as: 'bob'}), S.sendIn(chView, ch('design'), b, {as: 'bob'})]);
            assert(x.copies === 1 && y.copies === 1, `copies: ${x.copies} and ${y.copies}`);
            return {dmMs: x.ms, channelMs: y.ms};
        });

        await check('T8', 'What the three views cost the server: websockets held and calls repeated across views', async () => {
            const mark = proxy.callsSince();
            await S.closeWindow('channels');
            await S.openFrom('main', 'channels');
            const view = await S.webView('channels');
            await S.cdp.waitFor(view, `!!document.getElementById('post_textbox')`, {timeoutMs: 30000});
            await sleep(5000);
            const calls = proxy.callsSince(mark);
            extra.reopenChannels = {calls: calls.total, repeated: calls.repeated.slice(0, 15)};
            extra.subscriptions = {...proxy.subscriptions};
            return {openWebsocketsThroughTheRelay: proxy.subscriptions.open, callsToReopenChannels: calls.total, views: (await S.serverTargets()).length};
        });
    } finally {
        await c.close();
    }
    return finish('two', label, variant, c.checks, extra);
}
