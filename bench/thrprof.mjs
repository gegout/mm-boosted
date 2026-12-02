#!/usr/bin/env node
// Attribution only: thread-reopen latency, per-operation renderer work and a CPU profile of the
// server view for one build.   node bench/thrprof.mjs <variant> [slot]   (fixture exp)
import path from 'node:path';
import {BENCH_HOME, sleep, median, quantile, mean} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir} from './lib/app.mjs';
import {waitReady, quit, serverTarget} from './lib/session.mjs';
import {Ops} from './lib/ops.mjs';
const variant = process.argv[2]; const slot = Number(process.argv[3] || 5);
const server = FIXTURES.exp.servers[0];
const dir = cloneProfile(goldenDir('exp', 'warm', variant), path.join(BENCH_HOME, 'runs', `thrprof-${variant}`));
const app = await launch({variant, runDir: dir, slot});
await waitReady(app, server);
const cdp = app.cdp;
const ops = await new Ops(app, server).init();
const t = (await cdp.targets()).find((x) => serverTarget(server)(x));
const s = await cdp.session(t.targetId);
await cdp.send('Performance.enable', {}, s);
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics', {}, s)).result.metrics.map((m) => [m.name, m.value]));
await ops.quickSwitch({name: 'bc-003'});
await sleep(1000);
for (let i = 0; i < 15; i++) { await ops.openThread(i); await sleep(250); }
const KEYS = ['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration', 'TaskDuration', 'RecalcStyleCount', 'LayoutCount'];
const xs = []; const m0 = await metrics();
for (let i = 0; i < 90; i++) { xs.push((await ops.openThread(i)).ms); await sleep(250); }
const m1 = await metrics();
const q = (p) => Math.round(quantile(xs, p));
console.log(variant, 'n', xs.length, 'p5/25/50/75/90/95', [0.05, 0.25, 0.5, 0.75, 0.9, 0.95].map(q).join(' '), 'mean', Math.round(mean(xs)));
console.log(' per op:', KEYS.map((k) => `${k}=${k.endsWith('Count') ? ((m1[k] - m0[k]) / 90).toFixed(1) : (((m1[k] - m0[k]) / 90) * 1000).toFixed(1) + 'ms'}`).join(' '));
await cdp.send('Profiler.enable', {}, s);
await cdp.send('Profiler.setSamplingInterval', {interval: 200}, s);
await cdp.send('Profiler.start', {}, s);
for (let i = 0; i < 30; i++) { await ops.openThread(i); await sleep(250); }
const prof = (await cdp.send('Profiler.stop', {}, s)).result.profile;
const dt = prof.timeDeltas; const self = new Map(); const byId = new Map(prof.nodes.map((n) => [n.id, n]));
prof.samples.forEach((id, i) => { self.set(id, (self.get(id) || 0) + dt[i]); });
const parent = new Map(); for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
const agg = new Map(); const incl = new Map(); let total = 0;
for (const [id, us] of self) {
    const n = byId.get(id); const f = n.callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-1)[0].slice(0, 40)}:${f.lineNumber}`;
    agg.set(key, (agg.get(key) || 0) + us); if (!['(idle)', '(program)'].includes(f.functionName)) total += us;
    const seen = new Set();
    for (let p = id; p; p = parent.get(p)) { const fn = byId.get(p).callFrame.functionName; if (/onSidebarMutations|markSidebar|onCaretActivity|queueSidebarMark/.test(fn) && !seen.has(fn)) { seen.add(fn); incl.set(fn, (incl.get(fn) || 0) + us); } }
}
console.log(' profiled 30 ops: non-idle', (total / 30000).toFixed(1), 'ms/op');
for (const [k, us] of [...agg].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log('   ', (us / 30000).toFixed(2), 'ms/op', k);
console.log(' fork code inclusive:', [...incl].map(([k, us]) => `${k}=${(us / 30000).toFixed(3)}ms/op`).join(' ') || 'none sampled');
await quit(app);
process.exit(0);
