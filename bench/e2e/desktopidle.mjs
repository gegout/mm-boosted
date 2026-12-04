// Idle CPU on the real desktop session, foreground and minimised, by process. The windows appear on
// the screen of the person at the machine, so run it only with their agreement.
//   BENCH_DISPLAY=desktop node bench/e2e/desktopidle.mjs [--settle 600] [--seconds 480]
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS} from '../lib/util.mjs';
import {sampleTree, CLK_TCK} from '../lib/proc.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const arg = (n, d) => (process.argv.includes('--' + n) ? Number(process.argv[process.argv.indexOf('--' + n) + 1]) : d);
if (process.env.BENCH_DISPLAY !== 'desktop') {
    throw new Error('set BENCH_DISPLAY=desktop');
}
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-desktopidle'});
const out = {session: `${process.env.XDG_CURRENT_DESKTOP} ${process.env.XDG_SESSION_TYPE}`};

async function interval(name, seconds) {
    const a = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const t0 = Date.now();
    await sleep(seconds * 1000);
    const b = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const wall = (Date.now() - t0) / 1000;
    const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
    const names = Object.fromEntries(((await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getOSProcessId(), w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').slice(-28)])`, 10000)).value || []));
    const rows = b.procs.map((p) => [names[p.pid] || p.role, Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100]).filter((r) => r[1] >= 0.02).sort((x, y) => y[1] - x[1]);
    const state = await S.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).map((w) => [w.getTitle().slice(0, 20), w.isMinimized(), w.isVisible()])`, 10000);
    out[name] = {seconds: Math.round(wall), totalCpuPct: Math.round(b.procs.reduce((n, p) => n + (p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)), 0) / CLK_TCK / wall * 10000) / 100, rows, windows: state.value};
    console.log(name, JSON.stringify(out[name]));
}

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(arg('settle', 600) * 1000); // past the views going to sleep
    await interval('foreground', arg('foreground', 240));
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'minimized'); // as the title bar button does
    }
    await sleep(100000);
    await interval('minimized', arg('seconds', 480));
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'normal');
    }
    await sleep(3000);
} catch (e) {
    out.error = String(e.stack).slice(0, 800);
    console.log(out.error);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
fs.writeFileSync(path.join(RESULTS, 'desktopidle.json'), JSON.stringify(out, null, 1));
process.exit(0);
