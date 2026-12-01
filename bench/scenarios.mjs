// Benchmark scenarios. Every unit of work is keyed and appended to a JSONL file under the raw
// directory, so an interrupted run resumes after the last finished unit.
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RAW, sleep, now, appendLine, readLines, loadavg, hostCpuBusy, rng, shuffle, writeJSON, readJSON} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir, variants} from './lib/app.mjs';
import {waitReady, quit, serverTarget, SHELL, createWarmProfile, kindFor} from './lib/session.mjs';
import {Ops, mmfx, mmfxAsync, restoreServer, linkBytes} from './lib/ops.mjs';
import {sampleTree, totals, CLK_TCK} from './lib/proc.mjs';

// mm-exp (attribution side runs) has no snapshot: those runs do not need identical server state.
export const SNAPSHOT = {'mm-mock': 'busy-v3', 'mm-mock2': 'second-v1', 'mm-exp': null};
// Predeclared rule: a run is invalid (and repeated) if the host was this busy on average,
// if the app talked to anything but the mock servers, or if a foreground window was not visible.
export const HOST_BUSY_LIMIT = 0.35;

const file = (phase, scenario) => path.join(RAW, phase, scenario + '.jsonl');
export const done = (phase, scenario) => new Set(readLines(file(phase, scenario)).filter((l) => l.valid !== false).map((l) => l.key));
const record = (phase, scenario, obj) => appendLine(file(phase, scenario), {...obj, at: new Date().toISOString()});
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const runDir = (name) => path.join(BENCH_HOME, 'runs', name);
const mib = (kib) => Math.round((kib / 1024) * 10) / 10;

export async function restoreAll(fixture) {
    const seen = new Set();
    for (const s of FIXTURES[fixture].servers) {
        if (!seen.has(s.container)) {
            seen.add(s.container);
            if (SNAPSHOT[s.container]) {
                await restoreServer(s.container, SNAPSHOT[s.container], s.url);
            }
        }
    }
}

export async function ensureWarm(fixture, variantNames, mode = 'packaged') {
    for (const v of variantNames) {
        const dir = goldenDir(fixture, kindFor(mode, 'warm'), v);
        if (!fs.existsSync(path.join(dir, 'config/app/config.json'))) {
            log('warming profile', fixture, v, mode);
            await createWarmProfile(fixture, v, {mode});
        }
    }
}

function procSummary(app) {
    const s = sampleTree(app.pid, app.marker);
    const t = totals(s);
    return {
        n: t.n, renderers: t.renderers, pssMiB: mib(t.pss), ussMiB: mib(t.uss), rssMiB: mib(t.rss), drmMiB: mib(t.drm), swapMiB: mib(t.swapPss),
        byRole: Object.fromEntries(Object.entries(t.byRole).map(([k, v]) => [k, {n: v.n, pssMiB: mib(v.pss), ussMiB: mib(v.uss)}])),
        inaccessible: s.inaccessible,
    };
}

function ioTotals(app) {
    const s = sampleTree(app.pid, app.marker);
    const o = {readBytes: 0, writeBytes: 0, rchar: 0, wchar: 0};
    for (const p of s.procs) {
        for (const k of Object.keys(o)) {
            o[k] += p.io?.[k] || 0;
        }
    }
    return o;
}

