// Turns raw JSONL records into sanitised summaries (bench/results/<phase>.json) with sample
// counts, medians, spread and uncertainty for every comparison.
import fs from 'node:fs';
import path from 'node:path';
import {RAW, RESULTS, readLines, writeJSON, describe, median, mean, p95, pairedDiff, unpairedDiff, clusterDiff, pairedClusterDiff, clusterStatCI, bootstrapCI, slope, round} from './lib/util.mjs';

const valid = (phase, scenario) => readLines(path.join(RAW, phase, scenario + '.jsonl')).filter((l) => l.valid !== false);
const all = (phase, scenario) => readLines(path.join(RAW, phase, scenario + '.jsonl'));
const r1 = (x) => round(x, 1);
const r2 = (x) => round(x, 2);
const d = (a) => {
    const s = describe(a);
    return {n: s.n, median: r1(s.median), mean: r1(s.mean), sd: r1(s.sd), min: r1(s.min), max: r1(s.max), p25: r1(s.p25), p75: r1(s.p75), p95: r1(s.p95)};
};
const cmp = (c) => ({n: c.n, base: r2(c.base), diff: r2(c.diff), ci: c.ci.map(r2), relPct: r2(c.rel * 100), relCIPct: c.relCI.map((x) => r2(x * 100))});
// Comparisons always read "<later> vs <earlier>" in this order, so the direction is the same
// in every table: the starting fork against upstream, the final build against both, and the
// starting fork against its own independent copy (the baseline against itself).
const ORDER = ['upstream', 'fork0b', 'fork0', 'fork0-nofilter', 'cand', 'final'];
const rank = (v) => (ORDER.indexOf(v) === -1 ? ORDER.length : ORDER.indexOf(v));
const pairsOf = (unsorted) => {
    const variants = unsorted.slice().sort((x, y) => rank(x) - rank(y));
    const out = [];
    for (let i = 0; i < variants.length; i++) {
        for (let j = i + 1; j < variants.length; j++) {
            out.push([variants[i], variants[j]]);
        }
    }
    return out;
};

function startup(phase) {
    const rows = valid(phase, 'startup');
    if (!rows.length) {
        return null;
    }
    const variants = [...new Set(rows.map((r) => r.variant))];
    const conds = [...new Set(rows.map((r) => r.cond))];
    const metrics = {
        windowMs: (r) => r.ms.window,
        channelMs: (r) => r.ms.channel,
        usableMs: (r) => r.ms.composerUsable,
        firstSwitchMs: (r) => r.firstSwitchMs,
        firstDropdownMs: (r) => r.firstDropdownMs,
        pssAt5sMiB: (r) => r.at5s.pssMiB,
        ussAt5sMiB: (r) => r.at5s.ussMiB,
        rssAt5sMiB: (r) => r.at5s.rssMiB,
        peakPssMiB: (r) => r.peak.pssMiB,
        processes: (r) => r.at5s.n,
        renderers: (r) => r.at5s.renderers,
        cpuToReadyS: (r) => r.cpuToReadyS,
        netFromServerKB: (r) => (r.net ? r.net.fromServer / 1000 : null),
        diskReadMB: (r) => r.io.readBytes / 1e6,
        diskWriteMB: (r) => r.io.writeBytes / 1e6,
        quitMs: (r) => r.quit.mainExitMs,
    };
    const out = {invalidRuns: all(phase, 'startup').length - rows.length, conds: {}};
    for (const cond of conds) {
        const byV = {};
        for (const v of variants) {
            const rs = rows.filter((r) => r.cond === cond && r.variant === v).sort((a, b) => a.rep - b.rep);
            byV[v] = rs;
        }
        const o = {stats: {}, compare: {}, hostBusy: d(rows.filter((r) => r.cond === cond).map((r) => r.hostBusy * 100)), cleanQuits: rows.filter((r) => r.cond === cond && r.quit.clean).length};
        for (const [m, f] of Object.entries(metrics)) {
            o.stats[m] = {};
            for (const v of variants) {
                const a = byV[v].map(f).filter((x) => x !== null && x !== undefined);
                if (a.length) {
                    o.stats[m][v] = d(a);
                }
            }
            for (const [a, b] of pairsOf(variants)) {
                const reps = byV[a].map((r) => r.rep).filter((rep) => byV[b].some((x) => x.rep === rep));
                const xa = reps.map((rep) => f(byV[a].find((x) => x.rep === rep)));
                const xb = reps.map((rep) => f(byV[b].find((x) => x.rep === rep)));
                if (xa.length >= 3 && xa.every((x) => x !== null) && xb.every((x) => x !== null)) {
                    (o.compare[`${b} vs ${a}`] ||= {})[m] = cmp(pairedDiff(xa, xb));
                }
            }
        }
        o.byRole = Object.fromEntries(variants.map((v) => {
            const roles = {};
            for (const r of byV[v]) {
                for (const [role, x] of Object.entries(r.at5s.byRole)) {
                    (roles[role] ||= []).push(x);
                }
            }
            return [v, Object.fromEntries(Object.entries(roles).map(([role, xs]) => [role, {n: median(xs.map((x) => x.n)), pssMiB: r1(median(xs.map((x) => x.pssMiB)))}]))];
        }));
        out.conds[cond] = o;
    }
    return out;
}

