// Do the two list windows show a conversation on the real desktop? Opens them and reports what
// each Mattermost view holds over time.   BENCH_DISPLAY=desktop node bench/e2e/desktopviews.mjs
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS} from '../lib/util.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-desktopviews'});
const out = {display: process.env.BENCH_DISPLAY || 'headless', samples: []};
const PROBE = `JSON.stringify({vis: document.visibilityState, focus: document.hasFocus(), path: location.pathname, ready: document.readyState, composer: !!document.getElementById('post_textbox'), posts: document.querySelectorAll('#postListContent [id^="post_"]').length, inner: [innerWidth, innerHeight], body: document.body.innerText.length, root: !!document.getElementById('root')?.children.length, loading: !!document.querySelector('.loading-screen, .LoadingSpinner')})`;
async function sample(tag) {
    const row = {tag, t: Date.now(), windows: (await S.windows()).map((w) => `${w.kind}:${w.state}:${w.bounds ? [w.bounds.width, w.bounds.height] : ''}`)};
    for (const kind of ['dms', 'channels']) {
        try {
            const view = await S.webView(kind);
            row[kind] = JSON.parse(await S.cdp.value(view, PROBE));
        } catch (e) {
            row[kind] = {error: String(e.message).slice(0, 200)};
        }
    }
    row.views = (await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getType(), w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').slice(0, 60), w.isLoading(), w.isCrashed()])`, 10000)).value;
    out.samples.push(row);
    console.log(JSON.stringify(row));
}
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await sample('dms opened');
    await S.openFrom('main', 'channels');
    for (const s of [0, 8]) {
        await sleep((s ? 5 : 0) * 1000);
        await sample(`after channels +${s}s`);
    }
    // Are frames being produced? A window the compositor does not show gets none, and the web
    // app draws its message list on a frame.
    const frames = async (kind) => {
        const view = await S.webView(kind);
        return JSON.parse(await S.cdp.value(view, `new Promise((res) => { let n = 0; const tick = () => { n++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); setTimeout(() => res(JSON.stringify({frames2s: n, posts: document.querySelectorAll('#postListContent [id^="post_"]').length})), 2000); })`));
    };
    const RAF = `new Promise((res) => { let n = 0; const tick = () => { n++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); setTimeout(() => res(n), 2000); })`;
    console.log('FRAMES main page', await S.shell(RAF), 'dms list', await S.list('dms', RAF), 'channels list', await S.list('channels', RAF));
    const wins = await S.node.eval(`JSON.stringify(require('electron').BrowserWindow.getAllWindows().map((w) => ({t: w.getTitle().slice(0, 12), focused: w.isFocused(), visible: w.isVisible(), min: w.isMinimized(), b: w.getBounds()})))`, 10000);
    console.log('WINDOWS', wins.value, 'display', (await S.node.eval(`JSON.stringify(require('electron').screen.getPrimaryDisplay().workAreaSize)`, 10000)).value);
    for (const kind of ['dms', 'channels']) {
        console.log(kind, 'FRAMES as opened', JSON.stringify(await frames(kind)));
    }
    for (const kind of ['dms', 'channels', 'dms']) {
        const r = await S.node.eval(`(() => { const e = require('electron'); const w = e.BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('${kind === 'dms' ? 'Direct' : 'Channels'}')); if (!w) return 'no window'; w.show(); w.moveTop(); w.focus(); return JSON.stringify({title: w.getTitle(), focused: w.isFocused(), visible: w.isVisible(), bounds: w.getBounds()}); })()`, 10000);
        await sleep(2500);
        console.log(kind, 'RAISED', r.value, 'FRAMES', JSON.stringify(await frames(kind)), 'other', JSON.stringify(await frames(kind === 'dms' ? 'channels' : 'dms')));
    }
    const st = await S.state();
    for (const kind of ['dms', 'channels']) {
        const entry = st[kind][1] ?? st[kind][0];
        try {
            const r = await S.openEntry(kind, entry.channelId, null, 20000);
            console.log(kind, 'openEntry ms', r.ms);
        } catch (e) {
            console.log(kind, 'openEntry failed', String(e.message).slice(0, 200));
        }
    }
    await sample('after openEntry');
} catch (e) {
    out.error = String(e.stack).slice(0, 800);
    console.log(out.error);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
fs.writeFileSync(path.join(RESULTS, 'desktopviews.json'), JSON.stringify(out, null, 1));
process.exit(0);
