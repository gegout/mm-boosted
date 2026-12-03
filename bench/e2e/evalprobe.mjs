// How much memory does the harness's own polling add to the pages it polls?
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
const S = new Session({fx, stub, proxy, name: 'e2e-evalprobe'});
const show = async (label) => {
    const p = await S.pages();
    console.log(label, p.procs.filter((x) => /index.html|^$/.test(x.what) && /renderer|main/.test(x.role)).map((x) => `${x.pssMiB} ${x.what.slice(-12) || x.role}`).join('; '), JSON.stringify(p.heaps['mattermost-desktop://renderer/index.html']), p.mainHeapExternalBuffersMiB);
};
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await sleep(30000);
    await show('start');
    await sleep(120000);
    await show('after 2 min untouched');
    for (let i = 0; i < 1500; i++) {
        await S.state();
    }
    await show('after 3000 state polls');
    for (let i = 0; i < 3000; i++) {
        await S.node.eval('1 + 1', 5000);
    }
    await show('after 3000 main evals');
    console.log('tidy', JSON.stringify(await S.tidy()));
    await sleep(5000);
    await show('after tidy');
} catch (e) {
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
process.exit(0);