// Server dropdown in the app shell: time from click to the dropdown being laid out and filled.
// `dwellMs` rests the pointer on the button before pressing, as a hand does (the press itself
// is what is timed). 0 presses at once, the worst case and what a keyboard shortcut amounts to.
export async function openServerDropdown(app, {timeoutMs = 15000, dwellMs = 0} = {}) {
    const cdp = app.cdp;
    const pos = await cdp.value(SHELL, `(() => { const r = document.querySelector('.ServerDropdownButton').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
    if (dwellMs) {
        const s = await cdp.sessionFor(SHELL);
        await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: pos.x, y: pos.y}, s);
        await sleep(dwellMs);
    }
    const t0 = now();
    await cdp.click(SHELL, pos.x, pos.y);
    const r = await cdp.waitFor('renderer/dropdown.html', `innerWidth > 50 && innerHeight > 20 && document.querySelectorAll('.ServerDropdown__button').length > 0`, {timeoutMs, pollMs: 10});
    return {ms: r.t - t0, ok: !r.timeout};
}
export async function closeServerDropdown(app) {
    await app.cdp.eval(SHELL, `window.desktop.closeServersDropdown()`);
    // Park the pointer away from the button so the next open starts from a clean approach.
    const s = await app.cdp.sessionFor(SHELL);
    await app.cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 640, y: 400}, s);
    await sleep(150);
}

// ---- 1. startup -------------------------------------------------------------
export async function startup({phase, variantNames, fixture = 'busy', reps = 10, conds = ['cold', 'warm'], seed = 101}) {
    const fx = FIXTURES[fixture];
    const server = fx.servers[0];
    const have = done(phase, 'startup');
    await ensureWarm(fixture, variantNames);
    const rand = rng(seed);
    for (let rep = 0; rep < reps; rep++) {
        for (const cond of conds) {
            const order = shuffle(variantNames, rand);
            for (const v of order) {
                const key = `${fixture}/${cond}/${v}/${rep}`;
                if (have.has(key)) {
                    continue;
                }
                for (let attempt = 0; attempt < 3; attempt++) {
                    const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`startup-${v}`), {cold: cond === 'cold'});
                    hostCpuBusy();
                    const la = loadavg();
                    const link0 = linkBytes(server.container);
                    const app = await launch({variant: v, runDir: dir});
                    const smp = app.sampler({cpuMs: 250, memMs: 1000}).start();
                    const out = {key, variant: v, cond, rep, attempt, loadavg: la};
                    try {
                        const m = await waitReady(app, server);
                        out.ms = m;
                        const ops = await new Ops(app, server).init();
                        out.visibility = await ops.visibility();
                        out.cpuToReadyS = smp.cpu.seconds();
                        // First-use delays, so work moved off the startup path stays visible.
                        await sleep(1500);
                        out.firstSwitchMs = await ops.switchSidebar({name: 'bc-178'});
                        await sleep(500);
                        const dd = await openServerDropdown(app);
                        out.firstDropdownMs = dd.ms;
                        await closeServerDropdown(app);
                        await sleep(1500);
                        smp.stop();
                        out.at5s = procSummary(app);
                        out.peak = {pssMiB: mib(smp.peak.pss), rssMiB: mib(smp.peak.rss), procs: smp.peak.n};
                        out.io = ioTotals(app);
                        const link1 = linkBytes(server.container);
                        out.net = link0 && link1 ? {fromServer: link1.fromServer - link0.fromServer, toServer: link1.toServer - link0.toServer} : null;
                        out.routing = app.routingViolations();
                    } catch (e) {
                        out.error = String(e.message).slice(0, 300);
                    }
                    smp.stop();
                    out.quit = await quit(app);
                    out.hostBusy = hostCpuBusy();
                    out.valid = !out.error && out.hostBusy < HOST_BUSY_LIMIT && !out.routing?.length && /^visible/.test(out.visibility?.server || '');
                    record(phase, 'startup', out);
                    log('startup', key, out.valid ? `usable=${Math.round(out.ms.composerUsable)}ms pss=${out.at5s.pssMiB}` : `INVALID ${out.error || 'host ' + out.hostBusy}`);
                    if (out.valid) {
                        break;
                    }
                    await sleep(5000);
                }
                await sleep(1000);
            }
        }
    }
}

// ---- 3. interaction latency ---------------------------------------------------
const SWITCH_TARGETS = [{name: 'bc-178'}, {dm: 'u016'}, {name: 'bc-016'}, {name: 'bc-167'}, {dm: 'u012'}, {name: 'bc-052'}, {name: 'bc-180'}, {dm: 'u014'}, {name: 'bc-233'}, {name: 'bc-167'}];

export async function checkSidebar(app, server, ops, limit) {
    // Compare what the sidebar shows with the server's own view of recency and unread state.
    const truth = mmfx(server.container, ['unreads', '--team', server.team, '--target', server.user], server.user);
    const vis = await ops.visibleSidebar();
    const chans = vis.filter((x) => x.href.includes('/channels/')).map((x) => x.href.split('/').pop());
    const dms = vis.filter((x) => x.href.includes('/messages/'));
    const expected = truth.recent.slice(0, limit);
    const missing = expected.filter((n) => !chans.includes(n));
    const extra = chans.filter((n) => !expected.includes(n));
    const badgeMismatch = [];
    for (const x of vis) {
        const name = x.href.includes('/channels/') ? x.href.split('/').pop() : null;
        if (name && truth.unread[name] && truth.unread[name].mentions !== x.badge) {
            badgeMismatch.push({name, shown: x.badge, server: truth.unread[name].mentions});
        }
        if (name && truth.unread[name] && truth.unread[name].unread > 0 && !x.unread) {
            badgeMismatch.push({name, shownUnread: false});
        }
    }
    const hiddenUnread = Object.entries(truth.unread).filter(([n, u]) => u.type !== 'D' && !chans.includes(n)).map(([n, u]) => ({name: n, mentions: u.mentions}));
    const dmUnreadServer = Object.values(truth.unread).filter((u) => u.type === 'D').length;
    return {limit, channelsShown: chans.length, dmsShown: dms.length, dmsUnreadShown: dms.filter((d) => d.unread || d.badge).length, dmUnreadServer, missing, extra, badgeMismatch, hiddenUnreadChannels: hiddenUnread.length, hiddenMentionChannels: hiddenUnread.filter((h) => h.mentions > 0).length};
}

export async function setLimit(app, limit, enabled = true) {
    await app.cdp.eval(SHELL, `window.desktop.updateConfiguration([{key: 'sidebarChannelLimit', data: ${limit}}, {key: 'sidebarFilterEnabled', data: ${enabled}}])`);
}

export async function interactSession({app, server, opsCount = 30, tag, isFork}) {
    const ops = await new Ops(app, server).init();
    const out = {switch: [], send: [], quick: [], thread: [], scroll: [], scrollImg: [], errors: []};
    const guard = async (kind, fn) => {
        try {
            const r = await fn();
            if (r !== null && r !== undefined) {
                out[kind].push(typeof r === 'number' ? Math.round(r * 10) / 10 : r);
            }
        } catch (e) {
            out.errors.push({kind, msg: String(e.message).slice(0, 160)});
        }
    };
    for (let i = 0; i < opsCount; i++) {
        const t = SWITCH_TARGETS[i % SWITCH_TARGETS.length];
        await guard('switch', () => ops.switchSidebar(t));
        await sleep(350);
        if (t.name === 'bc-167') {
            for (let k = 0; k < 3; k++) {
                await guard('send', () => ops.send(`${tag} msg ${i}-${k}`));
                await sleep(250);
            }
        }
    }
    const moreSends = opsCount - out.send.length;
    await guard('switch', () => ops.switchSidebar({name: 'bc-167'}));
    for (let k = 0; k < moreSends; k++) {
        await guard('send', () => ops.send(`${tag} extra ${k}`));
        await sleep(250);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-003'}));
    await sleep(800);
    for (let i = 0; i < opsCount; i++) {
        await guard('thread', async () => (await ops.openThread(i)).ms);
        await sleep(250);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-001'}));
    await sleep(800);
    for (let i = 0; i < 5; i++) {
        await guard('scroll', () => ops.scrollHistory());
        await sleep(400);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-002'}));
    await sleep(800);
    for (let i = 0; i < 5; i++) {
        await guard('scrollImg', () => ops.scrollHistory());
        await sleep(400);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-167'}));
    out.sendRetries = ops.sendRetries || 0;
    if (isFork) {
        out.sidebar = [];
        for (const limit of [5, 25, 15]) {
            await setLimit(app, limit);
            await sleep(3500);
            out.sidebar.push(await checkSidebar(app, server, ops, limit));
        }
    } else {
        out.sidebar = [await checkSidebar(app, server, ops, 9999)];
    }
    return out;
}

export async function interact({phase, variantNames, fixture = 'busy', sessions = 4, seed = 202, forkVariants = []}) {
    const server = FIXTURES[fixture].servers[0];
    const have = done(phase, 'interact');
    await ensureWarm(fixture, variantNames);
    const rand = rng(seed);
    for (let sidx = 0; sidx < sessions; sidx++) {
        for (const v of shuffle(variantNames, rand)) {
            const key = `${fixture}/${v}/${sidx}`;
            if (have.has(key)) {
                continue;
            }
            for (let attempt = 0; attempt < 2; attempt++) {
                await restoreAll(fixture);
                const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`interact-${v}`));
                hostCpuBusy();
                const app = await launch({variant: v, runDir: dir});
                const out = {key, variant: v, session: sidx, attempt, loadavg: loadavg()};
                try {
                    out.ready = (await waitReady(app, server)).composerUsable;
                    await sleep(15000);
                    const smp = app.sampler({cpuMs: 1000, memMs: 5000}).start();
                    const t0 = now();
                    Object.assign(out, await interactSession({app, server, tag: `${phase}-${v}-${sidx}`, isFork: forkVariants.includes(v)}));
                    smp.stop();
                    out.durationS = (now() - t0) / 1000;
                    out.cpuS = smp.cpu.seconds();
                    out.end = procSummary(app);
                    out.peakPssMiB = mib(smp.peak.pss);
                    out.routing = app.routingViolations();
                    out.visibility = await new Ops(app, server).visibility();
                } catch (e) {
                    out.error = String(e.message).slice(0, 300);
                }
                out.quit = await quit(app);
                out.hostBusy = hostCpuBusy();
                out.valid = !out.error && out.hostBusy < HOST_BUSY_LIMIT && !out.routing?.length && (out.errors?.length || 0) <= 3;
                record(phase, 'interact', out);
                log('interact', key, out.valid ? `switch n=${out.switch.length} send n=${out.send.length} thread n=${out.thread.length} errs=${out.errors.length}` : `INVALID ${out.error || JSON.stringify(out.errors?.slice(0, 2)) + ' host ' + out.hostBusy}`);
                if (out.valid) {
                    break;
                }
            }
        }
    }
}

// ---- 3b. interaction latency, variants side by side -----------------------------
// All variants run the same operations at the same time, each in its own compositor with a
// random slot, so host load is common to them. First visits (which fetch from the server) and
// revisits are timed separately; the revisit is the primary interaction.
const THREADS_PER_SESSION = 6;

async function interactSession2({app, server, tag, isFork, revisits = 60, threadReopens = 30}) {
    const ops = await new Ops(app, server).init();
    const out = {firstVisit: [], switch: [], send: [], quick: [], threadFirst: [], thread: [], scroll: [], scrollImg: [], errors: []};
    const guard = async (kind, fn) => {
        try {
            const r = await fn();
            if (r !== null && r !== undefined) {
                out[kind].push(typeof r === 'number' ? Math.round(r * 10) / 10 : r);
            }
        } catch (e) {
            out.errors.push({kind, msg: String(e.message).slice(0, 160)});
        }
    };
    const distinct = SWITCH_TARGETS.filter((t, i) => SWITCH_TARGETS.findIndex((x) => JSON.stringify(x) === JSON.stringify(t)) === i);
    for (const t of distinct) {
        await guard('firstVisit', () => ops.switchSidebar(t));
        await sleep(400);
    }
    await guard('firstVisit', () => ops.switchSidebar({name: server.home}));
    for (let i = 0; i < revisits; i++) {
        const t = SWITCH_TARGETS[i % SWITCH_TARGETS.length];
        await guard('switch', () => ops.switchSidebar(t));
        await sleep(300);
        if (t.name === server.home) {
            for (let k = 0; k < 3; k++) {
                await guard('send', () => ops.send(`${tag} msg ${i}-${k}`));
                await sleep(250);
            }
        }
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-003'}));
    await sleep(800);
    for (let i = 0; i < THREADS_PER_SESSION; i++) {
        await guard('threadFirst', async () => (await ops.openThread(i)).ms);
        await sleep(250);
    }
    for (let i = 0; i < threadReopens; i++) {
        await guard('thread', async () => (await ops.openThread(i % THREADS_PER_SESSION)).ms);
        await sleep(250);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-001'}));
    await sleep(800);
    for (let i = 0; i < 4; i++) {
        await guard('scroll', () => ops.scrollHistory());
        await sleep(400);
    }
    await guard('quick', () => ops.quickSwitch({name: 'bc-002'}));
    await sleep(800);
    for (let i = 0; i < 4; i++) {
        await guard('scrollImg', () => ops.scrollHistory());
        await sleep(400);
    }
    await guard('quick', () => ops.quickSwitch({name: server.home}));
    out.sendRetries = ops.sendRetries || 0;
    // Memory right after the workload, then after changing N three times (fork builds only).
    out.afterWork = procSummary(app);
    out.page = await ops.ev(`({heapMiB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, dom: document.getElementsByTagName('*').length})`).catch(() => null);
    if (isFork) {
        out.sidebar = [];
        for (const limit of [5, 25, 15]) {
            await setLimit(app, limit);
            await sleep(3500);
            out.sidebar.push(await checkSidebar(app, server, ops, limit));
        }
    } else {
        await sleep(10500);
        out.sidebar = [await checkSidebar(app, server, ops, 9999)];
    }
    out.afterLimitChanges = procSummary(app);
    return out;
}

export async function interact2({phase, variantNames, fixture = 'busy', sessions = 8, seed = 303, forkVariants = []}) {
    const server = FIXTURES[fixture].servers[0];
    const have = done(phase, 'interact2');
    await ensureWarm(fixture, variantNames);
    const rand = rng(seed);
    for (let sidx = 0; sidx < sessions; sidx++) {
        const order = shuffle(variantNames, rand); // slot i gets order[i]
        const key = `${fixture}/${sidx}`;
        if (have.has(key)) {
            continue;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
            await restoreAll(fixture);
            hostCpuBusy();
            const apps = [];
            const out = {key, session: sidx, attempt, slots: order, loadavg: loadavg(), perVariant: {}};
            try {
                for (let i = 0; i < order.length; i++) {
                    const v = order[i];
                    const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`interact2-${v}`));
                    const app = await launch({variant: v, runDir: dir, slot: i});
                    app.readyMs = (await waitReady(app, server)).composerUsable;
                    apps.push(app);
                }
                await sleep(15000);
                for (const a of apps) {
                    a.smp = a.sampler({cpuMs: 1000, memMs: 5000}).start();
                }
                const t0 = now();
                const results = await forAll(apps, (a) => interactSession2({app: a, server, tag: `${phase}-${a.variant}-${sidx}`, isFork: forkVariants.includes(a.variant)}));
                for (let i = 0; i < apps.length; i++) {
                    const a = apps[i];
                    a.smp.stop();
                    out.perVariant[a.variant] = {...results[i], readyMs: a.readyMs, cpuS: a.smp.cpu.seconds(), peakPssMiB: mib(a.smp.peak.pss), routing: a.routingViolations(), visibility: (await new Ops(a, server).visibility().catch(() => ({}))).server};
                }
                out.durationS = (now() - t0) / 1000;
            } catch (e) {
                out.error = String(e.message).slice(0, 300);
            }
            out.quit = await forAll(apps, (a) => quit(a));
            out.hostBusy = hostCpuBusy();
            const pv = Object.values(out.perVariant);
            out.valid = !out.error && out.hostBusy < HOST_BUSY_LIMIT && pv.length === order.length && pv.every((p) => !p.error && !p.routing?.length && (p.errors?.length || 0) <= 3);
            record(phase, 'interact2', out);
            log('interact2', key, out.valid ? order.map((v) => `${v}: sw=${out.perVariant[v].switch.length} send=${out.perVariant[v].send.length} th=${out.perVariant[v].thread.length} err=${out.perVariant[v].errors.length}`).join(' | ') : `INVALID ${out.error || 'host ' + out.hostBusy} ${JSON.stringify(pv.map((p) => p.error || p.errors?.slice(0, 2)))}`);
            if (out.valid) {
                break;
            }
        }
    }
}

// ---- 2. idle ------------------------------------------------------------------
// Runs all variants side by side, each in its own compositor, so they share host conditions.
async function forAll(apps, fn) {
    return Promise.all(apps.map((a) => fn(a).catch((e) => ({error: String(e.message).slice(0, 200)}))));
}

function trafficArgs(server, {duration, rate, seed, tag}) {
    return ['traffic', '--duration', String(duration), '--rate', String(rate), '--seed', String(seed), '--team', server.team, '--target', server.user,
        '--senders', 'u001,u002,u003', '--channels', `${server.home},bc-178,bc-016`, '--dm', 'u001', '--dm-every', '5', '--mention-every', '10', '--tag', tag];
}

async function verifyDelivery(app, server, traffic) {
    const ops = await new Ops(app, server).init();
    const homePosts = traffic.posts.filter((p) => p.channel === server.home);
    const last = homePosts[homePosts.length - 1];
    const tagText = last ? `#${last.i}` : null;
    const seen = last ? await ops.ev(`[...__b.posts()].filter((x) => /traffic channel #\\d+/.test(x.innerText)).length`) : 0;
    const lastSeen = last ? await ops.ev(`[...__b.posts()].some((x) => x.innerText.includes(${JSON.stringify('traffic channel ' + tagText)}))`) : true;
    const sidebar = await checkSidebar(app, server, ops, 9999);
    return {homeSent: homePosts.length, homeShown: seen, lastShown: lastSeen, badgeMismatch: sidebar.badgeMismatch, dmsUnreadShown: sidebar.dmsUnreadShown, dmUnreadServer: sidebar.dmUnreadServer};
}

export async function idleSession({phase, variantNames, fixture = 'busy', session, kind = 'fg', windowS = 600, settleS = 120, scenario = 'idle', quietOnly = false}) {
    const server = FIXTURES[fixture].servers[0];
    const key = `${fixture}/${kind}/${session}`;
    if (done(phase, scenario).has(key)) {
        return;
    }
    const mode = kind === 'bg' ? 'unpackaged-inspect' : 'packaged';
    await ensureWarm(fixture, variantNames, mode);
    await restoreAll(fixture);
    const apps = [];
    for (let i = 0; i < variantNames.length; i++) {
        const v = variantNames[i];
        const dir = cloneProfile(goldenDir(fixture, kindFor(mode, 'warm'), v), runDir(`${scenario}-${kind}-${v}`));
        const app = await launch({variant: v, runDir: dir, slot: i, mode});
        app.ready = await waitReady(app, server);
        app.smp = app.sampler({cpuMs: 1000, memMs: 10000}).start();
        apps.push(app);
        await sleep(2000);
    }
    const out = {key, session, kind, mode, variants: variantNames, windows: [], loadavg0: loadavg()};
    const vis = async () => forAll(apps, async (a) => (await new Ops(a, server).visibility()).server);
    const roles = () => apps.map((a) => Object.fromEntries(Object.entries(totals(sampleTree(a.pid, a.marker)).byRole).map(([k, v]) => [k, v.n])));
    const westonCpu = () => apps.map((a) => {
        try {
            const f = fs.readFileSync(`/proc/${a.westonPid}/stat`, 'utf8').split(') ')[1].split(' ');
            return (Number(f[11]) + Number(f[12])) / CLK_TCK;
        } catch {
            return null;
        }
    });
    const window = async (name, {traffic = false} = {}) => {
        const v0 = await vis();
        for (const a of apps) {
            a.cdp.close(); // nothing attached while measuring
            a.cdp = null;
        }
        hostCpuBusy();
        const w0 = westonCpu();
        const n0 = apps.map((a) => a.notifications()?.length ?? null);
        const link0 = linkBytes(server.container);
        const t0 = now();
        let trafficRes = null;
        if (traffic) {
            trafficRes = await mmfxAsync(server.container, trafficArgs(server, {duration: windowS - 20, rate: 6, seed: 1000 + session, tag: `${phase}${session}${name}`}), server.user);
            await sleep(Math.max(0, (windowS * 1000) - (now() - t0)));
        } else {
            await sleep(windowS * 1000);
        }
        const t1 = now();
        const busy = hostCpuBusy();
        const w1 = westonCpu();
        const link1 = linkBytes(server.container);
        for (const a of apps) {
            await a.connect();
        }
        const v1 = await vis();
        const delivery = traffic ? await forAll(apps, (a) => verifyDelivery(a, server, trafficRes)) : null;
        const rl = roles();
        out.windows.push({
            name, traffic, t0, t1, hostBusy: busy, loadavg: loadavg(),
            net: link0 && link1 ? {fromServer: link1.fromServer - link0.fromServer, toServer: link1.toServer - link0.toServer} : null,
            trafficPosts: trafficRes ? trafficRes.posts.length : 0,
            trafficMentions: trafficRes ? trafficRes.posts.filter((p) => p.mention).length : 0,
            trafficDms: trafficRes ? trafficRes.posts.filter((p) => p.channel.startsWith('dm:')).length : 0,
            perVariant: apps.map((a, i) => ({variant: a.variant, ...a.smp.window(t0, t1), visBefore: v0[i], visAfter: v1[i], roles: rl[i], compositorCpuPct: w0[i] !== null ? ((w1[i] - w0[i]) / ((t1 - t0) / 1000)) * 100 : null, notifications: n0[i] === null ? null : a.notifications().length - n0[i], delivery: delivery ? delivery[i] : null})),
        });
        log(scenario, key, name, apps.map((a, i) => `${a.variant}: cpu=${out.windows.at(-1).perVariant[i].cpuPct?.toFixed(2)}% pss=${out.windows.at(-1).perVariant[i].pssMiB?.toFixed(0)}`).join(' | '), 'host', busy?.toFixed(2));
    };
    try {
        await sleep(settleS * 1000);
        if (kind === 'fg') {
            await window('quiet');
            if (!quietOnly) {
                await window('traffic', {traffic: true});
                await window('settled');
            }
        } else {
            await window('fg-control', {});
            // Minimise through the app's own window object (main-process inspector, unpackaged build).
            out.minimize = await forAll(apps, async (a) => {
                const n = await a.inspector();
                const r = await n.eval(`(() => { const {BrowserWindow} = process.mainModule.require('electron'); const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.isVisible()); w.minimize(); return true; })()`);
                await sleep(3000);
                const st = await n.eval(`(() => { const {BrowserWindow} = process.mainModule.require('electron'); return BrowserWindow.getAllWindows().map((w) => ({min: w.isMinimized(), vis: w.isVisible(), focus: w.isFocused()})); })()`);
                return {call: r, state: st.value};
            });
            await sleep(20000);
            await window('bg-quiet');
            await window('bg-traffic', {traffic: true});
            out.restore = await forAll(apps, async (a) => {
                const n = await a.inspector();
                await n.eval(`(() => { const {BrowserWindow} = process.mainModule.require('electron'); const w = BrowserWindow.getAllWindows()[0]; w.restore(); w.show(); w.focus(); return true; })()`);
                await sleep(4000);
                const st = await n.eval(`(() => { const {BrowserWindow} = process.mainModule.require('electron'); const w = BrowserWindow.getAllWindows()[0]; return {min: w.isMinimized(), vis: w.isVisible()}; })()`);
                return {state: st.value, page: (await new Ops(a, server).visibility()).server};
            });
        }
        out.routing = apps.map((a) => a.routingViolations());
        out.end = apps.map((a) => ({variant: a.variant, ...procSummary(a)}));
    } catch (e) {
        out.error = String(e.message).slice(0, 300);
    }
    for (const a of apps) {
        a.smp.stop();
    }
    // Compact whole-session series (10 s grid) so drifts and steps can be examined afterwards.
    out.series = apps.map((a) => ({variant: a.variant, readyMs: Math.round(a.ready.composerUsable), t0: Math.round(a.t0), points: a.smp.timeline.filter((e) => e.pss !== undefined).map((e) => [Math.round((e.t - a.t0) / 1000), Math.round(e.pss / 1024), Math.round(e.uss / 1024), e.cpuTicks, e.n])}));
    out.quit = await forAll(apps, (a) => quit(a));
    out.valid = !out.error && !out.routing?.some((r) => r.length);
    record(phase, scenario, out);
    return out;
}

// ---- 4. dropdown lifecycle ----------------------------------------------------
export async function dropdown({phase, variantNames, fixture = 'busy', sessions = 2}) {
    const server = FIXTURES[fixture].servers[0];
    const have = done(phase, 'dropdown');
    await ensureWarm(fixture, variantNames);
    for (let sidx = 0; sidx < sessions; sidx++) {
        for (const v of variantNames) {
            const key = `${fixture}/${v}/${sidx}`;
            if (have.has(key)) {
                continue;
            }
            const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`dropdown-${v}`));
            // A finished download, so the downloads button is present.
            const dl = path.join(dir, 'bench-download.txt');
            fs.writeFileSync(dl, 'benchmark download\n'.repeat(200));
            writeJSON(path.join(dir, 'config/app/downloads.json'), {'bench-download.txt': {type: 'file', filename: 'bench-download.txt', state: 'completed', progress: 100, location: dl, mimeType: 'text/plain', addedAt: Date.now() - 60000, receivedBytes: 3800, totalBytes: 3800}});
            const app = await launch({variant: v, runDir: dir});
            const out = {key, variant: v, session: sidx, server: {}, downloads: {}};
            const cdp = await app.connect();
            const snap = async () => {
                const s = procSummary(app);
                const t = (await cdp.targets()).filter((x) => x.type === 'page').map((x) => x.url.replace('mattermost-desktop://renderer/', '').replace(/^http.*$/, 'server'));
                return {n: s.n, renderers: s.renderers, pssMiB: s.pssMiB, ussMiB: s.ussMiB, pages: t.sort()};
            };
            try {
                await waitReady(app, server);
                await sleep(30000);
                out.unopened = await snap();
                // --- server dropdown
                const sd = out.server;
                sd.firstOpen = await openServerDropdown(app, {dwellMs: 150});
                sd.contents = await cdp.value('renderer/dropdown.html', `({buttons: [...document.querySelectorAll('.ServerDropdown__button')].map((b) => b.innerText.trim().split('\\n')[0]), focus: document.hasFocus(), active: document.activeElement?.className || ''})`);
                // Keyboard: arrow keys move focus inside the dropdown, Escape closes it.
                await cdp.key('renderer/dropdown.html', 'ArrowDown', {code: 'ArrowDown', vk: 40});
                await sleep(150);
                sd.afterArrow = await cdp.value('renderer/dropdown.html', `document.activeElement?.className || ''`);
                sd.open = await snap();
                await cdp.key('renderer/dropdown.html', 'Escape', {code: 'Escape', vk: 27});
                await sleep(400);
                sd.closedByEscape = await cdp.value(SHELL, `!document.querySelector('.ServerDropdownButton.isMenuOpen, .ServerDropdownButton--open')`);
                await closeServerDropdown(app);
                const closedAt = now();
                await sleep(5000);
                sd.reopenWithin = await openServerDropdown(app);
                await closeServerDropdown(app);
                const closed2 = now();
                await sleep(55000 - 0);
                sd.at55s = await snap();
                await sleep(15000);
                sd.at70s = await snap();
                sd.reopenAfterExpiry = await openServerDropdown(app);
                sd.afterExpiryNoDwell = sd.reopenAfterExpiry;
                sd.contentsAfterExpiry = await cdp.value('renderer/dropdown.html', `({buttons: [...document.querySelectorAll('.ServerDropdown__button')].map((b) => b.innerText.trim().split('\\n')[0]), focus: document.hasFocus()})`);
                await closeServerDropdown(app);
                // Repeated cycles, then expiry: retained memory.
                sd.cycles = [];
                for (let i = 0; i < 20; i++) {
                    sd.cycles.push(Math.round((await openServerDropdown(app)).ms));
                    await closeServerDropdown(app);
                    await sleep(200);
                }
                await sleep(75000);
                sd.afterCycles = await snap();
                // Pointer rests on the button without pressing: is anything created, and is it freed again?
                {
                    const pos = await cdp.value(SHELL, `(() => { const r = document.querySelector('.ServerDropdownButton').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
                    const s = await cdp.sessionFor(SHELL);
                    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: pos.x, y: pos.y}, s);
                    await sleep(2000);
                    sd.hoverOnly = await snap();
                    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 640, y: 400}, s);
                    await sleep(20000);
                    sd.hoverOnlyAfter20s = await snap();
                    // And once more with the usual approach, for a second "cold" sample with dwell.
                    sd.coldOpenDwell150 = await openServerDropdown(app, {dwellMs: 150});
                    await closeServerDropdown(app);
                }
                // --- downloads dropdown and its item menu
                const dd = out.downloads;
                dd.button = await cdp.value(SHELL, `!!document.querySelector('.DownloadsDropdownButton')`);
                if (dd.button) {
                    const openDl = async (dwellMs = 0) => {
                        const pos = await cdp.value(SHELL, `(() => { const r = document.querySelector('.DownloadsDropdownButton').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
                        const sh2 = await cdp.sessionFor(SHELL);
                        await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 640, y: 400}, sh2);
                        await sleep(100);
                        if (dwellMs) {
                            await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: pos.x, y: pos.y}, sh2);
                            await sleep(dwellMs);
                        }
                        const t0 = now();
                        await cdp.click(SHELL, pos.x, pos.y);
                        const r = await cdp.waitFor('renderer/downloadsDropdown.html', `innerWidth > 50 && innerHeight > 20 && document.querySelectorAll('.DownloadsDropdown__File').length > 0`, {timeoutMs: 15000, pollMs: 10});
                        return {ms: r.t - t0, ok: !r.timeout};
                    };
                    dd.firstOpen = await openDl(150);
                    dd.contents = await cdp.value('renderer/downloadsDropdown.html', `({files: [...document.querySelectorAll('.DownloadsDropdown__File__Body__Details__Filename')].map((x) => x.innerText), focus: document.hasFocus()})`);
                    dd.open = await snap();
                    // Item menu (three-dot button inside the dropdown): hover the row, then click the button.
                    const DD = 'renderer/downloadsDropdown.html';
                    const MENU = 'renderer/downloadsDropdownMenu.html';
                    const menuShown = `innerWidth > 20 && innerHeight > 20 && document.body.innerText.trim().length > 0`;
                    const row = await cdp.value(DD, `(() => { const r = document.querySelector('.DownloadsDropdown__File').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 3), y: Math.round(r.top + r.height / 2)}; })()`);
                    const ddSession = await cdp.sessionFor(DD);
                    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: row.x, y: row.y}, ddSession);
                    await sleep(200);
                    const mpos = await cdp.value(DD, `(() => { const b = document.querySelector('.DownloadsDropdown__File__Body__ThreeDotButton'); if (!b) return null; const r = b.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), cls: b.className}; })()`);
                    if (mpos) {
                        let t0 = now();
                        await cdp.click(DD, mpos.x, mpos.y);
                        let r = await cdp.waitFor(MENU, menuShown, {timeoutMs: 3000, pollMs: 10});
                        dd.menuVia = 'pointer';
                        if (r.timeout) {
                            // Fall back to activating the control directly.
                            t0 = now();
                            await cdp.eval(DD, `document.querySelector('.DownloadsDropdown__File__Body__ThreeDotButton').click()`);
                            r = await cdp.waitFor(MENU, menuShown, {timeoutMs: 8000, pollMs: 10});
                            dd.menuVia = 'activate';
                        }
                        dd.menuFirstOpen = {ms: r.t - t0, ok: !r.timeout};
                        dd.menuContents = await cdp.value(MENU, `document.body.innerText.trim().split('\\n').slice(0, 6)`);
                        dd.menuOpen = await snap();
                    }
                    await cdp.eval(SHELL, `(window.desktop.closeDownloadsDropdownMenu(), window.desktop.closeDownloadsDropdown())`);
                    await sleep(5000);
                    dd.reopenWithin = await openDl();
                    await cdp.eval(SHELL, `window.desktop.closeDownloadsDropdown()`);
                    await sleep(55000);
                    dd.at55s = await snap();
                    await sleep(15000);
                    dd.at70s = await snap();
                    dd.reopenAfterExpiry = await openDl();
                    await cdp.eval(SHELL, `window.desktop.closeDownloadsDropdown()`);
                    await sleep(75000);
                }
                out.final = await snap();
                out.routing = app.routingViolations();
            } catch (e) {
                out.error = String(e.message).slice(0, 300);
            }
            out.quit = await quit(app);
            out.valid = !out.error;
            record(phase, 'dropdown', out);
            log('dropdown', key, out.error || `first=${Math.round(out.server.firstOpen?.ms)}ms within=${Math.round(out.server.reopenWithin?.ms)}ms expired=${Math.round(out.server.reopenAfterExpiry?.ms)}ms renderers ${out.unopened?.renderers}->${out.server.open?.renderers}->${out.server.at70s?.renderers}`);
        }
    }
}

