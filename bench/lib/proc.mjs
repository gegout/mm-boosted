// Process-tree discovery and sampling from /proc (PSS/USS/RSS, CPU time, I/O, GPU memory).
import fs from 'node:fs';
import {now} from './util.mjs';

const CLK_TCK = 100; // USER_HZ on Linux
const read = (f) => {
    try {
        return fs.readFileSync(f, 'utf8');
    } catch {
        return null;
    }
};

function parseStat(pid) {
    const s = read(`/proc/${pid}/stat`);
    if (!s) {
        return null;
    }
    const rp = s.lastIndexOf(')');
    const comm = s.slice(s.indexOf('(') + 1, rp);
    const f = s.slice(rp + 2).split(' ');
    return {
        pid,
        comm,
        ppid: Number(f[1]),
        sid: Number(f[3]),
        utime: Number(f[11]),
        stime: Number(f[12]),
        starttime: Number(f[19]),
    };
}

function cmdline(pid) {
    const c = read(`/proc/${pid}/cmdline`);
    return c === null ? null : c.split('\0').filter(Boolean);
}

export function roleOf(args) {
    if (!args) {
        return 'unknown';
    }
    const joined = args.join(' ');
    const type = /--type=([a-z-]+)/.exec(joined)?.[1];
    if (!type) {
        return /crashpad_handler/.test(args[0]) ? 'crashpad' : 'main';
    }
    if (type === 'utility') {
        const sub = /--utility-sub-type=([A-Za-z0-9_.]+)/.exec(joined)?.[1] || 'unknown';
        return 'utility:' + sub.replace(/\.mojom\./, '.').replace(/Service$/, '');
    }
    if (type === 'renderer') {
        return 'renderer';
    }
    return type;
}

// Every process that belongs to one launched app: descendants of the root pid, members of its
// session (catches reparented children), and anything whose command line carries the run marker.
export function listTree(rootPid, marker) {
    const all = new Map();
    for (const d of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(d)) {
            continue;
        }
        const st = parseStat(Number(d));
        if (st) {
            all.set(st.pid, st);
        }
    }
    const root = all.get(rootPid);
    const keep = new Set();
    const kids = new Map();
    for (const st of all.values()) {
        if (!kids.has(st.ppid)) {
            kids.set(st.ppid, []);
        }
        kids.get(st.ppid).push(st.pid);
    }
    const stack = root ? [rootPid] : [];
    while (stack.length) {
        const p = stack.pop();
        if (keep.has(p)) {
            continue;
        }
        keep.add(p);
        for (const k of kids.get(p) || []) {
            stack.push(k);
        }
    }
    for (const st of all.values()) {
        if (keep.has(st.pid)) {
            continue;
        }
        if (root && st.sid === root.sid && st.sid === rootPid) {
            keep.add(st.pid);
            continue;
        }
        if (marker) {
            const c = cmdline(st.pid);
            if (c && c.some((a) => a.includes(marker))) {
                keep.add(st.pid);
            }
        }
    }
    return [...keep].map((p) => all.get(p));
}

function rollup(pid) {
    const s = read(`/proc/${pid}/smaps_rollup`);
    if (!s) {
        return null;
    }
    const g = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] || 0);
    return {
        rss: g('Rss'),
        pss: g('Pss'),
        pssAnon: g('Pss_Anon'),
        pssFile: g('Pss_File'),
        pssShmem: g('Pss_Shmem'),
        uss: g('Private_Clean') + g('Private_Dirty'),
        swapPss: g('SwapPss'),
    };
}

function io(pid) {
    const s = read(`/proc/${pid}/io`);
    if (!s) {
        return null;
    }
    const g = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] || 0);
    return {rchar: g('rchar'), wchar: g('wchar'), readBytes: g('read_bytes'), writeBytes: g('write_bytes')};
}

