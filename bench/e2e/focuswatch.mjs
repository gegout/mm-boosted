// Manual focus check on the real desktop: opens the three windows of a test instance (mock server,
// disposable profile), then reports which window has focus whenever that changes.
//   BENCH_DISPLAY=desktop node bench/e2e/focuswatch.mjs [seconds]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const seconds = Number(process.argv[2] || 240);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-focuswatch'});
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    console.log('READY');
    let last = '';
    const end = Date.now() + (seconds * 1000);
    while (Date.now() < end) {
        const w = await S.windows().catch(() => null);
        if (!w || !w.length) {
            console.log('windows closed');
            break;
        }
        const now = w.map((x) => `${x.kind}${x.focused ? '*' : ''}`).join(' ');
        if (now !== last) {
            console.log(new Date().toISOString().slice(11, 19), now);
            last = now;
        }
        await sleep(200);
    }
} finally {
    await S.stop().catch(() => null);
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
    process.exit(0);
}
