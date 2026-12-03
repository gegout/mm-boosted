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
const S = new Session({fx, stub, proxy, name: 'e2e-focusprobe'});
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    const all = async (tag) => console.log(tag, JSON.stringify((await S.node.eval(`require('electron').BaseWindow.getAllWindows().map((w) => [w.id, w.getTitle(), w.getBounds().width, w.getBounds().height, w.isVisible(), w.isDestroyed(), w.constructor.name])`)).value), '||', S.wl('toplevel', 'list').trim().replace(/\n/g, ' | '));
    const ghosts = () => S.wl('toplevel', 'list').split('\n').filter((l) => l.trim() === 'electron: Electron').length;
    for (const t of [300, 1000, 2000, 3000, 5000, 1500, 2500]) {
        const kind = t % 2000 === 0 ? 'dms' : 'channels';
        const before = ghosts();
        await S.openFrom('main', kind);
        await sleep(t);
        await S.closeWindow(kind);
        await sleep(3500);
        console.log(`close ${kind} ${t} ms after open: new ghosts ${ghosts() - before}`, JSON.stringify((await S.node.eval(`require('electron').BaseWindow.getAllWindows().length`)).value));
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
