// Phase 3 measurements that the campaign does not make.
//
//   node bench/e2e/p3probe.mjs minimized [--which all|dms|channels|main] [--windows 3] [--seconds 600] [--settle 150]
//       Per-process CPU over independent quiet windows with the named windows minimised, then
//       what still works while minimised (delivery, unread, notification) and how fast a
//       window is usable again once restored.
//
//   node bench/e2e/p3probe.mjs states [--seconds 180] [--settle 100]
//       What each window costs: Main alone, Main + Direct messages, Main + Channels, all three,
//       and all three again after each list window was closed and reopened. Memory, idle CPU,
//       renderers, connections, calls to the server and model requests for each state.
//
//   node bench/e2e/p3probe.mjs cycles [--rounds 4] [--active 240] [--rest 180]
//       Activity then rest, several times, in one session: memory by process at each rest, to
//       tell a cache that fills once from memory that keeps growing.
//
// Common: [--variant dev] [--label x]. BENCH_COMPOSITOR=labwc for the compositor of the campaign,
// BENCH_DISPLAY=desktop for the real session. Results: bench/results/p3-<mode>-<label>.json.
// Environment variables are passed on to the application (MM_BOOSTED_* switches for controlled
// comparisons).
import path from 'node:path';
import {RESULTS, writeJSON, sh, shTry} from '../lib/util.mjs';
import {FIXTURES} from '../lib/app.mjs';
import {sampleTree, totals, CLK_TCK} from '../lib/proc.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, SHELL, sleep, assert} from './lib.mjs';

const args = process.argv.slice(2);
const MODE = args[0];
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : args[i + 1];
};
const VARIANT = String(opt('variant', 'dev'));
const LABEL = String(opt('label', VARIANT));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: VARIANT, name: `e2e-p3${MODE}`});
const settled = (s) => s.analysis.pending === 0 && s.syncedAt;
const dm = (who) => fx.dms[who].id;
const ch = (short) => fx.channels[short].id;
const uniq = (tag) => `${tag}-${fx.runId}-${Math.random().toString(36).slice(2, 8)}`;
const out = {
    mode: MODE, label: LABEL, variant: VARIANT, at: new Date().toISOString(),
    commit: VARIANT === 'dev' ? sh('git', ['-C', path.dirname(RESULTS), 'rev-parse', '--short', 'HEAD']).trim() : VARIANT,
    compositor: process.env.BENCH_DISPLAY === 'desktop' ? `desktop ${process.env.XDG_CURRENT_DESKTOP} ${process.env.XDG_SESSION_TYPE}` : (process.env.BENCH_COMPOSITOR || 'weston'),
    switches: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('MM_BOOSTED_'))),
};
const save = () => writeJSON(path.join(RESULTS, `p3-${MODE}-${LABEL}.json`), out);

// What each process shows, so that a row of numbers can be read.
async function names() {
    const r = await S.node.eval(`require('electron').webContents.getAllWebContents().map((w) => [w.getOSProcessId(), w.getURL().replace(/^https?:\\/\\/[^/]+/, 'server').replace(/^mattermost-desktop:\\/\\/renderer\\//, '').slice(0, 48)])`, 10000);
    const byPid = {};
    for (const [pid, url] of r.value || []) {
        (byPid[pid] ||= []).push(url);
    }
    return byPid;
}

// Sockets the main process itself holds to the server (the service's own event connection does
// not pass through the relay).
function directSockets() {
    const r = shTry('ss', ['-tnpH']);
    return r.out.split('\n').filter((l) => l.includes(`pid=${S.app.pid},`) && l.includes(`${u.hostname}:${u.port}`)).length;
}

/**
 * One quiet interval: CPU by process (percent of one logical core) from the kernel's counters at
 * both ends, memory sampled along the way. Nothing is asked of the application in between.
 */