function interact(phase) {
    const rows = valid(phase, 'interact');
    if (!rows.length) {
        return null;
    }
    const variants = [...new Set(rows.map((r) => r.variant))];
    const kinds = ['switch', 'send', 'thread', 'quick'];
    const out = {sessions: {}, invalidSessions: all(phase, 'interact').length - rows.length, stats: {}, compare: {}, scroll: {}, sidebar: {}, errors: {}, sendRetries: {}, endPss: {}};
    for (const v of variants) {
        const rs = rows.filter((r) => r.variant === v);
        out.sessions[v] = rs.length;
        out.errors[v] = rs.reduce((a, r) => a + r.errors.length, 0);
        out.sendRetries[v] = rs.reduce((a, r) => a + (r.sendRetries || 0), 0);
        out.endPss[v] = d(rs.map((r) => r.end.pssMiB));
        out.sidebar[v] = rs[rs.length - 1].sidebar;
        out.scroll[v] = {
            historyLoadMs: d(rs.flatMap((r) => r.scroll.map((s) => s.ms))),
            historyLong50PerScroll: r2(mean(rs.flatMap((r) => r.scroll.map((s) => s.frames.long50)))),
            historyMaxFrameMs: d(rs.flatMap((r) => r.scroll.map((s) => s.frames.max))),
            imageLoadMs: d(rs.flatMap((r) => r.scrollImg.map((s) => s.ms))),
            imageLong50PerScroll: r2(mean(rs.flatMap((r) => r.scrollImg.map((s) => s.frames.long50)))),
            imageMaxFrameMs: d(rs.flatMap((r) => r.scrollImg.map((s) => s.frames.max))),
        };
    }
    for (const k of kinds) {
        out.stats[k] = {};
        for (const v of variants) {
            const groups = rows.filter((r) => r.variant === v).map((r) => r[k]);
            const flat = groups.flat();
            if (!flat.length) {
                continue;
            }
            out.stats[k][v] = {...d(flat), sessions: groups.length, p95CI: clusterStatCI(groups, p95).map(r1), medianCI: clusterStatCI(groups, median).map(r1)};
        }
        for (const [a, b] of pairsOf(variants)) {
            const ga = rows.filter((r) => r.variant === a).map((r) => r[k]);
            const gb = rows.filter((r) => r.variant === b).map((r) => r[k]);
            if (ga.flat().length && gb.flat().length) {
                (out.compare[`${b} vs ${a}`] ||= {})[k] = {p95: cmp({n: gb.flat().length, ...clusterDiff(ga, gb, p95)}), median: cmp({n: gb.flat().length, ...clusterDiff(ga, gb, median)})};
            }
        }
    }
    return out;
}

