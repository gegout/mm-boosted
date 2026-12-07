// What the GPU process does while a window is minimised by the compositor, and what stops it.
// A signed-out main window on its own compositor slot: no fixture, no relay, nothing shared with
// a campaign in progress.
//   BENCH_COMPOSITOR=labwc node bench/e2e/gputick.mjs [--seconds 40] [--variant dev]
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {BENCH_HOME, sleep} from '../lib/util.mjs';
import {newProfile, launch, labwcEnv} from '../lib/app.mjs';
import {quit} from '../lib/session.mjs';
import {sampleTree, CLK_TCK} from '../lib/proc.mjs';

const arg = (n, d) => (process.argv.includes('--' + n) ? process.argv[process.argv.indexOf('--' + n) + 1] : d);
const SECONDS = Number(arg('seconds', 40));
const SLOT = 7;
const runDir = path.join(BENCH_HOME, 'runs', 'side-gputick');
newProfile(runDir, 'light');
const app = await launch({variant: String(arg('variant', 'dev')), runDir, slot: SLOT, mode: 'unpackaged-inspect'});
const node = await app.inspector();
const wl = (...a) => execFileSync(path.join(BENCH_HOME, 'labwc/root/usr/bin/wlrctl'), a, {env: {...process.env, ...labwcEnv(app.slot)}, encoding: 'utf8', timeout: 10000});
const ev = async (expr) => (await node.eval(expr, 10000)).value;
const out = {};
async function interval(name) {
    const a = sampleTree(app.pid, app.marker, {memory: false});
    const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const b = sampleTree(app.pid, app.marker, {memory: false});
    const wall = (Date.now() - t0) / 1000;
    const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
    const rows = Object.fromEntries(b.procs.map((p) => [p.role + ':' + p.pid, Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100]).filter((r) => r[1] > 0));
    const known = await ev(`require('electron').BrowserWindow.getAllWindows().map((w) => ({min: w.isMinimized(), vis: w.isVisible(), focus: w.isFocused(), children: w.contentView.children.map((c) => c.getVisible())}))`);
    out[name] = {total: Math.round(Object.values(rows).reduce((x, y) => x + y, 0) * 100) / 100, gpu: Object.entries(rows).find(([k]) => k.startsWith('gpu'))?.[1] ?? 0, rows, known};
    console.log(name, JSON.stringify(out[name]));
}
try {
    await sleep(15000);
    const title = () => wl('toplevel', 'list').split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(': ') + 2))[0];
    console.log('window:', title());
    await interval('shown');
    wl('toplevel', 'minimize', `title:${title()}`);
    await sleep(3000);
    await interval('minimised by the compositor');
    // The same, with nothing left to draw: every view of the window hidden.
    await ev(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((c) => c.setVisible(false)))`);
    await sleep(3000);
    await interval('minimised, views hidden');
    await ev(`require('electron').BrowserWindow.getAllWindows().forEach((w) => w.contentView.children.forEach((c) => c.setVisible(true)))`);
} catch (e) {
    console.log(String(e.stack).slice(0, 500));
} finally {
    await quit(app).catch(() => null);
}
process.exit(0);
