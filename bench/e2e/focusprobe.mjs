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
    const snap = async (tag) => console.log(tag, 'electron focused:', (await S.windows()).filter((w) => w.focused).map((w) => w.kind).join() || '-', '| compositor:', S.toplevels().map((t) => t.slice(0, 14) + ':' + ['active', 'focused', 'minimized'].filter((x) => { try { S.wl('toplevel', 'find', `title:${t}`, `state:${x}`); return true; } catch { return false; } }).join('+')).join(' ; '));
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(3000);
    await snap('three open');
    S.activate('dms');
    await sleep(800);
    console.log(JSON.stringify((await S.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getTitle().startsWith('Direct')).map((w) => [w.getContentBounds(), w.contentView.children.map((c) => [c.getBounds(), c.webContents?.getURL().slice(-40), c.getVisible()])])`)).value));
    await S.cdp.eval('boosted.html?view=dms', `window.__mm = null; addEventListener('mousemove', (e) => { window.__mm = [e.clientX, e.clientY]; }, true)`);
    for (const [x, y] of [[150, 300], [60, 120], [300, 500]]) {
        S.wl('pointer', 'move', '-5000', '-5000');
        S.wl('pointer', 'move', String(x), String(y));
        await sleep(300);
        console.log('pointer', x, y, 'list page sees', await S.cdp.value('boosted.html?view=dms', 'JSON.stringify(window.__mm)'), 'button', await S.cdp.value('boosted.html?view=dms', `JSON.stringify(document.getElementById('boosted-open-channels')?.getBoundingClientRect())`));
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