function interact2(phase) {
    const rows = valid(phase, 'interact2');
    if (!rows.length) {
        return null;
    }
    const variants = [...new Set(rows.flatMap((r) => Object.keys(r.perVariant)))];
    const kinds = ['switch', 'send', 'thread', 'firstVisit', 'threadFirst', 'quick'];
    const out = {sessions: rows.length, invalidSessions: all(phase, 'interact2').length - rows.length, hostBusyPct: d(rows.map((r) => r.hostBusy * 100)), stats: {}, compare: {}, scroll: {}, memory: {}, sidebar: {}, errors: {}, sendRetries: {}};
    const pv = (r, v) => r.perVariant[v];
    for (const v of variants) {
        out.errors[v] = rows.reduce((a, r) => a + pv(r, v).errors.length, 0);
        out.sendRetries[v] = rows.reduce((a, r) => a + (pv(r, v).sendRetries || 0), 0);
        out.sidebar[v] = pv(rows[rows.length - 1], v).sidebar;
        out.scroll[v] = {
            historyLoadMs: d(rows.flatMap((r) => pv(r, v).scroll.map((x) => x.ms))),
            historyLong50PerScroll: r2(mean(rows.flatMap((r) => pv(r, v).scroll.map((x) => x.frames.long50)))),
            imageLoadMs: d(rows.flatMap((r) => pv(r, v).scrollImg.map((x) => x.ms))),
            imageLong50PerScroll: r2(mean(rows.flatMap((r) => pv(r, v).scrollImg.map((x) => x.frames.long50)))),
        };
        const aw = rows.map((r) => pv(r, v).afterWork.pssMiB);
        const al = rows.map((r) => pv(r, v).afterLimitChanges.pssMiB);
        out.memory[v] = {afterWorkPssMiB: d(aw), afterLimitChangesPssMiB: d(al), changeMiB: d(al.map((x, i) => x - aw[i])), peakPssMiB: d(rows.map((r) => pv(r, v).peakPssMiB)), heapMiB: d(rows.map((r) => pv(r, v).page?.heapMiB).filter((x) => x !== null && x !== undefined)), renderers: median(rows.map((r) => pv(r, v).afterWork.renderers)), cpuS: d(rows.map((r) => pv(r, v).cpuS))};
    }
    for (const k of kinds) {
        out.stats[k] = {};
        for (const v of variants) {
            const groups = rows.map((r) => pv(r, v)[k]);
            const flat = groups.flat();
            if (flat.length) {
                out.stats[k][v] = {...d(flat), sessions: groups.length, p95CI: clusterStatCI(groups, p95).map(r1), medianCI: clusterStatCI(groups, median).map(r1), perSessionP95: groups.map((g) => r1(p95(g)))};
            }
        }
        for (const [a, b] of pairsOf(variants)) {
            const ga = rows.map((r) => pv(r, a)[k]);
            const gb = rows.map((r) => pv(r, b)[k]);
            if (ga.flat().length && gb.flat().length) {
                (out.compare[`${b} vs ${a}`] ||= {})[k] = {p95: cmp(pairedClusterDiff(ga, gb, p95)), median: cmp(pairedClusterDiff(ga, gb, median))};
            }
        }
    }
    for (const [a, b] of pairsOf(variants)) {
        const f = (v, key) => rows.map((r) => pv(r, v)[key].pssMiB);
        (out.compare[`${b} vs ${a}`] ||= {}).afterWorkPss = cmp(pairedDiff(f(a, 'afterWork'), f(b, 'afterWork')));
        out.compare[`${b} vs ${a}`].afterLimitChangesPss = cmp(pairedDiff(f(a, 'afterLimitChanges'), f(b, 'afterLimitChanges')));
    }
    return out;
}

