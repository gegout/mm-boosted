// Does a conversation still open with a new message after the views have been frozen for a while?
//   node bench/e2e/soakprobe.mjs [--idle 150] [--cycles 4]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';
import {sampleTree, CLK_TCK} from '../lib/proc.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : args[i + 1];
};
const IDLE = Number(opt('idle', 150));
const CYCLES = Number(opt('cycles', 4));
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-soakprobe'});
const page = (view) => S.cdp.value(view, `JSON.stringify({vis: document.visibilityState, path: location.pathname, composer: !!document.getElementById('post_textbox'), posts: document.querySelectorAll('#postListContent [id^="post_"]').length, last: [...document.querySelectorAll('#postListContent [id^="post_"]')].slice(-1)[0]?.innerText.length ?? null})`).catch((e) => 'eval failed: ' + e.message);
let failed = 0;
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    console.log('idle for', IDLE, 's');
    await sleep(IDLE * 1000);
    for (let n = 1; n <= CYCLES; n++) {
        const who = ['alice', 'bob'][n % 2];
        const text = `probe-${n}-${Date.now()}`;
        const post = await fx.post(who, fx.dms[who].id, text);
        const t0 = Date.now();
        try {
            await S.waitState((x) => x.dms[0]?.channelId === fx.dms[who].id, 'the DM to move up', 20000);
            const r = await S.openEntry('dms', fx.dms[who].id, post.message, 20000);
            console.log('cycle', n, 'ok', r.ms, 'ms');
        } catch (e) {
            failed++;
            const view = await S.webView('dms').catch(() => null);
            console.log('cycle', n, 'FAILED after', Date.now() - t0, 'ms:', String(e.message).slice(0, 160), view ? await page(view) : 'no view');
        }
        await sleep(4000);
    }
    // Idle CPU by process once the activity is over and the views have had time to go to sleep.
    const AFTER = Number(opt('after', 0));
    if (AFTER) {
        await sleep(100000);
        const names = {};
        const r = await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getOSProcessId(), w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').slice(-40)])`, 10000);
        for (const [pid, what] of r.value || []) {
            names[pid] = what;
        }
        const a = sampleTree(S.app.pid, S.app.marker, {memory: false});
        const t0 = Date.now();
        await sleep(AFTER * 1000);
        const b = sampleTree(S.app.pid, S.app.marker, {memory: false});
        const wall = (Date.now() - t0) / 1000;
        const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
        const rows = b.procs.map((p) => [names[p.pid] || p.role, Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100]).sort((x, y) => y[1] - x[1]);
        console.log('idle cpu total', Math.round(rows.reduce((n, x) => n + x[1], 0) * 100) / 100, JSON.stringify(rows.filter((x) => x[1] >= 0.05)));
    }
} catch (e) {
    failed++;
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
console.log(failed ? `FAIL (${failed})` : 'PASS');
process.exit(failed ? 1 : 0);
