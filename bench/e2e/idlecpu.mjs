// Where idle CPU goes: per-process CPU (percent of one logical core) with the three windows in
// the foreground, minimised, and restored, plus a CPU profile of the main process.
//   node bench/e2e/idlecpu.mjs [--seconds 150] [--label x]
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS} from '../lib/util.mjs';
import {sampleTree, CLK_TCK} from '../lib/proc.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : args[i + 1];
};
const SECONDS = Number(opt('seconds', 150));
const LABEL = opt('label', 'idlecpu');
const PROFILE = !args.includes('--no-profile');
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-idlecpu'});
const out = {label: LABEL, seconds: SECONDS};

async function labels() {
    const r = await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getOSProcessId(), w.getType(), w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').slice(0, 70)])`, 10000);
    const byPid = {};
    for (const [pid, type, url] of r.value || []) {
        (byPid[pid] ||= []).push(`${type} ${url}`);
    }
    return byPid;
}

async function interval(name, {profile = PROFILE} = {}) {
    const names = await labels();
    if (profile) {
        await S.node.eval(`(() => { const i = require('node:inspector'); const s = new i.Session(); s.connect(); globalThis.__prof = s; return new Promise((res) => s.post('Profiler.enable', () => s.post('Profiler.setSamplingInterval', {interval: 500}, () => s.post('Profiler.start', () => res(true))))); })()`, 10000);
    }
    const a = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const b = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const wall = (Date.now() - t0) / 1000;
    const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
    const rows = b.procs.map((p) => ({pid: p.pid, role: p.role, what: (names[p.pid] || []).join(' | '), cpuPct: Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 10000) / 100})).
        sort((x, y) => y.cpuPct - x.cpuPct);
    const total = Math.round(rows.reduce((n, r) => n + r.cpuPct, 0) * 100) / 100;
    let top = null;
    if (profile) {
        const r = await S.node.eval(`new Promise((res) => globalThis.__prof.post('Profiler.stop', (e, d) => { const self = {}; const dt = d.profile.timeDeltas; const idx = new Map(d.profile.nodes.map((n) => [n.id, n])); d.profile.samples.forEach((id, i) => { const n = idx.get(id); const k = n.callFrame.functionName + ' ' + n.callFrame.url.split('/').slice(-2).join('/') + ':' + n.callFrame.lineNumber; self[k] = (self[k] || 0) + (dt[i] || 0); }); globalThis.__prof.disconnect(); res(Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, Math.round(v / 1000)])); }))`, 30000);
        top = r.value || r.error;
    }
    out[name] = {wall: Math.round(wall), totalCpuPct: total, rows: rows.filter((r) => r.cpuPct >= 0.02), mainProfileTopSelfMs: top, windows: (await S.windows()).map((w) => `${w.kind}:${w.state}`)};
    console.log(name, total, JSON.stringify(rows.slice(0, 8)));
}

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(120000);
    await interval('foreground');
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'minimized');
    }
    await sleep(100000);
    await interval('minimized');
    for (const k of ['main', 'dms', 'channels']) {
        await S.setWindowState(k, 'normal');
    }
    await sleep(3000);

    // After restoring: does a conversation still open, and what do the pages report?
    const s = await S.state();
    const probe = {};
    for (const kind of ['dms', 'channels']) {
        const entry = s[kind][1] ?? s[kind][0];
        try {
            const r = await S.openEntry(kind, entry.channelId, null, 15000);
            probe[kind] = {ms: r.ms};
        } catch (e) {
            probe[kind] = {error: String(e.message)};
        }
        const view = await S.webView(kind);
        probe[kind].page = await S.cdp.value(view, `JSON.stringify({vis: document.visibilityState, focus: document.hasFocus(), path: location.pathname, composer: !!document.getElementById('post_textbox'), inner: [innerWidth, innerHeight], posts: document.querySelectorAll('#postListContent [id^="post_"]').length, list: (() => { const r = document.getElementById('post-list')?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; })()})`).catch((e) => String(e.message));
        probe[kind].list = await S.list(kind, `JSON.stringify({vis: document.visibilityState, entries: document.querySelectorAll('.boosted-entry').length})`).catch((e) => String(e.message));
    }
    out.afterRestore = probe;
    console.log('afterRestore', JSON.stringify(probe));
    await sleep(100000);
    await interval('restored', {profile: false});
} catch (e) {
    out.error = String(e.stack).slice(0, 800);
    console.log(out.error);
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
fs.writeFileSync(path.join(RESULTS, `${LABEL}.json`), JSON.stringify(out, null, 1));
process.exit(0);