async function interval(name, seconds) {
    const who = await names();
    const calls = proxy.callsSince();
    const requests = stub.requests.length;
    const bytes = proxy.bytesUp + proxy.bytesDown;
    const a = sampleTree(S.app.pid, S.app.marker, {memory: false});
    const t0 = Date.now();
    const mem = [];
    while (Date.now() - t0 < seconds * 1000) {
        await sleep(Math.min(15000, (seconds * 1000) - (Date.now() - t0)));
        mem.push(totals(sampleTree(S.app.pid, S.app.marker, {memory: true})));
    }
    const b = sampleTree(S.app.pid, S.app.marker, {memory: true});
    const wall = (Date.now() - t0) / 1000;
    const before = new Map(a.procs.map((p) => [p.pid, p.cpuTicks]));
    const rows = b.procs.map((p) => ({
        role: p.role,
        what: (who[p.pid] || []).join(' | '),
        cpuPct: Math.round((((p.cpuTicks - (before.get(p.pid) ?? p.cpuTicks)) / CLK_TCK) / wall) * 100000) / 1000, // percent of one core
        pssMiB: Math.round((p.pss || 0) / 102.4) / 10,
        ussMiB: Math.round((p.uss || 0) / 102.4) / 10,
    })).sort((x, y) => y.cpuPct - x.cpuPct);
    const t = totals(b);
    const med = (list) => [...list].sort((x, y) => x - y)[Math.floor(list.length / 2)];
    const made = proxy.callsSince(calls);
    const result = {
        seconds: Math.round(wall),
        cpuPct: Math.round(rows.reduce((n, r) => n + r.cpuPct, 0) * 100) / 100,
        pssMiB: Math.round(med(mem.map((m) => m.pss)) / 1024),
        ussMiB: Math.round(med(mem.map((m) => m.uss)) / 1024),
        peakPssMiB: Math.round(Math.max(...mem.map((m) => m.pss)) / 1024),
        processes: t.n,
        renderers: t.renderers,
        websocketsThroughRelay: proxy.subscriptions.open,
        directSockets: directSockets(),
        serverCalls: made.total,
        topCalls: made.rows.slice(0, 6),
        kBExchanged: Math.round(((proxy.bytesUp + proxy.bytesDown) - bytes) / 1024),
        modelRequests: stub.requests.length - requests,
        windows: (await S.windows()).filter((w) => w.shown).map((w) => `${w.kind}:${w.state}`).sort(),
        rows: rows.filter((r) => r.cpuPct >= 0.01 || r.pssMiB >= 5),
    };
    out[name] = result;
    log(name, `cpu ${result.cpuPct}%  pss ${result.pssMiB} MiB  renderers ${result.renderers}  calls ${result.serverCalls}`, JSON.stringify(rows.slice(0, 5).map((r) => [r.what || r.role, r.cpuPct])));
    save();
    return result;
}

