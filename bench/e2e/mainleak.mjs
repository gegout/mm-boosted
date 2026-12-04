// Which operation makes the main process grow? Repeats one kind of operation at a time and
// records the main process's memory (PSS, private, JS heap) before and after each block.
//   node bench/e2e/mainleak.mjs [--label mainleak] [--n 60]
import fs from 'node:fs';
import path from 'node:path';
import {FIXTURES} from '../lib/app.mjs';
import {RESULTS} from '../lib/util.mjs';
import {sampleTree} from '../lib/proc.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : args[i + 1];
};
const LABEL = opt('label', 'mainleak');
const N = Number(opt('n', 60));
const ONLY = opt('only', '');
const ROUNDS = Number(opt('rounds', 2));
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-mainleak'});
const out = {label: LABEL, n: N, blocks: []};

async function mem() {
    await S.node.eval(`(() => { if (globalThis.gc) { globalThis.gc(); } return true; })()`, 10000).catch(() => {});
    await sleep(15000);
    const t = sampleTree(S.app.pid, S.app.marker, {memory: true});
    const main = t.procs.find((p) => p.role === 'main');
    const smaps = fs.readFileSync(`/proc/${main.pid}/smaps_rollup`, 'utf8');
    const kb = (k) => Number((smaps.match(new RegExp(k + ':\\s+(\\d+)')) || [])[1] || 0);
    const js = await S.node.eval(`(() => { const m = process.memoryUsage(); const e = require('electron'); return {heap: m.heapUsed, ext: m.external, rss: m.rss, wc: e.webContents.getAllWebContents().length, wins: e.BrowserWindow.getAllWindows().length, handles: process._getActiveHandles().length, appListeners: e.app.eventNames().map((n) => [String(n), e.app.listenerCount(n)]).filter((x) => x[1] > 3)}; })()`, 10000);
    return {pssKB: kb('Pss'), anonKB: kb('Pss_Anon'), fileKB: kb('Pss_File'), shmemKB: kb('Pss_Shmem'), total: Math.round(t.procs.reduce((n, p) => n + p.pss, 0) / 1024), procs: t.procs.length, ...(js.value || {})};
}

async function block(name, count, fn) {
    if (ONLY && !name.includes(ONLY)) {
        return;
    }
    const before = await mem();
    const t0 = Date.now();
    let errors = 0;
    for (let i = 0; i < count; i++) {
        try {
            await fn(i);
        } catch (e) {
            errors++;
        }
    }
    const after = await mem();
    const row = {name, count, errors, seconds: Math.round((Date.now() - t0) / 1000), mainPssKB: [before.pssKB, after.pssKB], perOpKB: Math.round(((after.pssKB - before.pssKB) / Math.max(1, count)) * 10) / 10, anonKB: [before.anonKB, after.anonKB], heapMiB: [before.heap, after.heap].map((x) => Math.round(x / 1048576)), wc: [before.wc, after.wc], wins: [before.wins, after.wins], handles: [before.handles, after.handles], totalMiB: [before.total, after.total], appListeners: after.appListeners};
    out.blocks.push(row);
    console.log(JSON.stringify(row));
    fs.writeFileSync(path.join(RESULTS, `${LABEL}.json`), JSON.stringify(out, null, 1));
}

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    const dms = ['alice', 'bob', 'carol'].map((w) => fx.dms[w].id);
    const chans = Object.values(fx.channels).map((c) => c.id).slice(0, 3);
    for (const d of dms) {
        await S.openEntry('dms', d, null, 20000).catch(() => {});
    }
    for (const c of chans) {
        await S.openEntry('channels', c, null, 20000).catch(() => {});
    }
    await sleep(60000);
    for (let round = 1; round <= ROUNDS; round++) {
        await block(`r${round} idle, no harness calls (${N * 2} s)`, 1, () => sleep(N * 2000));
        await block(`r${round} harness state polls`, N * 10, () => S.state());
        await block(`r${round} close and reopen a list window`, N, async (i) => {
            const k = i % 2 ? 'dms' : 'channels';
            await S.closeWindow(k);
            await S.openFrom('main', k);
        });
        await block(`r${round} switch conversation`, N * 2, async (i) => {
            await S.openEntry(i % 2 ? 'dms' : 'channels', (i % 2 ? dms : chans)[Math.floor(i / 2) % 3], null, 20000);
        });
        await block(`r${round} incoming message`, N * 2, async (i) => {
            await fx.post(['alice', 'bob', 'carol'][i % 3], dms[i % 3], `leakprobe-${fx.runId}-${round}-${i}`);
            await sleep(700);
        });
        await block(`r${round} dashboard link`, N, async () => {
            await S.mainSection('dashboard');
            await S.shell(`(() => { const b = document.querySelector('.boosted-source'); if (b) b.click(); return !!b; })()`);
            await sleep(1500);
        });
    }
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
