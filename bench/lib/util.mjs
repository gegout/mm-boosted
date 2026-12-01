// Shared helpers for the mm-boosted benchmark harness. No dependencies beyond Node 24.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BENCH_HOME = process.env.BENCH_HOME || path.join(os.homedir(), '.local/share/mm-boosted-bench');
export const RAW = path.join(BENCH_HOME, 'raw');
export const RESULTS = path.join(REPO, 'bench', 'results');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => performance.now(); // monotonic, ms

export function sh(cmd, args = [], opts = {}) {
    return execFileSync(cmd, args, {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts});
}
export function shTry(cmd, args = [], opts = {}) {
    const r = spawnSync(cmd, args, {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts});
    return {code: r.status, out: r.stdout || '', err: r.stderr || ''};
}

export function readJSON(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return fallback;
    }
}
export function writeJSON(file, data) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1));
    fs.renameSync(file + '.tmp', file);
}
export function appendLine(file, obj) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}
export function readLines(file) {
    try {
        return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
        return [];
    }
}

export function loadavg() {
    return fs.readFileSync('/proc/loadavg', 'utf8').trim().split(' ').slice(0, 3).map(Number);
}

// Aggregate host CPU busy fraction since the previous call (all cores, 1.0 = every core busy).
let lastHostCpu;
export function hostCpuBusy() {
    const f = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
    const idle = f[3] + f[4];
    const total = f.reduce((a, b) => a + b, 0);
    const prev = lastHostCpu;
    lastHostCpu = {idle, total};
    if (!prev || total === prev.total) {
        return null;
    }
    return 1 - ((idle - prev.idle) / (total - prev.total));
}

// Deterministic PRNG (mulberry32) so run order and workloads are reproducible from a seed.
export function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export function shuffle(arr, rand) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

// ---- statistics -----------------------------------------------------------
export const sum = (a) => a.reduce((x, y) => x + y, 0);
export const mean = (a) => (a.length ? sum(a) / a.length : NaN);
export function quantile(a, q) {
    if (!a.length) {
        return NaN;
    }
    const s = a.slice().sort((x, y) => x - y);
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + ((s[hi] - s[lo]) * (pos - lo));
}
export const median = (a) => quantile(a, 0.5);
export function sd(a) {
    if (a.length < 2) {
        return NaN;
    }
    const m = mean(a);
    return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
}
export function describe(a) {
    return {
        n: a.length,
        median: median(a),
        mean: mean(a),
        sd: sd(a),
        min: Math.min(...a),
        max: Math.max(...a),
        p25: quantile(a, 0.25),
        p75: quantile(a, 0.75),
        p95: quantile(a, 0.95),
    };
}

// Percentile bootstrap CI for a statistic of one sample.
export function bootstrapCI(a, stat = median, {iters = 4000, seed = 12345, level = 0.95} = {}) {
    const r = rng(seed);
    const out = [];
    for (let i = 0; i < iters; i++) {
        const s = new Array(a.length);
        for (let j = 0; j < a.length; j++) {
            s[j] = a[Math.floor(r() * a.length)];
        }
        out.push(stat(s));
    }
    return [quantile(out, (1 - level) / 2), quantile(out, 1 - ((1 - level) / 2))];
}

// Paired comparison b - a. Returns absolute and relative differences with a bootstrap CI over pairs.
export function pairedDiff(a, b, {stat = median, seed = 4242, iters = 4000} = {}) {
    const n = Math.min(a.length, b.length);
    const idx = [...Array(n).keys()];
    const d = idx.map((i) => b[i] - a[i]);
    const base = stat(a.slice(0, n));
    const est = stat(d);
    const r = rng(seed);
    const boots = [];
    const rel = [];
    for (let i = 0; i < iters; i++) {
        const pick = idx.map(() => Math.floor(r() * n));
        const dd = stat(pick.map((k) => d[k]));
        boots.push(dd);
        rel.push(dd / stat(pick.map((k) => a[k])));
    }
    return {
        n,
        base,
        diff: est,
        ci: [quantile(boots, 0.025), quantile(boots, 0.975)],
        rel: est / base,
        relCI: [quantile(rel, 0.025), quantile(rel, 0.975)],
    };
}