function idle(phase, scenario = 'idle') {
    const rows = valid(phase, scenario);
    if (!rows.length) {
        return null;
    }
    const out = {};
    for (const kind of [...new Set(rows.map((r) => r.kind))]) {
        const rs = rows.filter((r) => r.kind === kind);
        const variants = rs[0].variants;
        const names = [...new Set(rs.flatMap((r) => r.windows.map((w) => w.name)))];
        const o = {sessions: rs.length, mode: rs[0].mode, windows: {}};
        for (const name of names) {
            const ws = rs.map((r) => r.windows.find((w) => w.name === name)).filter(Boolean);
            const w = {n: ws.length, hostBusyPct: ws.map((x) => r1(x.hostBusy * 100)), stats: {}, compare: {}, perWindow: {}, visibility: {}, delivery: {}, roles: {}, netFromServerKB: ws.map((x) => (x.net ? r1(x.net.fromServer / 1000) : null))};
            const get = (v, f) => ws.map((x) => f(x.perVariant.find((p) => p.variant === v)));
            for (const [m, f] of Object.entries({cpuPct: (p) => p.cpuPct, pssMiB: (p) => p.pssMiB, ussMiB: (p) => p.ussMiB, rssMiB: (p) => p.rssMiB, drmMiB: (p) => p.drmMiB, processes: (p) => p.procsMax, pssDriftMiB: (p) => p.pssLastMiB - p.pssFirstMiB, compositorCpuPct: (p) => p.compositorCpuPct})) {
                w.stats[m] = {};
                for (const v of variants) {
                    const a = get(v, f);
                    w.stats[m][v] = {n: a.length, mean: r2(mean(a)), median: r2(median(a)), min: r2(Math.min(...a)), max: r2(Math.max(...a)), values: a.map(r2)};
                }
                for (const [a, b] of pairsOf(variants)) {
                    const xa = get(a, f);
                    const xb = get(b, f);
                    const diffs = xa.map((x, i) => xb[i] - x);
                    const c = {n: diffs.length, meanDiff: r2(mean(diffs)), minDiff: r2(Math.min(...diffs)), maxDiff: r2(Math.max(...diffs)), relPct: r2((mean(diffs) / mean(xa)) * 100)};
                    if (diffs.length >= 3) {
                        const pd = pairedDiff(xa, xb, {stat: mean});
                        c.ci = pd.ci.map(r2);
                        c.relCIPct = pd.relCI.map((x) => r2(x * 100));
                    }
                    (w.compare[`${b} vs ${a}`] ||= {})[m] = c;
                }
            }
            for (const v of variants) {
                w.visibility[v] = get(v, (p) => `${p.visBefore}>${p.visAfter}`);
                w.roles[v] = ws[ws.length - 1].perVariant.find((p) => p.variant === v).roles;
                if (ws[0].traffic) {
                    w.delivery[v] = get(v, (p) => p.delivery);
                    (w.notifications ||= {})[v] = get(v, (p) => p.notifications);
                }
            }
            w.trafficPosts = ws.map((x) => x.trafficPosts);
            w.trafficMentions = ws.map((x) => x.trafficMentions);
            w.trafficDms = ws.map((x) => x.trafficDms);
            o.windows[name] = w;
        }
        o.minimize = rs.map((r) => r.minimize).filter(Boolean);
        o.restore = rs.map((r) => r.restore).filter(Boolean);
        o.cleanQuits = rs.map((r) => r.quit.map((q) => q.clean));
        out[kind] = o;
    }
    return out;
}

// Every quiet foreground window of a phase, whichever scenario produced it (the full idle
// sessions and the quiet-only sessions), as one paired sample.
function idleQuietAll(phase) {
    const ws = [];
    for (const scenario of ['idle', 'idle-quiet']) {
        for (const r of valid(phase, scenario)) {
            if (r.kind !== 'fg') {
                continue;
            }
            const w = r.windows.find((x) => x.name === 'quiet');
            if (w) {
                ws.push({...w, source: `${scenario}/${r.session}`, variants: r.variants});
            }
        }
    }
    if (!ws.length) {
        return null;
    }
    const variants = ws[0].variants;
    const out = {n: ws.length, sources: ws.map((w) => w.source), hostBusyPct: ws.map((x) => r1(x.hostBusy * 100)), stats: {}, compare: {}, below1pct: {}};
    const get = (v, f) => ws.map((x) => f(x.perVariant.find((p) => p.variant === v)));
    for (const [m, f] of Object.entries({cpuPct: (p) => p.cpuPct, pssMiB: (p) => p.pssMiB, ussMiB: (p) => p.ussMiB, rssMiB: (p) => p.rssMiB, drmMiB: (p) => p.drmMiB, processes: (p) => p.procsMax, totalMiB: (p) => p.pssMiB + p.drmMiB})) {
        out.stats[m] = {};
        for (const v of variants) {
            const a = get(v, f);
            out.stats[m][v] = {n: a.length, mean: r2(mean(a)), median: r2(median(a)), sd: r2(a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + ((y - mean(a)) ** 2), 0) / (a.length - 1)) : NaN), min: r2(Math.min(...a)), max: r2(Math.max(...a)), values: a.map(r2)};
        }
        for (const [a, b] of pairsOf(variants)) {
            const xa = get(a, f);
            const xb = get(b, f);
            const diffs = xa.map((x, i) => xb[i] - x);
            const c = {n: diffs.length, meanDiff: r2(mean(diffs)), minDiff: r2(Math.min(...diffs)), maxDiff: r2(Math.max(...diffs)), relPct: r2((mean(diffs) / mean(xa)) * 100)};
            if (diffs.length >= 3) {
                const pd = pairedDiff(xa, xb, {stat: mean});
                c.ci = pd.ci.map(r2);
                c.relCIPct = pd.relCI.map((x) => r2(x * 100));
            }
            (out.compare[`${b} vs ${a}`] ||= {})[m] = c;
        }
    }
    for (const v of variants) {
        const a = get(v, (p) => p.cpuPct);
        out.below1pct[v] = `${a.filter((x) => x < 1).length}/${a.length}`;
    }
    return out;
}

