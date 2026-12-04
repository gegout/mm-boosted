// The helper pages (loading screen, link address) exist only while they are needed:
// which pages have a renderer after start, while a link is shown, and a while after.
//   BENCH_COMPOSITOR=labwc node bench/e2e/helperviews.mjs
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
const S = new Session({fx, stub, proxy, name: 'e2e-helperviews'});
const helpers = async () => {
    const r = await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => w.getURL()).filter((x) => /loadingScreen|urlView/.test(x)).map((x) => x.split('/').pop())`, 10000);
    return (r.value || []).sort();
};
let ok = true;
const expect = (name, got, want) => {
    const pass = JSON.stringify(got) === JSON.stringify(want);
    ok &&= pass;
    console.log(pass ? 'ok  ' : 'FAIL', name, JSON.stringify(got), pass ? '' : 'expected ' + JSON.stringify(want));
};
try {
    S.freshProfile();
    await S.start();
    console.log('at start', JSON.stringify(await helpers()));
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    console.log('windows open', JSON.stringify(await helpers()));
    await sleep(45000);
    expect('45 s after the windows opened', await helpers(), []);
    // Rest the pointer on a link: every window shows the address
    await S.node.eval(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((v) => v.webContents && v.webContents.emit('update-target-url', {}, 'https://example.com/a/link')))`, 10000);
    await sleep(3000);
    const shown = await helpers();
    expect('while a link is shown (at least one address view)', shown.length >= 1 && shown.every((x) => x === 'urlView.html'), true);
    const vis = await S.node.eval(`require('electron').BrowserWindow.getAllWindows().flatMap((w) => w.contentView.children.filter((v) => /urlView/.test(v.webContents?.getURL() || '')).map((v) => [v.getVisible(), v.getBounds().width > 0]))`, 10000);
    expect('address views are visible and sized', (vis.value || []).length >= 1 && (vis.value || []).every((x) => x[0] && x[1]), true);
    await S.node.eval(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((v) => v.webContents && v.webContents.emit('update-target-url', {}, '')))`, 10000);
    await sleep(65000);
    expect('65 s after the pointer left', await helpers(), []);
} catch (e) {
    ok = false;
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
