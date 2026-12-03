// Experiment: idle CPU with the Mattermost views frozen through the page lifecycle API.
import {FIXTURES} from '../lib/app.mjs';
import {sampleTree, CLK_TCK} from '../lib/proc.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-freezeprobe'});
async function cpu(name, seconds) {
    const a = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const t0 = Date.now();
    await sleep(seconds * 1000);
    const b = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const wall = (Date.now() - t0) / 1000;
    const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
    const rows = b.procs.map((p) => [p.role, Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100]).sort((x, y) => y[1] - x[1]);
    console.log(name, 'total', Math.round(rows.reduce((n, r) => n + r[1], 0) * 100) / 100, JSON.stringify(rows.filter((r) => r[1] >= 0.03)));
}
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(60000);
    await cpu('active', 150);
    const targets = (await S.cdp.targets()).filter((t) => t.type === 'page' && S.isServer(t));
    for (const t of targets) {
        const s = await S.cdp.session(t.targetId);
        console.log('freeze', new URL(t.url).pathname, JSON.stringify((await S.cdp.send('Page.setWebLifecycleState', {state: 'frozen'}, s)).error || 'ok'));
    }
    await sleep(10000);
    await cpu('frozen', 150);
    const post = await fx.post('alice', fx.dms.alice.id, 'while-frozen-' + Date.now());
    await sleep(3000);
    for (const t of targets) {
        const s = await S.cdp.session(t.targetId);
        await S.cdp.send('Page.setWebLifecycleState', {state: 'active'}, s);
    }
    await sleep(3000);
    const view = await S.webView('dms');
    console.log('after resume', await S.cdp.value(view, `JSON.stringify({path: location.pathname, has: document.body.innerText.includes(${JSON.stringify(post.message)})})`));
    console.log('notifications', S.app.notifyLog ? 'log ' + S.app.notifyLog : 'n/a');
} catch (e) {
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
process.exit(0);