async function signIn({models = true} = {}) {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'the first sync', 90000);
    if (models) {
        // As in the campaign's soak: two models, analysis on, direct messages allowed.
        const endpoints = [
            {id: 'ep-a', name: 'Model A', url: stub.url, model: 'model-a', allowDMs: true, allowChannels: true},
            {id: 'ep-b', name: 'Model B', url: stub.url, model: 'model-b', allowDMs: true, allowChannels: true},
        ];
        await S.saveSettings({endpoints, tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-b', sentiment: 'ep-b'}, analysisEnabled: true, batchSize: 4, dmCount: 5, channelCount: 5});
        await S.waitState(settled, 'the first analysis', 240000);
    }
}

async function openList(kind) {
    await S.openFrom('main', kind);
    const view = await S.webView(kind);
    await S.cdp.waitFor(view, `!!document.getElementById('post_textbox')`, {timeoutMs: 30000});
}

// The harness's own polling leaves garbage in the application's pages: collect it, as the
// campaign does before its checkpoints.
const tidy = () => S.tidy().catch(() => []);

async function minimized() {
    const which = String(opt('which', 'all'));
    const kinds = which === 'all' ? ['main', 'dms', 'channels'] : which.split(',');
    const windows = Number(opt('windows', 3));
    const seconds = Number(opt('seconds', 600));
    const settle = Number(opt('settle', 150));
    await signIn();
    await openList('dms');
    await openList('channels');
    await S.openEntry('dms', dm('alice'), null).catch(() => {});
    await S.waitState(settled, 'quiet', 120000);
    await tidy();
    await sleep(settle * 1000);
    if (opt('foreground', '1') !== '0') {
        await interval('foreground', Math.min(seconds, 300));
    }
    const counters = async () => {
        const rows = {};
        for (const t of await S.serverTargets()) {
            const v = await Promise.race([S.cdp.value((x) => x.targetId === t.targetId, `JSON.stringify([location.pathname.split('/').slice(-2).join('/'), Number(document.documentElement.dataset.mmbHousekeeping || 0), Number(document.documentElement.dataset.mmbSidebarChecks || 0)])`).catch(() => null), sleep(3000).then(() => null)]);
            if (v) {
                const [where, housekeeping, sidebar] = JSON.parse(v);
                rows[where] = {housekeeping, sidebar};
            }
        }
        return rows;
    };
    out.countersBeforeMinimise = await counters();
    if (opt('busy', '0') !== '0') {
        // As somebody does: the windows are in use up to the moment they are minimised.
        const who = 'carol';
        const m = await fx.post(who, dm(who), uniq('busy-in'));
        const r = await S.openEntry('dms', dm(who), m.message, 20000).catch(() => null);
        if (r) {
            await S.sendIn(r.view, dm(who), uniq('busy-out'), {as: who}).catch(() => {});
        }
        await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('infra')}'})`);
        await fx.post('bob', ch('infra'), uniq('busy-ch'));
        await sleep(1500);
        out.busyBeforeMinimise = true;
    }
    // Windows left on screen for a while must stay as they are (covered or not).
    out.windowsBeforeMinimise = (await S.windows()).filter((w) => w.shown).map((w) => `${w.kind}:${w.state}`).sort();
    for (const k of kinds) {
        await S.setWindowState(k, 'minimized');
    }
    out.minimizedWindows = kinds;
    await sleep(settle * 1000);
    const cpu = [];
    for (let i = 1; i <= windows; i++) {
        cpu.push((await interval(`minimized${i}`, seconds)).cpuPct);
    }
    out.minimizedCpuPct = cpu;
    out.minimizedCpuMean = Math.round((cpu.reduce((a, b) => a + b, 0) / cpu.length) * 100) / 100;
    out.budgetPct = 1;
    out.withinBudget = cpu.every((c) => c < 1);

    // Still minimised: a message from somebody else must arrive, count as unread and be announced.
    const work = {};
    const notesBefore = (S.app.notifications() || []).length;
    const text = uniq('while-minimised');
    const t0 = Date.now();
    await fx.post('bob', dm('bob'), `@tester ${text}`);
    const s = await S.waitState((x) => x.dms[0]?.channelId === dm('bob') && x.dms[0].unread >= 1, 'the message to count as unread', 20000).catch((e) => ({error: e.message}));
    work.unreadAfterMs = s.error ? null : Date.now() - t0;
    work.unreadError = s.error;
    for (let i = 0; i < 40 && (S.app.notifications() || []).length === notesBefore; i++) {
        await sleep(250);
    }
    const notes = S.app.notifications();
    work.notification = notes === null ? 'no private notification service in this session' : notes.length > notesBefore;
    work.notificationAfterMs = notes && notes.length > notesBefore ? Date.now() - t0 : null;

    // Restored: how long until the conversation that received the message shows it.
    const t1 = Date.now();
    for (const k of kinds) {
        await S.setWindowState(k, 'normal');
    }
    const r = await S.openEntry('dms', dm('bob'), text, 20000).catch((e) => ({error: e.message}));
    work.usableAfterRestoreMs = r.error ? null : Date.now() - t1;
    work.restoreError = r.error;
    if (!r.error) {
        const reply = uniq('after-restore');
        const sent = await S.sendIn(r.view, dm('bob'), reply, {as: 'bob'}).catch((e) => ({error: e.message}));
        work.sendAfterRestoreMs = sent.ms ?? null;
        work.sendError = sent.error;
    }
    // Repaints and sidebar checks each view made in all that time (asked after the restore).
    out.countersAfterRestore = await counters();
    log('counters', JSON.stringify({before: out.countersBeforeMinimise, after: out.countersAfterRestore}));
    out.whileMinimised = work;
    log('while minimised', JSON.stringify(work));
}

