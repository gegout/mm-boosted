#!/usr/bin/env node
// Attribution only: records a Chromium trace of an idle app and reports where task time goes,
// by process, thread and the code location that posted each task.
//
//   node bench/trace.mjs <variant> [--seconds 120] [--settle 90] [--fixture exp] [--slot 5]
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RAW, sleep, writeJSON, round} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir} from './lib/app.mjs';
import {waitReady, quit} from './lib/session.mjs';
import {ensureWarm} from './scenarios.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true);
};
const variant = args[0];
const seconds = Number(opt('seconds', 120));
const fixture = opt('fixture', 'exp');
const slot = Number(opt('slot', 5));
const server = FIXTURES[fixture].servers[0];

await ensureWarm(fixture, [variant]);
const dir = cloneProfile(goldenDir(fixture, 'warm', variant), path.join(BENCH_HOME, 'runs', `trace-${variant}`));
const app = await launch({variant, runDir: dir, slot});
const out = {variant, seconds, at: new Date().toISOString()};
try {
    await waitReady(app, server);
    const cdp = app.cdp;
    await sleep(Number(opt('settle', 90)) * 1000);
    const chunks = [];
    let complete;
    const done = new Promise((r) => {
        complete = r;
    });
    cdp.on((ev) => {
        if (ev.method === 'Tracing.dataCollected') {
            chunks.push(...ev.params.value);
        } else if (ev.method === 'Tracing.tracingComplete') {
            complete();
        }
    });
    await cdp.send('Tracing.start', {traceConfig: {recordMode: 'recordUntilFull', includedCategories: ['toplevel', 'base', 'v8', 'disabled-by-default-v8.gc', 'cc', 'gpu', 'viz', 'blink', 'loading', 'netlog', 'ipc'], excludedCategories: ['*']}, transferMode: 'ReportEvents'});
    await sleep(seconds * 1000);
    await cdp.send('Tracing.end');
    await Promise.race([done, sleep(60000)]);
    // Names
    const procName = new Map();
    const threadName = new Map();
    for (const e of chunks) {
        if (e.ph === 'M' && e.name === 'process_name') {
            procName.set(e.pid, e.args.name);
        } else if (e.ph === 'M' && e.name === 'thread_name') {
            threadName.set(`${e.pid}:${e.tid}`, e.args.name.replace(/\d+$/, '').replace(/\/$/, ''));
        }
    }
    // Top-level task time: complete events that are not nested inside another on the same thread.
    const byThread = new Map();
    for (const e of chunks) {
        if (e.ph !== 'X' || !e.dur) {
            continue;
        }
        const k = `${e.pid}:${e.tid}`;
        if (!byThread.has(k)) {
            byThread.set(k, []);
        }
        byThread.get(k).push(e);
    }
    const rows = new Map();
    const names = new Map();
    for (const [k, evs] of byThread) {
        evs.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
        let end = -1;
        for (const e of evs) {
            const top = e.ts >= end;
            if (top) {
                end = e.ts + e.dur;
                const pid = Number(k.split(':')[0]);
                const where = e.args?.src_func ? `${e.args.src_func} (${(e.args.src_file || '').split('/').slice(-2).join('/')})` : e.name;
                const key = `${procName.get(pid) || pid}|${threadName.get(k) || k}|${where}`;
                const cpu = e.tdur ?? e.dur;
                rows.set(key, (rows.get(key) || 0) + cpu);
            } else {
                // Named work inside tasks, to see what the task actually did.
                const pid = Number(k.split(':')[0]);
                const key = `${procName.get(pid) || pid}|${threadName.get(k) || k}|${e.name}`;
                names.set(key, (names.get(key) || 0) + (e.tdur ?? e.dur));
            }
        }
    }
    const table = (m) => [...m.entries()].map(([k, us]) => {
        const [proc, thread, where] = k.split('|');
        return {proc, thread, where, cpuPct: round((us / 1e6 / seconds) * 100, 3), ms: round(us / 1000, 0)};
    }).sort((a, b) => b.cpuPct - a.cpuPct);
    out.events = chunks.length;
    out.tasks = table(rows).slice(0, 60);
    out.nested = table(names).slice(0, 60);
    const perThread = new Map();
    for (const r of table(rows)) {
        const k = `${r.proc}|${r.thread}`;
        perThread.set(k, (perThread.get(k) || 0) + r.cpuPct);
    }
    out.perThread = [...perThread.entries()].map(([k, v]) => ({thread: k, cpuPct: round(v, 3)})).sort((a, b) => b.cpuPct - a.cpuPct).slice(0, 20);
} catch (e) {
    out.error = String(e.stack || e.message).slice(0, 500);
}
await quit(app);
writeJSON(path.join(RAW, 'attrib', `trace-${variant}.json`), out);
console.log(`== trace ${variant}: ${out.events} events over ${seconds}s`, out.error || '');
for (const t of (out.perThread || []).slice(0, 12)) {
    console.log(`  ${String(t.cpuPct).padStart(7)}%  ${t.thread}`);
}
console.log('  -- tasks by posting location');
for (const t of (out.tasks || []).slice(0, 22)) {
    console.log(`  ${String(t.cpuPct).padStart(7)}%  ${t.proc} / ${t.thread} / ${t.where}`);
}
console.log('  -- work inside tasks');
for (const t of (out.nested || []).slice(0, 14)) {
    console.log(`  ${String(t.cpuPct).padStart(7)}%  ${t.proc} / ${t.thread} / ${t.where}`);
}
process.exit(0);
