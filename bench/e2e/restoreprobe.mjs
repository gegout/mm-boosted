// After minimise and restore: does a conversation with a fresh incoming message open and show it?
//   node bench/e2e/restoreprobe.mjs [--minimized 90]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const i = process.argv.indexOf('--minimized');
const MIN = i === -1 ? 90 : Number(process.argv[i + 1]);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-restoreprobe'});
const out = {};
const page = `JSON.stringify({vis: document.visibilityState, path: location.pathname, composer: !!document.getElementById('post_textbox'), posts: document.querySelectorAll('#postListContent [id^="post_"]').length, last: [...document.querySelectorAll('#postListContent [id^="post_"]')].slice(-1)[0]?.innerText.slice(-40)})`;
async function round(name) {
    const r = {};
    for (const [kind, who, channelId] of [['dms', 'alice', fx.dms.alice.id], ['dms', 'bob', fx.dms.bob.id], ['channels', 'bob', fx.channels.release.id], ['channels', 'alice', fx.channels.design.id]]) {
        const text = `probe-${name}-${kind}-${who}-${Date.now()}`;
        await fx.post(who, channelId, text);
        await sleep(2500);
        const key = `${kind}:${who}`;
        try {
            const o = await S.openEntry(kind, channelId, text, 12000);
            r[key] = {ok: true, ms: o.ms};
        } catch (e) {
            r[key] = {ok: false, error: e.message, listed: await S.list(kind, `!!document.querySelector('.boosted-entry[data-channel-id="${channelId}"]')`)};
        }
        r[key].page = JSON.parse(await S.cdp.value(await S.webView(kind), page));
        r[key].wanted = text.slice(-40);
    }
    out[name] = r;
    console.log(name, JSON.stringify(r, null, 1));
}
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(8000);
    await round('before');
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'minimized');
    }
    await sleep(MIN * 1000);
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'normal');
    }
    await sleep(2000);
    out.windows = await S.windows();
    console.log(JSON.stringify(out.windows));
    await round('after');
    const raf = `new Promise((res) => { let n = 0; const f = () => { n++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => res(n), 1000); })`;
    for (const kind of ['dms', 'channels']) {
        console.log('raf', kind, await S.cdp.value(await S.webView(kind), raf), 'list page raf', await S.list(kind, raf));
    }
    console.log('wc state', JSON.stringify((await S.node.eval(`require('electron').webContents.getAllWebContents().filter((w) => /^http/.test(w.getURL())).map((w) => [w.getURL().slice(-30), w.isDestroyed(), w.getBackgroundThrottling(), w.isLoading(), w.isCrashed()])`)).value));
    console.log('views', JSON.stringify((await S.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).map((w) => [w.getTitle().slice(0, 12), w.getBounds(), w.contentView.children.map((c) => [c.getBounds(), c.getVisible ? c.getVisible() : null])])`)).value));
    console.log('nudge', JSON.stringify((await S.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).map((w) => { const [a, b] = w.getSize(); w.setSize(a, b + 2); w.setSize(a, b); return 1; })`)).value));
    await sleep(3000);
    await round('nudged');
} catch (e) {
    console.log(String(e.stack).slice(0, 800));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
process.exit(0);