async function states() {
    const seconds = Number(opt('seconds', 180));
    const settle = Number(opt('settle', 100));
    const state = async (name) => {
        await S.waitState(settled, 'quiet', 120000);
        await tidy();
        await sleep(settle * 1000); // the views have been quiet for more than a minute: frozen
        return interval(name, seconds);
    };
    await signIn();
    const a = await state('main');
    await openList('dms');
    const b = await state('main+dms');
    await S.closeWindow('dms');
    await openList('channels');
    const c = await state('main+channels');
    await openList('dms');
    const d = await state('all three');
    await S.closeWindow('dms');
    await openList('dms');
    await S.closeWindow('channels');
    await openList('channels');
    const e = await state('all three, each list window reopened');
    out.marginal = {
        dmsWindowPssMiB: b.pssMiB - a.pssMiB,
        channelsWindowPssMiB: c.pssMiB - a.pssMiB,
        bothPssMiB: d.pssMiB - a.pssMiB,
        afterReopenPssMiB: e.pssMiB - d.pssMiB,
        dmsWindowCpuPct: Math.round((b.cpuPct - a.cpuPct) * 100) / 100,
        channelsWindowCpuPct: Math.round((c.cpuPct - a.cpuPct) * 100) / 100,
    };
    log('marginal', JSON.stringify(out.marginal));
}

async function cycles() {
    const rounds = Number(opt('rounds', 4));
    const active = Number(opt('active', 240));
    const rest = Number(opt('rest', 180));
    await signIn();
    await openList('dms');
    await openList('channels');
    const checkpoint = async (name) => {
        await S.openEntry('dms', dm('alice'), null).catch(() => {});
        await S.shell(`window.desktop.boosted.openLink({channelId: '${ch('infra')}'})`);
        await S.waitState(settled, 'the queue to drain', 240000).catch(() => {});
        await tidy();
        await sleep(rest * 0.4 * 1000);
        const r = await interval(name, rest * 0.6);
        r.main = (await S.node.eval(`(() => { const m = process.memoryUsage(); return {heapUsedMiB: Math.round(m.heapUsed / 104857.6) / 10, externalMiB: Math.round(m.external / 104857.6) / 10, rssMiB: Math.round(m.rss / 1048576)}; })()`, 10000)).value;
        save();
        return r;
    };
    const work = async (seconds) => {
        const end = Date.now() + (seconds * 1000);
        let n = 0;
        while (Date.now() < end) {
            n++;
            const who = ['alice', 'bob', 'carol', 'dave'][n % 4];
            const a = await fx.post(who, dm(who), uniq('cycle-dm'));
            const b = await fx.post(who, ch(['release', 'design', 'infra'][n % 3]), uniq('cycle-ch'));
            await S.waitState((x) => x.dms[0]?.channelId === dm(who), 'the DM to move up', 20000).catch(() => {});
            const r = await S.openEntry('dms', dm(who), a.message, 20000).catch(() => null);
            if (r && n % 2 === 0) {
                await S.sendIn(r.view, dm(who), uniq('cycle-out'), {as: who}).catch(() => {});
            }
            await S.openEntry('channels', b.channel_id, b.message, 20000).catch(() => S.shell(`window.desktop.boosted.openLink({postId: '${b.id}'})`));
            if (n % 4 === 0) {
                const k = n % 8 === 0 ? 'dms' : 'channels';
                await S.closeWindow(k);
                await openList(k);
            }
            await sleep(4000);
        }
        return n;
    };
    out.workCycles = [await work(60)]; // warm-up: every conversation of the workload has been shown
    const series = [await checkpoint('rest0')];
    for (let i = 1; i <= rounds; i++) {
        out.workCycles.push(await work(active));
        series.push(await checkpoint(`rest${i}`));
    }
    out.series = series.map((r, i) => ({rest: i, pssMiB: r.pssMiB, ussMiB: r.ussMiB, mainPssMiB: r.rows.find((x) => x.role === 'main')?.pssMiB, mainHeapMiB: r.main?.heapUsedMiB, renderers: r.renderers}));
    // Diagnosis only, after the series: how much of the main process's memory is garbage it has
    // not collected? Its private memory before and after a collection asked through the inspector.
    const mainUss = () => Math.round((sampleTree(S.app.pid, S.app.marker, {memory: true}).procs.find((p) => p.pid === S.app.pid)?.uss || 0) / 102.4) / 10;
    const before = mainUss();
    await S.node.eval(`new Promise((resolve) => { const i = require('node:inspector'); const s = new i.Session(); s.connect(); s.post('HeapProfiler.collectGarbage', () => { s.disconnect(); resolve(true); }); })`, 30000).catch(() => null);
    await sleep(8000);
    out.mainProcessGarbage = {ussBeforeMiB: before, ussAfterCollectionMiB: mainUss(), note: 'diagnosis, made after the series; takes no part in it'};
    log('main process: private memory before and after a collection', JSON.stringify(out.mainProcessGarbage));
    out.growthPct = Math.round(((series.at(-1).pssMiB - series[0].pssMiB) / series[0].pssMiB) * 1000) / 10;
    out.lastStepMiB = series.at(-1).pssMiB - series.at(-2).pssMiB;
    log('series', JSON.stringify(out.series), 'growth', out.growthPct + '%');
}