// One app alone, nothing else of the harness running: absolute idle values per variant.
function idleSolo(phase) {
    const rows = valid(phase, 'idle-solo');
    if (!rows.length) {
        return null;
    }
    const out = {};
    for (const r of rows) {
        const w = r.windows.find((x) => x.name === 'quiet');
        const p = w?.perVariant[0];
        if (!p) {
            continue;
        }
        (out[p.variant] ||= []).push({cpuPct: r2(p.cpuPct), pssMiB: r1(p.pssMiB), ussMiB: r1(p.ussMiB), rssMiB: r1(p.rssMiB), graphicsMiB: r1(p.drmMiB), processes: p.procsMax, renderers: p.renderers, cpuByRolePct: p.cpuByRolePct, hostBusyPct: r1(w.hostBusy * 100), visible: `${p.visBefore}>${p.visAfter}`});
    }
    return out;
}

function dropdown(phase) {
    const rows = valid(phase, 'dropdown');
    if (!rows.length) {
        return null;
    }
    const out = {};
    for (const v of [...new Set(rows.map((r) => r.variant))]) {
        const rs = rows.filter((r) => r.variant === v);
        const g = (f) => rs.map(f).filter((x) => x !== undefined && x !== null);
        out[v] = {
            sessions: rs.length,
            unopened: g((r) => r.unopened),
            server: {
                firstOpenMs: g((r) => r1(r.server.firstOpen?.ms)), reopenWithinMs: g((r) => r1(r.server.reopenWithin?.ms)), reopenAfterExpiryMs: g((r) => r1(r.server.reopenAfterExpiry?.ms)),
                coldOpenDwell150Ms: g((r) => r1(r.server.coldOpenDwell150?.ms)), hoverOnly: g((r) => r.server.hoverOnly), hoverOnlyAfter20s: g((r) => r.server.hoverOnlyAfter20s),
                cyclesMs: d(rs.flatMap((r) => r.server.cycles || [])),
                open: g((r) => r.server.open), at55s: g((r) => r.server.at55s), at70s: g((r) => r.server.at70s), afterCycles: g((r) => r.server.afterCycles),
                contents: g((r) => r.server.contents), afterArrow: g((r) => r.server.afterArrow), closedByEscape: g((r) => r.server.closedByEscape), contentsAfterExpiry: g((r) => r.server.contentsAfterExpiry),
            },
            downloads: {
                button: g((r) => r.downloads.button),
                firstOpenMs: g((r) => r1(r.downloads.firstOpen?.ms)), reopenWithinMs: g((r) => r1(r.downloads.reopenWithin?.ms)), reopenAfterExpiryMs: g((r) => r1(r.downloads.reopenAfterExpiry?.ms)),
                menuFirstOpenMs: g((r) => r1(r.downloads.menuFirstOpen?.ms)),
                open: g((r) => r.downloads.open), menuOpen: g((r) => r.downloads.menuOpen), at55s: g((r) => r.downloads.at55s), at70s: g((r) => r.downloads.at70s),
                contents: g((r) => r.downloads.contents), menuContents: g((r) => r.downloads.menuContents),
            },
            final: g((r) => r.final),
        };
    }
    return out;
}