// Unpaired comparison of a statistic (default median) with a bootstrap CI. Used when
// observations are grouped by session rather than paired one to one.
export function unpairedDiff(a, b, {stat = median, seed = 777, iters = 4000} = {}) {
    const r = rng(seed);
    const res = (x) => x.map(() => x[Math.floor(r() * x.length)]);
    const boots = [];
    const rel = [];
    for (let i = 0; i < iters; i++) {
        const sa = stat(res(a));
        const sb = stat(res(b));
        boots.push(sb - sa);
        rel.push((sb - sa) / sa);
    }
    const base = stat(a);
    const diff = stat(b) - base;
    return {
        na: a.length,
        nb: b.length,
        base,
        diff,
        ci: [quantile(boots, 0.025), quantile(boots, 0.975)],
        rel: diff / base,
        relCI: [quantile(rel, 0.025), quantile(rel, 0.975)],
    };
}

// Cluster bootstrap: observations grouped by session; resample sessions, then pool.
export function clusterStatCI(groups, stat, {seed = 99, iters = 3000} = {}) {
    const r = rng(seed);
    const boots = [];
    for (let i = 0; i < iters; i++) {
        let pool = [];
        for (let g = 0; g < groups.length; g++) {
            pool = pool.concat(groups[Math.floor(r() * groups.length)]);
        }
        boots.push(stat(pool));
    }
    return [quantile(boots, 0.025), quantile(boots, 0.975)];
}
export function clusterDiff(groupsA, groupsB, stat, {seed = 31, iters = 3000} = {}) {
    const r = rng(seed);
    const pool = (gs) => {
        let p = [];
        for (let g = 0; g < gs.length; g++) {
            p = p.concat(gs[Math.floor(r() * gs.length)]);
        }
        return p;
    };
    const boots = [];
    const rel = [];
    for (let i = 0; i < iters; i++) {
        const sa = stat(pool(groupsA));
        const sb = stat(pool(groupsB));
        boots.push(sb - sa);
        rel.push((sb - sa) / sa);
    }
    const base = stat(groupsA.flat());
    const diff = stat(groupsB.flat()) - base;
    return {base, diff, ci: [quantile(boots, 0.025), quantile(boots, 0.975)], rel: diff / base, relCI: [quantile(rel, 0.025), quantile(rel, 0.975)]};
}

// Like clusterDiff, but the two variants ran in the same sessions: resample session indices once
// per iteration and use the same sessions for both, so shared session conditions cancel.
export function pairedClusterDiff(groupsA, groupsB, stat, {seed = 57, iters = 4000} = {}) {
    const n = Math.min(groupsA.length, groupsB.length);
    const r = rng(seed);
    const boots = [];
    const rel = [];
    for (let i = 0; i < iters; i++) {
        let pa = [];
        let pb = [];
        for (let g = 0; g < n; g++) {
            const k = Math.floor(r() * n);
            pa = pa.concat(groupsA[k]);
            pb = pb.concat(groupsB[k]);
        }
        const sa = stat(pa);
        const sb = stat(pb);
        boots.push(sb - sa);
        rel.push((sb - sa) / sa);
    }
    const base = stat(groupsA.slice(0, n).flat());
    const diff = stat(groupsB.slice(0, n).flat()) - base;
    return {n, base, diff, ci: [quantile(boots, 0.025), quantile(boots, 0.975)], rel: diff / base, relCI: [quantile(rel, 0.025), quantile(rel, 0.975)]};
}

// Least-squares slope of y over x.
export function slope(x, y) {
    const n = x.length;
    if (n < 2) {
        return NaN;
    }
    const mx = mean(x);
    const my = mean(y);
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
        num += (x[i] - mx) * (y[i] - my);
        den += (x[i] - mx) ** 2;
    }
    return num / den;
}

export const p95 = (a) => quantile(a, 0.95);
export const round = (x, d = 1) => (Number.isFinite(x) ? Math.round(x * (10 ** d)) / (10 ** d) : x);
