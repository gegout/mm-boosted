// Which threads of the view renderers use CPU while the views are idle (and frozen).
import fs from 'node:fs';
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-threadprobe'});
const threads = (pid) => Object.fromEntries(fs.readdirSync(`/proc/${pid}/task`).map((t) => {
    const st = fs.readFileSync(`/proc/${pid}/task/${t}/stat`, 'utf8');
    const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
    return [t + ' ' + st.slice(st.indexOf('(') + 1, st.lastIndexOf(')')), Number(f[11]) + Number(f[12])];
}));
async function sample(tag, seconds) {
    const procs = (await S.node.eval(`require('electron').webContents.getAllWebContents().filter((w) => /^http/.test(w.getURL())).map((w) => [w.getOSProcessId(), w.getURL().split('/').slice(-2).join('/')])`)).value;
    const before = procs.map(([pid]) => threads(pid));
    await sleep(seconds * 1000);
    procs.forEach(([pid, name], i) => {
        const after = threads(pid);
        const rows = Object.entries(after).map(([k, v]) => [k.split(' ').slice(1).join(' '), (v - (before[i][k] ?? v))]).filter((r) => r[1] > 0).sort((a, b) => b[1] - a[1]);
        const by = {}; rows.forEach(([k, v]) => { by[k] = (by[k] || 0) + v; });
        const pss = Math.round(Number(/Pss:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]) / 1024);
        console.log(tag, name, 'PSS', pss, 'MiB total', (rows.reduce((n, r) => n + r[1], 0) / seconds).toFixed(2) + '%', JSON.stringify(by));
    });
}
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    // Some activity first, so that there is something to give back.
    for (let i = 0; i < 12; i++) {
        const who = ['alice', 'bob', 'carol'][i % 3];
        await fx.post(who, fx.dms[who].id, 'burst ' + i + ' ' + 'x'.repeat(200));
        await S.openEntry('dms', fx.dms[who].id, null).catch(() => {});
        await S.openEntry('channels', Object.values(fx.channels)[i % 8].id, null).catch(() => {});
        await sleep(700);
    }
    await sample('awake ', 40);
    await sleep(75000);
    for (let i = 0; i < 4; i++) {
        await sample('frozen+' + (10 + (i * 80)), 80);
    }
} catch (e) {
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
process.exit(0);
