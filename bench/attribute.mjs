#!/usr/bin/env node
// Instrumented replica for attribution. Never used for headline numbers: it attaches the
// profiler, the network domain and the main-process inspector.
//
//   node bench/attribute.mjs idle <variant> [--seconds 120] [--minimized] [--slot 5] [--label x]
//   node bench/attribute.mjs startup <variant>
//
// Output: $BENCH_HOME/raw/attrib/<label>.json plus a short summary on stdout.
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RAW, sleep, now, writeJSON, round} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir} from './lib/app.mjs';
import {waitReady, quit, serverTarget, SHELL, kindFor} from './lib/session.mjs';
import {sampleTree, CLK_TCK} from './lib/proc.mjs';
import {ensureWarm} from './scenarios.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true);
};
const [mode, variant] = args;
const seconds = Number(opt('seconds', 120));
const slot = Number(opt('slot', 5));
const fixture = opt('fixture', 'busy');
const label = opt('label', `${mode}-${variant}-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`);
const server = FIXTURES[fixture].servers[0];

// Self time per function from a V8 CPU profile.
function topSelf(profile, n = 25) {
    const byId = new Map(profile.nodes.map((x) => [x.id, x]));
    const self = new Map();
    const dt = profile.timeDeltas;
    for (let i = 0; i < profile.samples.length; i++) {
        const node = byId.get(profile.samples[i]);
        const f = node.callFrame;
        const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber}`;
        self.set(key, (self.get(key) || 0) + (dt[i] || 0));
    }
    const total = (profile.endTime - profile.startTime) / 1000;
    const rows = [...self.entries()].sort((a, b) => b[1] - a[1]).map(([k, us]) => ({fn: k, ms: round(us / 1000, 1), pct: round((us / 1000 / total) * 100, 2)}));
    const idle = rows.filter((r) => /^\(idle\)|^\(program\)|^\(garbage collector\)/.test(r.fn));
    const busy = rows.filter((r) => !/^\(idle\)/.test(r.fn));
    return {totalMs: round(total, 0), idlePct: round(rows.filter((r) => /^\(idle\)/.test(r.fn)).reduce((a, r) => a + r.pct, 0), 2), special: idle, top: busy.slice(0, n)};
}

// Which OS process hosts which page: burn CPU in one page at a time and see which pid moves.
async function mapRenderers(app) {
    const cdp = app.cdp;
    const out = [];
    const pages = (await cdp.targets()).filter((t) => t.type === 'page');
    for (const t of pages) {
        const before = new Map(sampleTree(app.pid, app.marker, {memory: false}).procs.map((p) => [p.pid, p.cpuTicks]));
        await cdp.eval(t, `(() => { const e = performance.now() + 400; let x = 0; while (performance.now() < e) { x += Math.sqrt(x + 1); } return x; })()`, {timeoutMs: 5000});
        const after = sampleTree(app.pid, app.marker, {memory: true}).procs;
        let best = null;
        for (const p of after) {
            const d = p.cpuTicks - (before.get(p.pid) || 0);
            if (p.role === 'renderer' && (!best || d > best.d)) {
                best = {d, pid: p.pid, pssMiB: round(p.pss / 1024, 1), ussMiB: round(p.uss / 1024, 1)};
            }
        }
        out.push({url: t.url.replace('mattermost-desktop://renderer/', '').replace(/^http.*/, 'server'), pid: best?.d >= 20 ? best.pid : null, pssMiB: best?.pssMiB, ussMiB: best?.ussMiB, burnTicks: best?.d});
    }
    return out;
}

async function idle() {
    const useInspector = true;
    const launchMode = 'unpackaged-inspect';
    await ensureWarm(fixture, [variant], launchMode);
    const dir = cloneProfile(goldenDir(fixture, kindFor(launchMode, 'warm'), variant), path.join(BENCH_HOME, 'runs', `attrib-${variant}`));
    const app = await launch({variant, runDir: dir, slot, mode: launchMode});
    const out = {label, variant, mode, seconds, minimized: !!opt('minimized', false), at: new Date().toISOString()};
    try {
        await waitReady(app, server);
        const cdp = app.cdp;
        await sleep(Number(opt('settle', 90)) * 1000);
        if (out.minimized) {
            const n = await app.inspector();
            await n.eval(`require('electron').BrowserWindow.getAllWindows()[0].minimize()`);
            await sleep(20000);
        }
        const pages = (await cdp.targets()).filter((t) => t.type === 'page');
        // What is animating or scheduled in every page.
        out.pages = [];
        for (const t of pages) {
            const info = await cdp.value(t, `({vis: document.visibilityState, focus: document.hasFocus(), size: [innerWidth, innerHeight], animations: document.getAnimations().map((a) => ({state: a.playState, name: a.animationName || a.constructor.name, target: (a.effect?.target?.className || a.effect?.target?.tagName || '').toString().slice(0, 60), iter: a.effect?.getComputedTiming().iterations})).slice(0, 12), nodes: document.getElementsByTagName('*').length, active: document.activeElement?.id || document.activeElement?.tagName})`);
            out.pages.push({url: t.url.replace('mattermost-desktop://renderer/', '').replace(/^http.*/, 'server'), ...info});
        }
        // Start measurement: profiler + metrics + network on every page, profiler on main.
        const sess = [];
        for (const t of pages) {
            const s = await cdp.session(t.targetId);
            await cdp.send('Profiler.enable', {}, s);
            await cdp.send('Profiler.setSamplingInterval', {interval: 500}, s);
            await cdp.send('Performance.enable', {}, s);
            const m0 = (await cdp.send('Performance.getMetrics', {}, s)).result.metrics;
            await cdp.send('Profiler.start', {}, s);
            sess.push({t, s, m0, net: {requests: 0, wsRecv: 0, wsSent: 0, bytes: 0, urls: {}}});
        }
        const srv = sess.find((x) => serverTarget(server)(x.t));
        await cdp.send('Network.enable', {}, srv.s);
        const off = cdp.on((ev) => {
            if (ev.sessionId !== srv.s) {
                return;
            }
            if (ev.method === 'Network.requestWillBeSent') {
                srv.net.requests++;
                const u = new URL(ev.params.request.url).pathname.replace(/[a-z0-9]{26}/g, ':id');
                srv.net.urls[u] = (srv.net.urls[u] || 0) + 1;
            } else if (ev.method === 'Network.webSocketFrameReceived') {
                srv.net.wsRecv++;
            } else if (ev.method === 'Network.webSocketFrameSent') {
                srv.net.wsSent++;
            } else if (ev.method === 'Network.loadingFinished') {
                srv.net.bytes += ev.params.encodedDataLength || 0;
            }
        });
        const node = await app.inspector();
        const nsend = (method, params = {}) => new Promise((resolve) => {
            const id = ++node.id;
            node.pending.set(id, resolve);
            node.ws.send(JSON.stringify({id, method, params}));
        });
        await nsend('Profiler.enable');
        await nsend('Profiler.setSamplingInterval', {interval: 500});
        await nsend('Profiler.start');
        const p0 = sampleTree(app.pid, app.marker, {memory: false});
        const t0 = now();
        await sleep(seconds * 1000);
        const wall = (now() - t0) / 1000;
        const p1 = sampleTree(app.pid, app.marker, {memory: true});
        const mainProfile = (await nsend('Profiler.stop')).result.profile;
        out.wallS = round(wall, 1);
        // Per-process CPU over the window.
        const before = new Map(p0.procs.map((p) => [p.pid, p.cpuTicks]));
        out.processes = p1.procs.map((p) => ({pid: p.pid, role: p.role, cpuPct: round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 100, 2), pssMiB: round((p.pss || 0) / 1024, 1), ussMiB: round((p.uss || 0) / 1024, 1)})).sort((a, b) => b.cpuPct - a.cpuPct);
        out.totalCpuPct = round(out.processes.reduce((a, p) => a + p.cpuPct, 0), 2);
        out.main = topSelf(mainProfile, 20);
        out.renderers = [];
        for (const x of sess) {
            const prof = (await cdp.send('Profiler.stop', {}, x.s)).result?.profile;
            const m1 = (await cdp.send('Performance.getMetrics', {}, x.s)).result.metrics;
            const d = {};
            for (const m of m1) {
                const b = x.m0.find((y) => y.name === m.name);
                if (b && ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration', 'V8CompileDuration'].includes(m.name)) {
                    d[m.name] = round(m.value - b.value, 3);
                }
            }
            d.JSHeapUsedMiB = round(m1.find((m) => m.name === 'JSHeapUsedSize').value / 1048576, 1);
            d.Nodes = m1.find((m) => m.name === 'Nodes').value;
            d.JSEventListeners = m1.find((m) => m.name === 'JSEventListeners').value;
            out.renderers.push({url: x.t.url.replace('mattermost-desktop://renderer/', '').replace(/^http.*/, 'server'), metrics: d, taskPct: round((d.TaskDuration / wall) * 100, 2), scriptPct: round((d.ScriptDuration / wall) * 100, 2), profile: prof ? topSelf(prof, 18) : null, net: x === srv ? {...x.net, urls: Object.fromEntries(Object.entries(x.net.urls).sort((a, b) => b[1] - a[1]).slice(0, 15))} : undefined});
        }
        off();
        out.rendererMap = await mapRenderers(app);
    } catch (e) {
        out.error = String(e.stack || e.message).slice(0, 600);
    }
    await quit(app);
    writeJSON(path.join(RAW, 'attrib', label + '.json'), out);
    // Summary
    console.log(`\n== ${label}: total CPU ${out.totalCpuPct}% of one core over ${out.wallS}s${out.minimized ? ' (minimized)' : ''}`);
    if (out.error) {
        console.log('ERROR', out.error);
        return;
    }
    for (const p of out.processes.filter((x) => x.cpuPct >= 0.05)) {
        const page = out.rendererMap.find((r) => r.pid === p.pid);
        console.log(`  ${String(p.cpuPct).padStart(6)}%  ${p.role}${page ? ' [' + page.url + ']' : ''}  pss=${p.pssMiB}`);
    }
    for (const r of out.renderers) {
        console.log(`\n  -- ${r.url}: task ${r.taskPct}% script ${r.scriptPct}% layouts ${r.metrics.LayoutCount} styleRecalcs ${r.metrics.RecalcStyleCount} heap ${r.metrics.JSHeapUsedMiB}MiB nodes ${r.metrics.Nodes}`);
        const page = out.pages.find((p) => p.url === r.url);
        if (page?.animations?.length) {
            console.log('     animations:', JSON.stringify(page.animations.slice(0, 4)));
        }
        for (const t of (r.profile?.top || []).filter((x) => x.pct >= 0.03).slice(0, 8)) {
            console.log(`     ${String(t.pct).padStart(5)}%  ${t.fn}`);
        }
        if (r.net) {
            console.log(`     network: ${r.net.requests} requests, ws recv ${r.net.wsRecv} sent ${r.net.wsSent}, ${r.net.bytes} bytes`, JSON.stringify(r.net.urls));
        }
    }
    console.log('\n  -- main process (idle ' + out.main.idlePct + '%)');
    for (const t of out.main.top.filter((x) => x.pct >= 0.02).slice(0, 12)) {
        console.log(`     ${String(t.pct).padStart(5)}%  ${t.fn}`);
    }
}

async function startup() {
    // Main-process startup profile: unpackaged build, inspector waits at the first line.
    const launchMode = 'unpackaged-inspect';
    await ensureWarm(fixture, [variant], launchMode);
    const dir = cloneProfile(goldenDir(fixture, kindFor(launchMode, 'warm'), variant), path.join(BENCH_HOME, 'runs', `attrib-${variant}`));
    const app = await launch({variant, runDir: dir, slot, mode: launchMode, extraArgs: []});
    const out = {label, variant, mode, at: new Date().toISOString()};
    try {
        const m = await waitReady(app, server);
        out.ms = m;
        const cdp = app.cdp;
        out.pages = [];
        for (const t of (await cdp.targets()).filter((x) => x.type === 'page')) {
            const nav = await cdp.value(t, `(() => { const n = performance.getEntriesByType('navigation')[0]; const res = performance.getEntriesByType('resource'); const fcp = performance.getEntriesByName('first-contentful-paint')[0]; return {origin: performance.timeOrigin, domInteractive: n?.domInteractive, domContentLoaded: n?.domContentLoadedEventEnd, load: n?.loadEventEnd, fcp: fcp?.startTime, responseEnd: n?.responseEnd, resources: res.length, transfer: res.reduce((a, r) => a + (r.transferSize || 0), 0), slowest: res.sort((a, b) => b.duration - a.duration).slice(0, 8).map((r) => ({u: r.name.split('/').slice(-1)[0].slice(0, 50), d: Math.round(r.duration), s: Math.round(r.startTime), kb: Math.round((r.transferSize || 0) / 1000)})), longTasks: 0}; })()`);
            out.pages.push({url: t.url.replace('mattermost-desktop://renderer/', '').replace(/^http.*/, 'server'), startedAtMs: nav ? round(nav.origin - app.wall0, 0) : null, ...nav});
        }
        out.rendererMap = await mapRenderers(app);
        out.log = fs.readFileSync(app.logFile, 'utf8').split('\n').filter((l) => /^\d\d:\d\d:\d\d/.test(l)).slice(0, 40).map((l) => l.slice(0, 110));
    } catch (e) {
        out.error = String(e.stack || e.message).slice(0, 600);
    }
    await quit(app);
    writeJSON(path.join(RAW, 'attrib', label + '.json'), out);
    console.log(JSON.stringify(out, null, 1).slice(0, 6000));
}

// Per-thread CPU over an idle window with nothing attached: no profiler, no CDP session, packaged
// build. Thread names come from /proc/<pid>/task/<tid>/stat. Pages are mapped to pids afterwards.
function threadTicks(app) {
    const out = new Map();
    for (const p of sampleTree(app.pid, app.marker, {memory: false}).procs) {
        let tids = [];
        try {
            tids = fs.readdirSync(`/proc/${p.pid}/task`);
        } catch { /* gone */ }
        for (const tid of tids) {
            try {
                const st = fs.readFileSync(`/proc/${p.pid}/task/${tid}/stat`, 'utf8');
                const rp = st.lastIndexOf(')');
                const name = st.slice(st.indexOf('(') + 1, rp).replace(/\d+$/, '').replace(/[-_/#]+$/, '');
                const f = st.slice(rp + 2).split(' ');
                const key = `${p.pid}|${p.role}|${name}`;
                out.set(key, (out.get(key) || 0) + Number(f[11]) + Number(f[12]));
            } catch { /* thread exited */ }
        }
    }
    return out;
}

async function threads() {
    // --minimized needs the main-process inspector, which only the unpackaged build allows.
    const launchMode = opt('minimized', false) ? 'unpackaged-inspect' : 'packaged';
    await ensureWarm(fixture, [variant], launchMode);
    const dir = cloneProfile(goldenDir(fixture, kindFor(launchMode, 'warm'), variant), path.join(BENCH_HOME, 'runs', `attrib-${variant}`));
    const app = await launch({variant, runDir: dir, slot, mode: launchMode});
    const out = {label, variant, mode, seconds, at: new Date().toISOString()};
    try {
        await waitReady(app, server);
        await sleep(Number(opt('settle', 120)) * 1000);
        if (opt('minimized', false)) {
            const n = await app.inspector();
            await n.eval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.isVisible()).minimize()`);
            out.minimized = true;
            await sleep(30000);
        }
        if (opt('blur', false)) {
            // Hypothesis test: no focused text field, so no blinking caret.
            out.blurred = await app.cdp.value(serverTarget(server), `(document.activeElement && document.activeElement.blur(), document.activeElement.tagName)`);
        }
        if (opt('js', false)) {
            // Hypothesis test: run a snippet in the server view before measuring.
            out.js = String(opt('js'));
            out.jsResult = await app.cdp.value(serverTarget(server), out.js);
            await sleep(1000);
        }
        if (opt('css', false)) {
            // Hypothesis test: inject a stylesheet into the server view before measuring.
            const s2 = await app.cdp.sessionFor(serverTarget(server));
            const frame = (await app.cdp.send('Page.getFrameTree', {}, s2)).result.frameTree.frame.id;
            await app.cdp.send('Page.enable', {}, s2);
            out.css = String(opt('css'));
            await app.cdp.eval(serverTarget(server), `(() => { const st = document.createElement('style'); st.textContent = ${JSON.stringify(String(opt('css')))}; document.head.appendChild(st); return true; })()`);
            await sleep(3000);
        }
        app.cdp.close();
        app.cdp = null;
        const a = threadTicks(app);
        const m0 = sampleTree(app.pid, app.marker);
        const t0 = now();
        await sleep(seconds * 1000);
        const wall = (now() - t0) / 1000;
        const b = threadTicks(app);
        const m1 = sampleTree(app.pid, app.marker);
        await app.connect();
        const map = await mapRenderers(app);
        const rows = [];
        for (const [key, ticks] of b) {
            const [pid, role, name] = key.split('|');
            const d = ticks - (a.get(key) || 0);
            if (d > 0) {
                const page = map.find((r) => r.pid === Number(pid));
                rows.push({proc: role + (page ? `[${page.url}]` : ''), thread: name, cpuPct: round(((d / CLK_TCK) / wall) * 100, 3)});
            }
        }
        rows.sort((x, y) => y.cpuPct - x.cpuPct);
        out.wallS = round(wall, 1);
        out.threads = rows;
        out.totalCpuPct = round(rows.reduce((s2, r) => s2 + r.cpuPct, 0), 2);
        const byProc = {};
        for (const r of rows) {
            byProc[r.proc] = round((byProc[r.proc] || 0) + r.cpuPct, 3);
        }
        out.byProc = byProc;
        const mem = (smp) => Object.fromEntries(smp.procs.map((p) => [p.pid, round((p.pss || 0) / 1024, 1)]));
        const mm0 = mem(m0);
        const mm1 = mem(m1);
        out.memory = m1.procs.map((p) => ({proc: p.role + (map.find((r) => r.pid === p.pid) ? `[${map.find((r) => r.pid === p.pid).url}]` : ''), pssMiB: mm1[p.pid], deltaMiB: round(mm1[p.pid] - (mm0[p.pid] ?? mm1[p.pid]), 1)})).sort((x, y) => y.pssMiB - x.pssMiB);
        const drm = (smp) => round(smp.procs.reduce((s2, p) => s2 + (p.drmKiB || 0), 0) / 1024, 1);
        out.graphicsMiB = {start: drm(m0), end: drm(m1)};
        out.pssMiB = round(m1.procs.reduce((s2, p) => s2 + (p.pss || 0), 0) / 1024, 1);
        out.pssDeltaMiB = round(out.pssMiB - (m0.procs.reduce((s2, p) => s2 + (p.pss || 0), 0) / 1024), 1);
    } catch (e) {
        out.error = String(e.stack || e.message).slice(0, 600);
    }
    await quit(app);
    writeJSON(path.join(RAW, 'attrib', label + '.json'), out);
    console.log(`\n== ${label}: total CPU ${out.totalCpuPct}% of one core over ${out.wallS}s, PSS ${out.pssMiB} MiB (${out.pssDeltaMiB >= 0 ? '+' : ''}${out.pssDeltaMiB} over the window)`);
    if (out.error) {
        console.log('ERROR', out.error);
        return;
    }
    console.log('  graphics memory MiB:', JSON.stringify(out.graphicsMiB), out.css ? 'css override' : '');
    console.log('  by process:', JSON.stringify(out.byProc));
    for (const r of out.threads.slice(0, 22)) {
        console.log(`  ${String(r.cpuPct).padStart(7)}%  ${r.proc.padEnd(30)} ${r.thread}`);
    }
    console.log('  memory:', out.memory.slice(0, 8).map((m) => `${m.proc} ${m.pssMiB} (${m.deltaMiB >= 0 ? '+' : ''}${m.deltaMiB})`).join(' | '));
}

await (mode === 'startup' ? startup() : mode === 'threads' ? threads() : idle());
process.exit(0);
