// Setup check and budget calibration, run before the timed campaign.
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, LIST, sleep, stats} from './lib.mjs';
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-calibrate'});
const out = {};
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    out.first = {open: {dms: await S.openFrom('main', 'dms'), channels: await S.openFrom('main', 'channels')}};
    await sleep(8000);
    out.windows = (await S.windows()).map((w) => [w.kind, w.windowId, w.state, w.visible]);
    const ch = out.windows.find((w) => w[0] === 'channels');
    const min = await S.cdp.send('Browser.setWindowBounds', {windowId: ch[1], bounds: {windowState: 'minimized'}});
    await sleep(1500);
    out.minimize = {error: min.error?.message || null, after: (await S.windows()).map((w) => [w.kind, w.state, w.visible])};
    await S.cdp.send('Browser.setWindowBounds', {windowId: ch[1], bounds: {windowState: 'normal'}});
    await sleep(60000);
    out.idle3 = await S.measure(180);
    await S.closeWindow('dms');
    await S.closeWindow('channels');
    await sleep(20000);
    out.idleMain = await S.measure(120);
    const starts = [];
    for (let i = 0; i < 3; i++) {
        await S.stop();
        await sleep(1500);
        await S.start();
        await S.waitMain(90000);
        const s = await S.waitState((x) => x.me && x.syncedAt, 'sync', 60000);
        starts.push(Date.now() - S.t0);
        void s;
        await sleep(3000);
    }
    out.startMs = starts;
    out.startStats = stats(starts);
} catch (e) {
    out.error = String(e.stack).slice(0, 600);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
}
console.log(JSON.stringify(out, null, 1));
process.exit(0);
