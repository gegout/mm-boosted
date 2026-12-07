// A test instance for trying things by hand on the real desktop: disposable profile, the mock
// server, signed in as tester, the model stub assigned. It runs until its last window is closed
// (or the application is quit); the fixture is removed afterwards.
// The windows appear on the screen of the person at the machine: run it only with their agreement.
//   BENCH_DISPLAY=desktop node bench/e2e/manual.mjs [--variant dev]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

if (process.env.BENCH_DISPLAY !== 'desktop') {
    throw new Error('set BENCH_DISPLAY=desktop');
}
const arg = (n, d) => (process.argv.includes('--' + n) ? process.argv[process.argv.indexOf('--' + n) + 1] : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-manual'});
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'the first sync', 90000);
    await S.saveSettings({endpoints: [{id: 'ep-a', name: 'Model A (test stub)', url: stub.url, model: 'model-a', allowDMs: true, allowChannels: true}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a', requests: 'ep-a'}, analysisEnabled: true});
    console.log('The test instance is running, signed in as tester on the mock server.');
    console.log('A message arrives every 45 s: direct messages from alice and bob, and every third one a mention in the design channel.');
    let n = 0;
    while (S.app.alive()) {
        await sleep(45000);
        if (!S.app.alive()) {
            break;
        }
        n++;
        const who = n % 2 ? 'alice' : 'bob';
        await fx.post(who, n % 3 === 0 ? fx.channels.design.id : fx.dms[who].id, n % 3 === 0 ? `@tester a question in the design channel, number ${n}` : `a direct message from ${who}, number ${n}`).catch(() => {});
    }
} catch (e) {
    console.log(String(e.stack).slice(0, 500));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
process.exit(0);