// Graphics memory the i915/xe driver attributes to this process (resident, KiB), deduplicated by DRM client id.
function drmResident(pid) {
    let dir;
    try {
        dir = fs.readdirSync(`/proc/${pid}/fdinfo`);
    } catch {
        return null;
    }
    const clients = new Map();
    for (const fd of dir) {
        const s = read(`/proc/${pid}/fdinfo/${fd}`);
        if (!s || !s.includes('drm-client-id')) {
            continue;
        }
        const id = /drm-client-id:\s+(\d+)/.exec(s)?.[1];
        let kib = 0;
        for (const m of s.matchAll(/^drm-resident-[a-z0-9-]+:\s+(\d+)(?:\s+(KiB|MiB))?/gm)) {
            kib += Number(m[1]) * (m[2] === 'MiB' ? 1024 : m[2] === 'KiB' ? 1 : 1 / 1024);
        }
        clients.set(id, kib);
    }
    if (!clients.size) {
        return null;
    }
    return [...clients.values()].reduce((a, b) => a + b, 0);
}

// One full sample of an app's process tree. Memory figures are KiB.
export function sampleTree(rootPid, marker, {memory = true} = {}) {
    const t = now();
    const procs = [];
    let inaccessible = 0;
    for (const st of listTree(rootPid, marker)) {
        const args = cmdline(st.pid);
        const p = {
            pid: st.pid,
            ppid: st.ppid,
            start: st.starttime,
            // Only the launched pid is the main process; anything else without a Chromium
            // --type (short-lived helpers the app spawns) is reported under its own name.
            role: roleOf(args) === 'main' && st.pid !== rootPid ? 'helper:' + st.comm : roleOf(args),
            clientId: Number(/--renderer-client-id=(\d+)/.exec((args || []).join(' '))?.[1] || 0) || undefined,
            cpuTicks: st.utime + st.stime,
        };
        if (memory) {
            const r = rollup(st.pid);
            if (r) {
                Object.assign(p, r);
            } else {
                inaccessible++;
                p.noMem = true;
            }
            const i = io(st.pid);
            if (i) {
                p.io = i;
            }
            if (p.role === 'gpu-process' || p.role === 'main') {
                const d = drmResident(st.pid);
                if (d !== null) {
                    p.drmKiB = d;
                }
            }
        }
        procs.push(p);
    }
    return {t, wall: Date.now(), procs, inaccessible};
}

export function totals(sample) {
    const out = {n: sample.procs.length, pss: 0, uss: 0, rss: 0, swapPss: 0, drm: 0, renderers: 0, byRole: {}};
    for (const p of sample.procs) {
        out.pss += p.pss || 0;
        out.uss += p.uss || 0;
        out.rss += p.rss || 0;
        out.swapPss += p.swapPss || 0;
        out.drm += p.drmKiB || 0;
        if (p.role === 'renderer') {
            out.renderers++;
        }
        const r = (out.byRole[p.role] ||= {n: 0, pss: 0, uss: 0, rss: 0});
        r.n++;
        r.pss += p.pss || 0;
        r.uss += p.uss || 0;
        r.rss += p.rss || 0;
    }
    return out;
}

// Accumulates CPU time across samples, including processes that appear and disappear
// between samples (their last observed ticks are kept).
export class CpuAccumulator {
    constructor() {
        this.last = new Map(); // key pid:start -> ticks
        this.total = 0;
        this.seen = 0;
        this.exited = 0;
        this.byRole = {};
    }

    update(sample) {
        const alive = new Set();
        for (const p of sample.procs) {
            const key = `${p.pid}:${p.start}`;
            alive.add(key);
            const prev = this.last.get(key);
            const base = prev === undefined ? 0 : prev.ticks;
            if (prev === undefined) {
                this.seen++;
            }
            // A process first seen mid-window contributes everything it has used so far only
            // if it started after the accumulator did; `primed` handles the first sample.
            const delta = this.primed || prev !== undefined ? p.cpuTicks - base : 0;
            this.total += delta;
            this.byRole[p.role] = (this.byRole[p.role] || 0) + delta;
            this.last.set(key, {ticks: p.cpuTicks, role: p.role});
        }
        for (const key of [...this.last.keys()]) {
            if (!alive.has(key)) {
                this.last.delete(key);
                this.exited++;
            }
        }
        this.primed = true;
        return this.total;
    }

