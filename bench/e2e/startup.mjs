// Startup time alone: sign in once, then restart N times and time launch -> first sync.
//   BENCH_COMPOSITOR=labwc node bench/e2e/startup.mjs [n]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const n = Number(process.argv[2] || 8);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-startup'});
const ms = [];
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    for (let i = 0; i < n; i++) {
        await S.stop();
        await sleep(1500);
        await S.start();
        await S.waitMain(120000);
        await S.waitState((x) => x.me && x.syncedAt, 'sync', 90000);
        ms.push(Date.now() - S.t0);
        await sleep(3000);
    }
} finally {
    const sorted = [...ms].sort((a, b) => a - b);
    console.log(JSON.stringify({n: ms.length, median: sorted[Math.floor(sorted.length / 2)], ms}));
    await S.stop().catch(() => null);
    await stub.close();
    await proxy.close?.();
    try { cleanup(server.container); } catch { /* best effort */ }
    process.exit(0);
}