// ---- 6. soak ------------------------------------------------------------------
export async function soak({phase, variantNames, fixture = 'busy', segments = 8, segmentS = 810, quietS = 90, run = 0, forkVariants = []}) {
    const server = FIXTURES[fixture].servers[0];
    const key = `${fixture}/${run}`;
    if (done(phase, 'soak').has(key)) {
        return;
    }
    await ensureWarm(fixture, variantNames);
    await restoreAll(fixture);
    const apps = [];
    for (let i = 0; i < variantNames.length; i++) {
        const v = variantNames[i];
        const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`soak-${v}`));
        const app = await launch({variant: v, runDir: dir, slot: i});
        app.ready = await waitReady(app, server);
        app.smp = app.sampler({cpuMs: 2000, memMs: 15000}).start();
        app.ops = await new Ops(app, server).init();
        app.lat = {switch: [], send: [], thread: [], scroll: [], quick: []};
        app.errors = [];
        app.cycles = 0;
        apps.push(app);
        await sleep(2000);
    }
    const out = {key, run, variants: variantNames, checkpoints: [], startedAt: new Date().toISOString(), loadavg0: loadavg()};
    const pageStats = (a) => a.cdp.value(serverTarget(server), `(async () => { const t = performance.now(); await new Promise((r) => setTimeout(r, 100)); return {lagMs: performance.now() - t - 100, heapMiB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null, dom: document.getElementsByTagName('*').length, posts: document.querySelectorAll('[id^="post_"]').length}; })()`);
    const checkpoint = async (label, seg) => {
        const tA = now();
        await sleep(quietS * 1000);
        const tB = now();
        const stats = await forAll(apps, pageStats);
        out.checkpoints.push({label, seg, t: tB, perVariant: apps.map((a, i) => {
            const w = a.smp.window(tB - 30000, tB) || {};
            const s = procSummary(a);
            return {variant: a.variant, pssMiB: w.pssMiB, ussMiB: w.ussMiB, rssMiB: w.rssMiB, quietCpuPct: (a.smp.window(tA + 20000, tB) || {}).cpuPct, n: s.n, renderers: s.renderers, byRole: s.byRole, page: stats[i], cycles: a.cycles, errors: a.errors.length};
        }), hostBusy: hostCpuBusy(), loadavg: loadavg()});
        log('soak', key, label, apps.map((a, i) => `${a.variant}: pss=${out.checkpoints.at(-1).perVariant[i].pssMiB?.toFixed(0)} cyc=${a.cycles} err=${a.errors.length}`).join(' | '));
    };
    const cycle = async (a, c) => {
        const g = async (kind, fn) => {
            try {
                const r = await fn();
                if (typeof r === 'number') {
                    a.lat[kind].push({seg: a.seg, ms: Math.round(r)});
                }
            } catch (e) {
                a.errors.push({c, kind, msg: String(e.message).slice(0, 120)});
                // Recover to a known place so one failure does not cascade.
                try {
                    await a.ops.quickSwitch({name: server.home});
                } catch { /* next cycle retries */ }
            }
        };
        const t = SWITCH_TARGETS[c % SWITCH_TARGETS.length];
        await g('switch', () => a.ops.switchSidebar(t));
        await sleep(1500);
        await g('switch', () => a.ops.switchSidebar({name: server.home}));
        if (c % 2 === 0) {
            await sleep(500);
            await g('send', () => a.ops.send(`soak ${a.variant} ${run} ${c}`));
        }
        if (c % 5 === 0) {
            await g('quick', () => a.ops.quickSwitch({name: 'bc-003'}));
            await sleep(700);
            await g('thread', async () => (await a.ops.openThread(c)).ms);
            await g('quick', () => a.ops.quickSwitch({name: server.home}));
        }
        if (c % 10 === 5) {
            await g('quick', () => a.ops.quickSwitch({name: c % 20 === 5 ? 'bc-001' : 'bc-002'}));
            await sleep(700);
            await g('scroll', async () => (await a.ops.scrollHistory()).ms);
            await g('quick', () => a.ops.quickSwitch({name: server.home}));
        }
        a.cycles++;
    };
    try {
        hostCpuBusy();
        await checkpoint('start', 0);
        for (let seg = 1; seg <= segments; seg++) {
            const segEnd = now() + (segmentS * 1000);
            const traffic = mmfxAsync(server.container, trafficArgs(server, {duration: segmentS - 30, rate: 2, seed: 5000 + (run * 100) + seg, tag: `soak${run}s${seg}`}), server.user).catch((e) => ({error: e.message}));
            await Promise.all(apps.map(async (a) => {
                a.seg = seg;
                while (now() < segEnd - 25000) {
                    const c0 = now();
                    await cycle(a, a.cycles);
                    await sleep(Math.max(1000, 30000 - (now() - c0)));
                }
            }));
            await traffic;
            await sleep(Math.max(0, segEnd - now()));
            await checkpoint(`seg${seg}`, seg);
        }
        // Recovery: a long quiet period at the end.
        await sleep(600000 - (quietS * 1000));
        await checkpoint('recovery', segments + 1);
        out.sidebar = await forAll(apps, (a) => checkSidebar(a, server, a.ops, forkVariants.includes(a.variant) ? 15 : 9999));
        out.routing = apps.map((a) => a.routingViolations());
    } catch (e) {
        out.error = String(e.message).slice(0, 300);
    }
    out.perVariant = apps.map((a) => ({variant: a.variant, cycles: a.cycles, errors: a.errors.slice(0, 30), errorCount: a.errors.length, lat: a.lat, sendRetries: a.ops.sendRetries || 0, peakPssMiB: mib(a.smp.peak.pss), cpuS: a.smp.cpu.seconds(), timeline: a.smp.timeline.filter((e) => e.pss !== undefined).map((e) => ({t: Math.round(e.t), pss: mib(e.pss), uss: mib(e.uss), n: e.n}))}));
    for (const a of apps) {
        a.smp.stop();
    }
    out.quit = await forAll(apps, (a) => quit(a));
    out.endedAt = new Date().toISOString();
    out.valid = !out.error && !out.routing?.some((r) => r.length);
    record(phase, 'soak', out);
    return out;
}