// Which window makes the difference when minimised: one session, each combination in turn.
async function which() {
    const seconds = Number(opt('seconds', 90));
    await signIn();
    await openList('dms');
    await openList('channels');
    await S.waitState(settled, 'quiet', 120000);
    await tidy();
    await sleep(Number(opt('settle', 100)) * 1000);
    // --prefocus dms: that window is the active one for a while first, so that its view has
    // made housekeeping repaints before it is minimised.
    if (opt('prefocus', '')) {
        await S.setWindowState(String(opt('prefocus')), 'normal');
        await sleep(45000);
    }
    const all = ['main', 'dms', 'channels'];
    const sets = String(opt('sets', 'none;main;dms;channels;main,dms,channels')).split(';').map((x) => (x === 'none' ? [] : x.split(',')));
    for (const set of sets) {
        for (const k of all) {
            await S.setWindowState(k, set.includes(k) ? 'minimized' : 'normal').catch(() => {});
        }
        // What the pages believe about themselves a few seconds after the change, before they sleep.
        await sleep(5000);
        const believed = [];
        for (const t of (await S.cdp.targets()).filter((x) => x.type === 'page')) {
            const v = await Promise.race([S.cdp.value((x) => x.targetId === t.targetId, `JSON.stringify([location.pathname.split('/').slice(-2).join('/') + location.search, document.hasFocus(), document.visibilityState, Number(document.documentElement.dataset.mmbHousekeeping || 0)])`).catch(() => null), sleep(3000).then(() => null)]);
            if (v) {
                believed.push(JSON.parse(v));
            }
        }
        const native = (await S.node.eval(`require('electron').BrowserWindow.getAllWindows().filter((w) => w.getBounds().width > 400).map((w) => [w.getTitle().slice(0, 8), w.isFocused(), w.isMinimized(), w.isVisible()])`, 10000)).value;
        log('  pages', JSON.stringify(believed), 'windows', JSON.stringify(native));
        (out.believed ||= {})[set.join('+') || 'none'] = {pages: believed, windows: native};
        await sleep(Number(opt('settle', 100)) * 1000); // a change of window wakes the views: let them go back to sleep
        const r = await interval(`minimised: ${set.join('+') || 'none'}`, seconds);
        r.gpuPct = r.rows.find((x) => x.role === 'gpu-process')?.cpuPct ?? 0;
        log('  gpu', r.gpuPct);
    }
    // Housekeeping repaints each view has made by now (asking wakes the views: last thing done).
    for (const k of all) {
        await S.setWindowState(k, 'normal').catch(() => {});
    }
    await sleep(3000);
    out.housekeepingAtEnd = [];
    for (const t of await S.serverTargets()) {
        const v = await Promise.race([S.cdp.value((x) => x.targetId === t.targetId, `JSON.stringify([location.pathname.split('/').slice(-2).join('/'), Number(document.documentElement.dataset.mmbHousekeeping || 0), Number(document.documentElement.dataset.mmbSidebarChecks || 0)])`).catch(() => null), sleep(3000).then(() => null)]);
        out.housekeepingAtEnd.push(v && JSON.parse(v));
    }
    log('housekeeping repaints at the end', JSON.stringify(out.housekeepingAtEnd));
    out.gpuByState = Object.fromEntries(Object.entries(out).filter(([k]) => k.startsWith('minimised: ')).map(([k, v]) => [k.slice(11), {gpu: v.gpuPct, total: v.cpuPct}]));
}

let failed = false;
try {
    assert(['minimized', 'states', 'cycles', 'which'].includes(MODE), 'usage: p3probe.mjs minimized|states|cycles|which');
    await ({minimized, states, cycles, which})[MODE]();
} catch (e) {
    failed = true;
    out.error = String(e.stack).slice(0, 900);
    log(out.error);
} finally {
    save();
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
void SHELL;
process.exit(failed ? 1 : 0);
