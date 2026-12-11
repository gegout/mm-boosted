// What the application costs on a busy server, as a person uses it: both list windows open, a
// thread open with a draft in its box, and messages, typing and reactions arriving all the time.
// Prints CPU by process every half minute, how long each Mattermost view takes to answer, and
// at the end what each view's JavaScript spent its time in.
//   node bench/e2e/loadprobe.mjs [--minutes 6] [--rate 4] [--variant dev] [--no-thread] [--channels-only]
// --channels-only: nothing that concerns the person directly arrives (no direct message, no mention).
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const MINUTES = Number(arg('minutes', 6));
const RATE = Number(arg('rate', 4)); // events a second
const CHANNELS_ONLY = process.argv.includes('--channels-only');
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-loadprobe'});
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'timeout')]);

async function answerMs(view) {
    const t0 = Date.now();
    const r = await within(S.cdp.value(view, `new Promise((r) => requestAnimationFrame(() => r(1)))`).catch(() => 'error'), 10000);
    return r === 1 ? Date.now() - t0 : r;
}

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.saveSettings({endpoints: [{id: 'ep-a', name: 'Model A (test stub)', url: stub.url, model: 'model-a', allowDMs: true, allowChannels: true}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a', requests: 'ep-a'}, analysisEnabled: true});
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');

    const dm = fx.dms.alice.id;
    const root = await fx.post('alice', dm, 'LOAD a thread to answer in');
    await fx.post('alice', dm, 'LOAD the first reply', root.id);
    const {view} = await S.openEntry('dms', dm, 'LOAD the first reply').catch(() => S.openEntry('dms', dm, 'LOAD a thread'));
    await sleep(1500);
    if (!process.argv.includes('--no-thread')) {
        const opened = await S.cdp.value(view, `(async () => { const post = document.getElementById('post_${root.id}'); if (!post) return 'no post'; post.dispatchEvent(new MouseEvent('mouseover', {bubbles: true})); await new Promise((r) => setTimeout(r, 300)); const b = post.querySelector('.ReplyButton, .ThreadFooter button, .comment-count, [id^="CENTER_commentIcon"]'); if (!b) return 'no button: ' + post.innerText.slice(0, 80); b.click(); for (let i = 0; i < 50; i++) { if (document.getElementById('reply_textbox')) return 'ok'; await new Promise((r) => setTimeout(r, 100)); } return 'no reply box'; })()`);
        console.log('thread:', opened);
        if (opened === 'ok') {
            await S.cdp.eval(view, `document.getElementById('reply_textbox').focus()`);
            await S.cdp.type(view, 'The data sources were the ones we were using.');
        }
    }
    const chView = await S.webView('channels');
    const places = [...Object.values(fx.channels).map((c) => c.id), ...Object.values(fx.dms).map((d) => d.id)];
    const people = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'gina', 'hugo'];
    let sent = 0;
    let stop = false;
    const load = (async () => {
        while (!stop) {
            const who = people[sent % people.length];
            const dmOf = CHANNELS_ONLY ? undefined : fx.dms[who]?.id;
            const roll = sent % 10;
            try {
                if (roll < 5) {
                    // Half of the traffic goes to the channels everybody is in.
                    const place = Object.values(fx.channels)[(sent * 7) % Object.keys(fx.channels).length].id;
                    await fx.api(who, 'POST', '/posts', {channel_id: place, message: `LOAD ${sent} ${'word '.repeat(sent % 30)}https://example.com/${sent}`});
                } else if (roll < 7 && dmOf) {
                    await fx.api(who, 'POST', '/posts', {channel_id: dmOf, message: `LOAD direct ${sent}`, root_id: who === 'alice' && sent % 20 === 5 ? root.id : ''});
                } else if (dmOf) {
                    await fx.api(who, 'POST', '/users/me/typing', {channel_id: roll === 7 ? dmOf : places[sent % places.length]});
                } else {
                    const place = Object.values(fx.channels)[sent % Object.keys(fx.channels).length].id;
                    await fx.api(who, 'POST', roll < 7 ? '/posts' : '/users/me/typing', roll < 7 ? {channel_id: place, message: `LOAD more ${sent}`} : {channel_id: place});
                }
            } catch { /* the load goes on */ }
            sent++;
            await sleep(1000 / RATE);
        }
    })();

    const rounds = Math.max(1, Math.round(MINUTES * 2));
    for (let i = 0; i < rounds; i++) {
        const m = await S.measure(30, {every: 10});
        const p = await within(S.pages(), 20000);
        const procs = p === 'timeout' ? 'pages: timeout' : p.procs.filter((x) => (x.cpuPct ?? 0) >= 1).map((x) => `${x.role} ${x.cpuPct}% ${x.pssMiB}MiB [${x.what.slice(0, 50)}]`).join(' ; ');
        const heaps = p === 'timeout' ? '' : Object.entries(p.heaps).filter(([k]) => k.startsWith('server')).map(([k, v]) => `${k.split('/').slice(2).join('/')} heap ${v.map((x) => x.heapMiB + 'MiB/' + x.nodes + ' nodes').join(',')}`).join(' ; ');
        console.log(`t+${(i + 1) * 30}s sent=${sent} total=${m.cpuPct}% pss=${m.pssMiB}MiB answer dms=${await answerMs(view)}ms channels=${await answerMs(chView)}ms | ${heaps} | ${procs}`);
    }

    // What the views run, under the same load.
    const targets = (await S.cdp.targets()).filter((t) => t.type === 'page');
    const sessions = [];
    for (const t of targets) {
        const s = await within(S.cdp.session(t.targetId), 5000);
        if (s === 'timeout') {
            console.log('no session for', t.url.slice(-50));
            continue;
        }
        await S.cdp.send('Profiler.enable', {}, s);
        await S.cdp.send('Profiler.setSamplingInterval', {interval: 1000}, s);
        await S.cdp.send('Profiler.start', {}, s);
        sessions.push({t, s});
    }
    const SECONDS = 40;
    await sleep(SECONDS * 1000);
    for (const {t, s} of sessions) {
        const prof = (await S.cdp.send('Profiler.stop', {}, s)).result?.profile;
        if (!prof) {
            continue;
        }
        const self = {};
        const idx = new Map(prof.nodes.map((n) => [n.id, n]));
        prof.samples.forEach((id, i) => {
            const n = idx.get(id);
            const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-1)[0].slice(0, 40)}:${n.callFrame.lineNumber}`;
            self[k] = (self[k] || 0) + (prof.timeDeltas[i] || 0);
        });
        const busy = Object.entries(self).filter(([k]) => !k.startsWith('(idle)')).reduce((n, [, v]) => n + v, 0);
        console.log(`== ${t.url.replace(/^https?:\/\/[^/]+/, 'server').slice(0, 70)}  JS busy ${(busy / 10000 / SECONDS).toFixed(1)} %`);
        Object.entries(self).filter(([k]) => !k.startsWith('(idle)')).sort((a, b) => b[1] - a[1]).slice(0, 12).forEach(([k, v]) => console.log(`     ${(v / 10000 / SECONDS).toFixed(2)} %  ${k}`));
    }
    // The window nobody used: does it catch up when somebody comes back to it?
    const marker = `LOAD comeback ${Date.now()}`;
    const shown = (await S.state()).selected.channels;
    const before = await S.cdp.value(chView, `document.querySelectorAll('#postListContent [id^="post_"]').length`).catch(() => 'no answer');
    if (shown) {
        await fx.api('alice', 'POST', '/posts', {channel_id: shown, message: marker});
    }
    stop = true;
    await load;
    const t0 = Date.now();
    await S.setWindowState('channels', 'normal');
    await S.node.eval(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Channels')); w.focus(); require('electron').app.emit('browser-window-focus', {}, w); return 1; })()`);
    const back = await S.cdp.waitFor(chView, `[...document.querySelectorAll('#postListContent [id^="post_"]')].some((p) => p.innerText.includes(${JSON.stringify(marker)}))`, {timeoutMs: 30000});
    console.log(`comeback: shown=${shown} posts before=${before} marker ${back.timeout ? 'NOT shown within 30 s' : 'shown after ' + (Date.now() - t0) + ' ms'}`);
} catch (e) {
    console.log(String(e.stack).slice(0, 800));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
process.exit(0);
