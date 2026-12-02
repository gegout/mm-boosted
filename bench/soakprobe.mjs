#!/usr/bin/env node
// Attribution only: runs the soak's interaction cycle on one build and records, every cycle,
// what the largest renderer's memory is made of (smaps by mapping, V8 heap totals), then tries
// a forced collection and a memory-pressure signal at the end to see what is reclaimable.
//
//   node bench/soakprobe.mjs <variant> [--minutes 45] [--fixture exp] [--slot 5] [--limit 15]
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RAW, sleep, now, writeJSON, round} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir} from './lib/app.mjs';
import {waitReady, quit, serverTarget} from './lib/session.mjs';
import {sampleTree} from './lib/proc.mjs';
import {Ops} from './lib/ops.mjs';
import {ensureWarm} from './scenarios.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true);
};
const variant = args[0];
const minutes = Number(opt('minutes', 45));
const fixture = opt('fixture', 'exp');
const slot = Number(opt('slot', 5));
const server = FIXTURES[fixture].servers[0];
const TARGETS = [{name: 'bc-178'}, {dm: 'u016'}, {name: 'bc-016'}, {name: 'bc-167'}, {dm: 'u012'}, {name: 'bc-052'}, {name: 'bc-180'}, {dm: 'u014'}, {name: 'bc-233'}, {name: 'bc-167'}];

function smapsByKind(pid) {
    const out = {};
    let kind = null;
    let text;
    try {
        text = fs.readFileSync(`/proc/${pid}/smaps`, 'utf8');
    } catch {
        return out;
    }
    for (const line of text.split('\n')) {
        const h = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/.exec(line);
        if (h) {
            const n = h[1];
            kind = !n ? 'anon' : n.startsWith('[anon:') ? n.slice(6, -1).replace(/[_:]?[0-9a-f]{6,}.*/, '') : n.startsWith('[') ? n : /memfd|\/dev\/shm|\(deleted\)/.test(n) ? 'shm' : 'file:' + path.basename(n).replace(/\.so.*/, '.so');
            continue;
        }
        const m = /^(Pss|Swap):\s+(\d+) kB/.exec(line);
        if (m && kind) {
            out[kind] = (out[kind] || 0) + Number(m[2]);
        }
    }
    const rows = Object.entries(out).map(([k, v]) => [k, round(v / 1024, 1)]).filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(rows);
}

await ensureWarm(fixture, [variant]);
const dir = cloneProfile(goldenDir(fixture, 'warm', variant), path.join(BENCH_HOME, 'runs', `soakprobe-${variant}`));
const app = await launch({variant, runDir: dir, slot});
const file = path.join(RAW, 'attrib', `soakprobe-${variant}.json`);
const out = {variant, minutes, at: new Date().toISOString(), samples: [], errors: []};
try {
    await waitReady(app, server);
    const ops = await new Ops(app, server).init();
    const sid = await app.cdp.sessionFor(serverTarget(server));
    const snap = async (label) => {
        const s = sampleTree(app.pid, app.marker, {memory: true});
        const rs = s.procs.filter((p) => p.role === 'renderer').sort((a, b) => b.pss - a.pss);
        const big = rs[0];
        const heap = (await app.cdp.send('Runtime.getHeapUsage', {}, sid)).result || {};
        const e = {label, tMin: round((now() - t0) / 60000, 2), totalMiB: round(s.procs.reduce((a, p) => a + p.pss, 0) / 1024, 0), rendererMiB: round(big.pss / 1024, 0), pid: big.pid,
            v8UsedMiB: round(heap.usedSize / 1048576, 0), v8TotalMiB: round(heap.totalSize / 1048576, 0), embedderMiB: round(heap.embedderHeapUsedSize / 1048576, 0), backingMiB: round(heap.backingStorageSize / 1048576, 0), kinds: smapsByKind(big.pid)};
        out.samples.push(e);
        writeJSON(file, out);
        console.log(`${String(e.tMin).padStart(6)} ${label.padEnd(10)} total ${e.totalMiB} renderer ${e.rendererMiB} v8 ${e.v8UsedMiB}/${e.v8TotalMiB} emb ${e.embedderMiB} back ${e.backingMiB} | ${Object.entries(e.kinds).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ')}`);
        return e;
    };
    const t0 = now();
    await snap('start');
    const g = async (c, kind, fn) => {
        try {
            await fn();
        } catch (e) {
            out.errors.push({c, kind, msg: String(e.message).slice(0, 120)});
            console.log(`   error c=${c} ${kind}: ${String(e.message).slice(0, 100)}`);
            try {
                await ops.quickSwitch({name: server.home});
            } catch { /* next cycle */ }
        }
    };
    for (let c = 0; now() - t0 < minutes * 60000; c++) {
        const c0 = now();
        await g(c, 'switch', () => ops.switchSidebar(TARGETS[c % TARGETS.length]));
        await sleep(1500);
        await g(c, 'switch', () => ops.switchSidebar({name: server.home}));
        if (c % 2 === 0) {
            await sleep(500);
            await g(c, 'send', () => ops.send(`probe ${variant} ${c}`));
        }
        if (c % 5 === 0) {
            await g(c, 'quick', () => ops.quickSwitch({name: 'bc-003'}));
            await sleep(700);
            await g(c, 'thread', () => ops.openThread(c));
            await g(c, 'quick', () => ops.quickSwitch({name: server.home}));
        }
        if (c % 10 === 5) {
            await g(c, 'quick', () => ops.quickSwitch({name: c % 20 === 5 ? 'bc-001' : 'bc-002'}));
            await sleep(700);
            await g(c, 'scroll', () => ops.scrollHistory());
            await g(c, 'quick', () => ops.quickSwitch({name: server.home}));
        }
        await sleep(Math.max(1000, 24000 - (now() - c0)));
        await snap(`c${c}`);
        await sleep(5000);
    }
    await sleep(60000);
    await snap('rest60');
    await app.cdp.send('HeapProfiler.collectGarbage', {}, sid);
    await sleep(8000);
    await snap('afterGC');
    await app.cdp.send('Memory.simulatePressureNotification', {level: 'critical'});
    await sleep(10000);
    await snap('pressure');
    await sleep(300000);
    await snap('rest360');
} catch (e) {
    out.error = String(e.stack || e.message).slice(0, 500);
    console.log(out.error);
}
await quit(app);
writeJSON(file, out);
process.exit(0);