    seconds() {
        return this.total / CLK_TCK;
    }
}

// Background sampler: CPU every `cpuMs`, memory every `memMs`. Keeps a compact timeline.
export class Sampler {
    constructor(rootPid, marker, {cpuMs = 1000, memMs = 5000} = {}) {
        this.rootPid = rootPid;
        this.marker = marker;
        this.cpuMs = cpuMs;
        this.memMs = memMs;
        this.cpu = new CpuAccumulator();
        this.timeline = [];
        this.peak = {pss: 0, uss: 0, rss: 0, n: 0};
        this.inaccessible = 0;
        this.lastMem = 0;
    }

    tick(forceMem = false) {
        const wantMem = forceMem || now() - this.lastMem >= this.memMs;
        const s = sampleTree(this.rootPid, this.marker, {memory: wantMem});
        const cpuTicks = this.cpu.update(s);
        const entry = {t: s.t, cpuTicks, n: s.procs.length};
        if (wantMem) {
            this.lastMem = s.t;
            const tot = totals(s);
            Object.assign(entry, {pss: tot.pss, uss: tot.uss, rss: tot.rss, drm: tot.drm, renderers: tot.renderers, swapPss: tot.swapPss});
            this.peak.pss = Math.max(this.peak.pss, tot.pss);
            this.peak.uss = Math.max(this.peak.uss, tot.uss);
            this.peak.rss = Math.max(this.peak.rss, tot.rss);
            this.peak.n = Math.max(this.peak.n, tot.n);
            this.inaccessible += s.inaccessible;
            this.lastFull = s;
            entry.cpuByRole = {...this.cpu.byRole};
        }
        this.timeline.push(entry);
        return entry;
    }

    start() {
        this.tick(true);
        this.timer = setInterval(() => this.tick(), this.cpuMs);
        return this;
    }

    stop() {
        clearInterval(this.timer);
        this.tick(true);
        return this;
    }

    // Summarise the window between two monotonic timestamps.
    window(t0, t1) {
        const w = this.timeline.filter((e) => e.t >= t0 && e.t <= t1);
        if (w.length < 2) {
            return null;
        }
        const mem = w.filter((e) => e.pss !== undefined);
        const first = w[0];
        const last = w[w.length - 1];
        const wallS = (last.t - first.t) / 1000;
        const med = (k) => {
            const a = mem.map((e) => e[k]).sort((x, y) => x - y);
            return a.length ? a[Math.floor(a.length / 2)] : null;
        };
        const cpuByRole = {};
        if (mem.length >= 2) {
            const a = mem[0];
            const b = mem[mem.length - 1];
            const span = (b.t - a.t) / 1000;
            for (const k of Object.keys(b.cpuByRole || {})) {
                cpuByRole[k] = Math.round(((((b.cpuByRole[k] || 0) - (a.cpuByRole?.[k] || 0)) / CLK_TCK) / span) * 10000) / 100;
            }
        }
        return {
            wallS,
            cpuByRolePct: cpuByRole,
            cpuPct: (((last.cpuTicks - first.cpuTicks) / CLK_TCK) / wallS) * 100,
            pssMiB: med('pss') / 1024,
            ussMiB: med('uss') / 1024,
            rssMiB: med('rss') / 1024,
            drmMiB: med('drm') / 1024,
            pssMaxMiB: Math.max(...mem.map((e) => e.pss)) / 1024,
            pssFirstMiB: mem.length ? mem[0].pss / 1024 : null,
            pssLastMiB: mem.length ? mem[mem.length - 1].pss / 1024 : null,
            procsMin: Math.min(...w.map((e) => e.n)),
            procsMax: Math.max(...w.map((e) => e.n)),
            renderers: med('renderers'),
            memSamples: mem.length,
            cpuSamples: w.length,
        };
    }
}

export {CLK_TCK};