function two(phase) {
    const rows = valid(phase, 'two');
    if (!rows.length) {
        return null;
    }
    const out = {};
    for (const kind of ['early', 'late']) {
        out[kind] = {};
        for (const v of [...new Set(rows.map((r) => r.variant))]) {
            const rs = rows.filter((r) => r.variant === v && r.kind === kind);
            if (!rs.length) {
                continue;
            }
            const m = (f) => r1(median(rs.map(f).filter((x) => x !== undefined && x !== null)));
            out[kind][v] = {
                n: rs.length, usableMs: m((r) => r.usableMs),
                atReady: {renderers: m((r) => r.atReady.renderers), pssMiB: m((r) => r.atReady.pssMiB), processes: m((r) => r.atReady.n), secondServerLoaded: rs.map((r) => r.atReady.loaded)},
                at30s: rs[0].at30s ? {renderers: m((r) => r.at30s.renderers), pssMiB: m((r) => r.at30s.pssMiB), secondServerLoaded: rs.map((r) => r.at30s.loaded)} : undefined,
                kBFromSecondServerAtUsable: rs[0].bytesFromBAtUsable === undefined ? undefined : m((r) => r.bytesFromBAtUsable / 1000),
                kBFromSecondServerBeforeSelect: m((r) => r.bytesFromBBeforeSelect / 1000),
                kBFromSecondServerAt30s: rs[0].bytesFromBAt30s === undefined ? undefined : m((r) => r.bytesFromBAt30s / 1000),
                firstSwitchToSecondMs: d(rs.map((r) => r.firstSwitchToBMs)), switchBackMs: d(rs.map((r) => r.switchBackToAMs)), secondSwitchMs: d(rs.map((r) => r.secondSwitchToBMs)),
                afterSwitch: {renderers: m((r) => r.afterB.renderers), pssMiB: m((r) => r.afterB.pssMiB)},
                end: {renderers: m((r) => r.end.renderers), pssMiB: m((r) => r.end.pssMiB)},
            };
        }
    }
    return out;
}

function functional(phase) {
    const rows = valid(phase, 'functional');
    if (!rows.length) {
        return null;
    }
    return Object.fromEntries(rows.map((r) => [r.variant, {checks: r.checks, failed: r.failed, notes: {menuItems: r.notes.menuItems, menuTop: r.notes.menuTop, settingsTabs: r.notes.settingsTabs, limitSaved: r.notes.limitSaved, sidebarAt7: r.notes.sidebarAt7, sidebarAt15: r.notes.sidebarAt15, hiddenUnread: r.notes.hiddenUnread, filterOffChannels: r.notes.filterOffChannels, minimize: r.notes.minimize, pageWhenMinimized: r.notes.pageWhenMinimized, restore: r.notes.restore, pageAfterRestore: r.notes.pageAfterRestore, restoreNote: r.notes.restoreNote, quitMs: r1(r.notes.quitMs), relaunchUsableMs: r1(r.notes.relaunchUsableMs), orphans: r.notes.orphans}}]));
}

function soak(phase) {
    const rows = valid(phase, 'soak');
    if (!rows.length) {
        return null;
    }
    return rows.map((r) => {
        const o = {run: r.run, startedAt: r.startedAt, endedAt: r.endedAt, variants: {}, hostBusyPct: r.checkpoints.map((c) => r1((c.hostBusy || 0) * 100))};
        for (const v of r.variants) {
            const cps = r.checkpoints.map((c) => ({label: c.label, seg: c.seg, t: c.t, ...c.perVariant.find((p) => p.variant === v)}));
            const warm = cps.filter((c) => c.seg >= 2 && c.label !== 'recovery'); // after warm-up
            const hours = warm.map((c) => (c.t - warm[0].t) / 3600000);
            const pv = r.perVariant.find((p) => p.variant === v);
            const early = cps.find((c) => c.seg === 2);
            const late = cps.find((c) => c.seg === Math.max(...cps.filter((c) => c.label !== 'recovery').map((c) => c.seg)));
            const rec = cps.find((c) => c.label === 'recovery');
            const lat = (kind) => {
                const e = pv.lat[kind].filter((x) => x.seg <= 2).map((x) => x.ms);
                const l = pv.lat[kind].filter((x) => x.seg >= 7).map((x) => x.ms);
                return {n: pv.lat[kind].length, earlyMedian: r1(median(e)), lateMedian: r1(median(l)), earlyP95: r1(p95(e)), lateP95: r1(p95(l)), all: d(pv.lat[kind].map((x) => x.ms))};
            };
            o.variants[v] = {
                cycles: pv.cycles, errors: pv.errorCount, sendRetries: pv.sendRetries, peakPssMiB: pv.peakPssMiB,
                checkpoints: cps.map((c) => ({label: c.label, pssMiB: r1(c.pssMiB), ussMiB: r1(c.ussMiB), processes: c.n, renderers: c.renderers, heapMiB: r1(c.page?.heapMiB), dom: c.page?.dom, lagMs: r1(c.page?.lagMs), quietCpuPct: r2(c.quietCpuPct), cycles: c.cycles})),
                pssSlopeMiBPerHour: r1(slope(hours, warm.map((c) => c.pssMiB))),
                ussSlopeMiBPerHour: r1(slope(hours, warm.map((c) => c.ussMiB))),
                heapSlopeMiBPerHour: r1(slope(hours, warm.map((c) => c.page?.heapMiB || 0))),
                earlyPssMiB: r1(early?.pssMiB), latePssMiB: r1(late?.pssMiB), lateMinusEarlyMiB: r1(late?.pssMiB - early?.pssMiB),
                recoveryPssMiB: r1(rec?.pssMiB), recoveryMinusLateMiB: r1(rec?.pssMiB - late?.pssMiB),
                renderersStable: new Set(cps.map((c) => c.renderers)).size === 1,
                latency: {switch: lat('switch'), send: lat('send'), thread: lat('thread'), scroll: lat('scroll'), quick: lat('quick')},
                cleanQuit: r.quit[r.variants.indexOf(v)]?.clean,
                sidebar: r.sidebar?.[r.variants.indexOf(v)],
            };
        }
        return o;
    });
}

