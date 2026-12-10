// The things a person reported after an afternoon with the application, checked one by one on
// the mock server: the dashboard on one screen with ten entries a rubric and its token gauge,
// the buttons that start a conversation, drafts in the lists, a link to one's own message in
// a direct conversation, and group conversations named after people.
//   node bench/e2e/uiprobe.mjs [--shots DIR]
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, SHELL, LIST, sleep} from './lib.mjs';

const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const SHOTS = String(arg('shots', ''));
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-uiprobe'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push({name, ok: Boolean(ok)});
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const shot = async (where, name) => {
    if (SHOTS) {
        fs.mkdirSync(SHOTS, {recursive: true});
        await S.cdp.screenshot(where, path.join(SHOTS, name + '.png')).catch((e) => console.log('no screenshot', name, e.message));
    }
};
const dialogOpen = (view) => S.cdp.value(view, `Boolean(document.querySelector('body > .modal, .modal.in, [role="dialog"]'))`);
const closeDialog = async (view) => {
    await S.cdp.eval(view, `(() => { document.querySelectorAll('.modal .close, .modal [aria-label="Close"], [role="dialog"] [aria-label="Close"]').forEach((b) => b.click()); })()`);
    await S.cdp.key(view, 'Escape', {code: 'Escape', vk: 27});
    await sleep(600);
};

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');

    // A group conversation, and a message of the user's own in a direct conversation.
    const group = await fx.api('me', 'POST', '/channels/group', [fx.meId, fx.users.alice.id, fx.users.bob.id]);
    await fx.post('alice', group.id, 'UIPROBE hello both');
    const mine = await fx.post('me', fx.dms.erin.id, 'UIPROBE Hello Erin, sure. My pleasure. See [the notes](https://example.com/notes) for **details**');

    // The accounts outlive a run, and so do their drafts on the server.
    for (const id of [fx.dms.bob.id, fx.dms.carol.id, fx.channels.design.id]) {
        await fx.api('me', 'DELETE', `/users/me/channels/${id}/drafts`).catch(() => {});
    }
    await S.saveSettings({endpoints: [{id: 'ep-a', name: 'Model A (test stub)', url: stub.url, model: 'model-a', allowDMs: true, allowChannels: true}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a', requests: 'ep-a'}, analysisEnabled: true});
    await S.waitState((x) => x.analysis.lastSuccessAt && !x.analysis.pending, 'the analysis', 120000);
    await sleep(1500);

    // ---- dashboard --------------------------------------------------------
    await S.node.eval(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => !x.getTitle().startsWith('Direct') && !x.getTitle().startsWith('Channels') && x.getBounds().width > 400); w.setContentSize(1890, 836); return w.getContentSize(); })()`);
    await sleep(800);
    for (const sentiment of [false, true]) {
        await S.shell(`(() => { const b = document.getElementById('boosted-sentiment-toggle'); if ((b.getAttribute('aria-checked') === 'true') !== ${sentiment}) b.click(); })()`);
        await sleep(400);
        const d = JSON.parse(await S.shell(`JSON.stringify((() => { const c = document.querySelector('.boosted-content'); const dash = document.getElementById('boosted-dashboard'); const fonts = [...dash.querySelectorAll('h1, h2, h3, .boosted-item__title, .boosted-item__text, .boosted-go, .boosted-tone__row, .boosted-bar, .boosted-waiting')].map((e) => parseFloat(getComputedStyle(e).fontSize)); return {win: [innerWidth, innerHeight], pageScrolls: c.scrollHeight > c.clientHeight + 1, bottom: Math.round(dash.getBoundingClientRect().bottom), maxFont: Math.max(...fonts), lists: [...dash.querySelectorAll('ul[id]')].map((l) => ({id: l.id, items: l.children.length, scrolls: l.scrollHeight > l.clientHeight + 1, visible: l.getBoundingClientRect().bottom <= innerHeight})), gauge: document.getElementById('boosted-token-gauge')?.dataset.total ?? null, gaugeText: document.getElementById('boosted-token-gauge')?.innerText ?? null}; })())`));
        check(`dashboard (${sentiment ? 'tone' : 'topics'}): the page does not scroll at ${d.win.join('x')}`, !d.pageScrolls && d.bottom <= d.win[1], JSON.stringify(d.lists));
        check(`dashboard (${sentiment ? 'tone' : 'topics'}): every rubric is on screen`, d.lists.every((l) => l.visible));
        check(`dashboard (${sentiment ? 'tone' : 'topics'}): no text larger than 18 px`, d.maxFont <= 18, `largest ${d.maxFont}px`);
        if (!sentiment) {
            check('dashboard: the token gauge shows what the analysis used', Number(d.gauge) > 0, `${d.gauge} tokens, "${String(d.gaugeText).replace(/\s+/g, ' ')}"`);
        }
        await shot(SHELL, sentiment ? 'dashboard-tone' : 'dashboard-topics');
    }
    const st = await S.state();
    check('dashboard: at most ten entries a rubric, more than five allowed', st.tone.dms.length <= 10 && st.tone.channels.length <= 10);
    const quoted = st.actions.map((a) => a.quote).filter(Boolean);
    check('quotes carry no Markdown', quoted.every((q) => !/\]\(|\*\*/.test(q)), quoted.find((q) => /UIPROBE/.test(q)) ?? `${quoted.length} quotes`);
    const g = [...st.dms, ...st.favorites.dms].find((e) => e.channelId === group.id);
    check('a group conversation is named after the others, not after everybody\'s username', g && !g.name.split(', ').includes('tester'), g?.name);

    // ---- the list windows -------------------------------------------------
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    const dmView = await S.webView('dms');
    const chView = await S.webView('channels');
    await sleep(2500);

    await S.click(LIST.dms, '#boosted-new-message');
    await sleep(2500);
    check('Direct messages: "New message" opens the web app\'s dialog', await dialogOpen(dmView), await S.cdp.value(dmView, `document.querySelector('.modal.in, [role="dialog"]')?.innerText.slice(0, 60).replace(/\\s+/g, ' ') ?? ''`));
    await shot(dmView, 'new-message');
    await closeDialog(dmView);
    for (const [id, what] of [['#boosted-new-channel', 'New channel'], ['#boosted-browse-channels', 'Browse']]) {
        await S.click(LIST.channels, id);
        await sleep(2500);
        check(`Channels: "${what}" opens the web app's dialog`, await dialogOpen(chView), await S.cdp.value(chView, `document.querySelector('.modal.in, [role="dialog"]')?.innerText.slice(0, 60).replace(/\\s+/g, ' ') ?? ''`));
        await shot(chView, what.toLowerCase().replace(' ', '-'));
        await closeDialog(chView);
    }
    const note = await S.list('channels', `document.querySelector('.boosted-list__new-note')?.innerText ?? ''`);
    check('no error note under the buttons', !note, note);

    // ---- a link to one's own message in a direct conversation ---------------
    await S.openEntry('dms', fx.dms.alice.id, null);
    await sleep(1000);
    await S.shell(`window.desktop.boosted.openLink({postId: ${JSON.stringify(mine.id)}})`);
    const there = await S.cdp.waitFor(dmView, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes('UIPROBE Hello Erin'))`, {timeoutMs: 15000});
    check('"Open message" on one\'s own message opens the conversation it is in', !there.timeout, await S.cdp.value(dmView, 'location.pathname'));

    // ---- drafts -------------------------------------------------------------
    await S.openEntry('dms', fx.dms.bob.id, null);
    await sleep(1200);
    await S.cdp.eval(dmView, `document.getElementById('post_textbox').focus()`);
    await S.cdp.type(dmView, 'UIPROBE an unsent message to bob');
    await S.cdp.waitFor(LIST.channels, `!!document.querySelector('.boosted-entry[data-channel-id="${fx.channels.design.id}"]')`, {timeoutMs: 10000});
    await S.openEntry('channels', fx.channels.design.id, null);
    await sleep(1200);
    await S.cdp.eval(chView, `document.getElementById('post_textbox').focus()`);
    await S.cdp.type(chView, 'UIPROBE an unsent note for the design channel');
    // The web app hands a draft to the server when its conversation is left.
    await S.openEntry('dms', fx.dms.alice.id, null);
    await S.openEntry('channels', (await S.state()).channels.find((e) => e.channelId !== fx.channels.design.id).channelId, null);
    const drafted = await S.waitState((x) => x.drafts.dms.some((e) => e.channelId === fx.dms.bob.id) && x.drafts.channels.some((e) => e.channelId === fx.channels.design.id), 'the drafts', 30000).catch((e) => ({error: e.message}));
    check('an unsent message is known as a draft of its conversation, in both windows', !drafted.error, drafted.error ?? drafted.drafts.dms[0].draft.text);
    await S.openEntry('dms', fx.dms.alice.id, null);
    await sleep(800);
    const listed = await S.list('dms', `[...document.querySelectorAll('#boosted-drafts .boosted-entry')].map((e) => e.innerText.replace(/\\s+/g, ' ')).join(' | ')`);
    check('the Direct messages list has a Drafts section with it', /UIPROBE an unsent message to bob/.test(listed), listed);
    await shot(LIST.dms, 'list-dms');
    await shot(LIST.channels, 'list-channels');
    await S.click(LIST.dms, `#boosted-drafts .boosted-entry[data-channel-id="${fx.dms.bob.id}"] .boosted-entry__draft`);
    const kept = await S.cdp.waitFor(dmView, `document.getElementById('post_textbox')?.value === 'UIPROBE an unsent message to bob'`, {timeoutMs: 15000});
    check('opening the draft shows the conversation with the text still in its box', !kept.timeout);

    // The draft survives its window, as the one that was lost should have.
    await S.closeWindow('dms');
    await S.openFrom('main', 'dms');
    const again = await S.webView('dms');
    await S.openEntry('dms', fx.dms.bob.id, null);
    const survived = await S.cdp.waitFor(again, `document.getElementById('post_textbox')?.value === 'UIPROBE an unsent message to bob'`, {timeoutMs: 15000});
    check('the draft is still there after the window was closed and opened again', !survived.timeout);

    // Written and never left: the window is closed two seconds after the last key.
    await S.openEntry('dms', fx.dms.carol.id, null);
    await sleep(1200);
    await S.cdp.eval(again, `document.getElementById('post_textbox').focus()`);
    await S.cdp.type(again, 'UIPROBE typed just before the window was closed');
    await sleep(2000);
    await S.closeWindow('dms');
    await S.openFrom('main', 'dms');
    const third = await S.webView('dms');
    await S.openEntry('dms', fx.dms.carol.id, null);
    const justTyped = await S.cdp.waitFor(third, `document.getElementById('post_textbox')?.value === 'UIPROBE typed just before the window was closed'`, {timeoutMs: 12000});
    check('a message typed just before its window was closed is still there', !justTyped.timeout, await S.cdp.value(third, `document.getElementById('post_textbox')?.value ?? null`));
    // The web app hands a draft to the server when its conversation is left: until then the
    // list cannot know of it. Reported, not counted.
    const known = await S.waitState((x) => x.drafts.dms.some((e) => e.channelId === fx.dms.carol.id), 'that draft', 8000).catch((e) => ({error: e.message}));
    console.log(`NOTE  a draft whose conversation was never left is ${known.error ? 'not listed yet (the server does not have it)' : 'listed'}`);
} catch (e) {
    console.log(String(e.stack).slice(0, 900));
    results.push({name: 'the probe ran to its end', ok: false});
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
