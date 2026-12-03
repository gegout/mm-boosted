// Headline figures on the packaged production build (no main-process inspector there, so no
// minimising): signed-in startup, quiet foreground idle CPU and memory with the three windows.
//   BENCH_COMPOSITOR=labwc node bench/e2e/packaged.mjs [--idle 480] [--starts 5]
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS} from '../lib/util.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep, stats} from './lib.mjs';
import {BUDGETS} from './budgets.mjs';
const arg = (n, d) => (process.argv.includes('--' + n) ? Number(process.argv[process.argv.indexOf('--' + n) + 1]) : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, mode: 'packaged', name: 'e2e-packaged'});
const out = {mode: 'packaged', budgets: BUDGETS};
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    const starts = [];
    for (let i = 0; i < arg('starts', 5); i++) {
        await S.stop();
        await sleep(1500);
        await S.start();
        await S.waitMain(90000);
        await S.waitState((x) => x.me && x.syncedAt, 'sync', 60000);
        starts.push(Date.now() - S.t0);
        await sleep(3000);
    }
    out.startMs = starts;
    out.start = stats(starts);
    out.openMs = {dms: await S.openFrom('main', 'dms'), channels: await S.openFrom('main', 'channels')};
    await sleep(120000);
    out.idle = await S.measure(arg('idle', 480));
    out.pass = out.start.median <= BUDGETS.startMedianMs && out.idle.cpuPct < BUDGETS.idleCpuPct;
} catch (e) {
    out.error = String(e.stack).slice(0, 600);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
fs.writeFileSync(path.join(RESULTS, 'packaged-final.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);