function smoke(phase) {
    const rows = all(phase, 'smoke');
    return rows.length ? rows.map((r) => ({key: r.key, valid: r.valid, noDebugPort: r.noDebugPort, processes: r.at20s?.n, renderers: r.at20s?.renderers, pssMiB: r.at20s?.pssMiB, idleCpuPct: r2(r.idle60s?.cpuPct), idlePssMiB: r1(r.idle60s?.pssMiB), clientMarkedRead: r.clientMarkedRead, routing: r.routing, cleanExit: r.stop?.clean, error: r.error})) : null;
}

// Attribution side runs (never headline numbers): per-thread CPU with nothing attached, the
// instrumented idle profiles and the idle trace.
function attribution() {
    const dir = path.join(RAW, 'attrib');
    if (!fs.existsSync(dir)) {
        return;
    }
    const out = {threads: {}, profiles: {}, trace: {}};
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const name = f.replace(/\.json$/, '');
        if (j.threads) {
            out.threads[name] = {variant: j.variant, seconds: j.wallS, blurred: j.blurred, css: j.css, totalCpuPct: j.totalCpuPct, pssMiB: j.pssMiB, byProcess: j.byProc, topThreads: j.threads.slice(0, 10), memory: j.memory?.slice(0, 10)};
        } else if (j.renderers) {
            out.profiles[name] = {variant: j.variant, seconds: j.wallS, note: 'profiler attached: totals are inflated, use for relative main-thread work only', renderers: j.renderers.map((r) => ({page: r.url, mainThreadTaskPct: r.taskPct, scriptPct: r.scriptPct, layouts: r.metrics.LayoutCount, styleRecalcs: r.metrics.RecalcStyleCount, heapMiB: r.metrics.JSHeapUsedMiB, nodes: r.metrics.Nodes, network: r.net ? {requests: r.net.requests, wsReceived: r.net.wsRecv, wsSent: r.net.wsSent, bytes: r.net.bytes, urls: r.net.urls} : undefined}))};
        } else if (j.perThread) {
            out.trace[name] = {variant: j.variant, seconds: j.seconds, perThread: j.perThread, tasks: j.tasks.slice(0, 15), workInsideTasks: j.nested.slice(0, 15)};
        }
    }
    writeJSON(path.join(RESULTS, 'attribution.json'), out);
}

export async function summarize() {
    if (!fs.existsSync(RAW)) {
        return;
    }
    attribution();
    for (const phase of fs.readdirSync(RAW)) {
        if (phase === 'dev' || phase === 'attrib') {
            continue;
        }
        const out = {phase, generatedAt: new Date().toISOString(), startup: startup(phase), interact: interact(phase), interact2: interact2(phase), idle: idle(phase), idleQuiet: idle(phase, 'idle-quiet'), quietAll: idleQuietAll(phase), idleSolo: idleSolo(phase), dropdown: dropdown(phase), two: two(phase), functional: functional(phase), soak: soak(phase), smoke: smoke(phase)};
        for (const k of Object.keys(out)) {
            if (out[k] === null) {
                delete out[k];
            }
        }
        writeJSON(path.join(RESULTS, phase + '.json'), out);
        console.log('wrote', phase, Object.keys(out).filter((k) => !['phase', 'generatedAt'].includes(k)).join(','));
    }
}

export {startup, interact, interact2, idle, idleSolo, dropdown, two, functional, soak, smoke};
