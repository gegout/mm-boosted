#!/usr/bin/env node
// Prints the report's tables (Markdown) from bench/results/<phase>.json, applying the frozen
// decision rule to every comparison.   node bench/tables.mjs [phase]   (default: final)
import fs from 'node:fs';
import path from 'node:path';
import {RESULTS} from './lib/util.mjs';

const phase = process.argv[2] || 'final';
const R = JSON.parse(fs.readFileSync(path.join(RESULTS, phase + '.json'), 'utf8'));
const LABEL = {upstream: 'Upstream', fork0: 'Starting fork', fork0b: 'Starting fork (copy)', final: 'Final'};
const variants = ['upstream', 'fork0', 'final'];
const f0 = (x) => (x === undefined || x === null || Number.isNaN(x) ? '–' : Math.round(x).toLocaleString('en-US'));
const f1 = (x) => (x === undefined || x === null || Number.isNaN(x) ? '–' : (Math.round(x * 10) / 10).toFixed(1));
const f2 = (x) => (x === undefined || x === null || Number.isNaN(x) ? '–' : (Math.round(x * 100) / 100).toFixed(2));
const sign = (x, f = f1) => (x > 0 ? '+' : x < 0 ? '−' : '') + f(Math.abs(x));
const pct = (c) => (c ? `${sign(c.relPct)}% (${sign(c.relCIPct[0])}% to ${sign(c.relCIPct[1])}%)` : '–');

// The frozen rule. `hi`/`lo` are the interval bounds in the metric's margin unit.
export function decide(est, lo, hi, margin) {
    if (hi < 0) {
        return 'improvement';
    }
    if (hi <= margin) {
        return 'no material regression';
    }
    if (lo > 0 && est > margin) {
        return 'regression';
    }
    return 'inconclusive';
}
const decideRel = (c, margin = 5) => (c ? decide(c.relPct, c.relCIPct[0], c.relCIPct[1], margin) : '–');

const out = [];
const p = (s = '') => out.push(s);
const table = (head, rows) => {
    p('| ' + head.join(' | ') + ' |');
    p('| ' + head.map(() => '---').join(' | ') + ' |');
    for (const r of rows) {
        p('| ' + r.join(' | ') + ' |');
    }
    p();
};
const cmpRows = (label, get, fmt, comps, margin, decider = decideRel) => comps.map((k) => {
    const c = get(k);
    return [label, k.replace('fork0b', 'copy').replace('fork0', 'starting fork'), c ? `${sign(c.diff ?? c.meanDiff, fmt)}` : '–', pct(c), c ? decider(c, margin) : '–', c ? String(c.n) : '–'];
});
const COMPS = ['fork0 vs upstream', 'final vs fork0', 'final vs upstream', 'fork0 vs fork0b'];

// ---- headline ---------------------------------------------------------------
p(`## Headline (${phase})`);
p();
const head = ['Metric', ...variants.map((v) => LABEL[v]), 'Final vs starting fork', 'Final vs upstream', 'Samples'];
const rows = [];
const su = R.startup?.conds;
if (su) {
    for (const cond of ['warm', 'cold']) {
        const st = su[cond].stats.usableMs;
        const c = su[cond].compare;
        rows.push([`Startup to usable composer, ${cond} profile (ms, median)`, ...variants.map((v) => f0(st[v]?.median)), pct(c['final vs fork0']?.usableMs), pct(c['final vs upstream']?.usableMs), `${st.final?.n ?? '–'} launches each`]);
    }
}
const q = R.quietAll || R.idle?.fg?.windows?.quiet;
if (q) {
    const cp = q.compare;
    rows.push(['Idle memory, quiet foreground (MiB PSS, mean of window medians)', ...variants.map((v) => f0(q.stats.pssMiB[v]?.mean)), pct(cp['final vs fork0']?.pssMiB), pct(cp['final vs upstream']?.pssMiB), `${q.n} ten-minute windows`]);
    const cc = (k) => (cp[k]?.cpuPct ? `${sign(cp[k].cpuPct.meanDiff, f2)} points (${sign(cp[k].cpuPct.ci?.[0] ?? cp[k].cpuPct.minDiff, f2)} to ${sign(cp[k].cpuPct.ci?.[1] ?? cp[k].cpuPct.maxDiff, f2)})` : '–');
    rows.push(['Idle CPU, quiet foreground (% of one core, mean)', ...variants.map((v) => f2(q.stats.cpuPct[v]?.mean)), cc('final vs fork0'), cc('final vs upstream'), `${q.n} ten-minute windows`]);
}
const i2 = R.interact2;
if (i2) {
    for (const [k, label] of [['switch', 'Revisit a channel'], ['send', 'Send a message'], ['thread', 'Reopen a thread']]) {
        const st = i2.stats[k];
        rows.push([`${label}, p95 (ms)`, ...variants.map((v) => f0(st[v]?.p95)), pct(i2.compare['final vs fork0']?.[k]?.p95), pct(i2.compare['final vs upstream']?.[k]?.p95), `${st.final?.n ?? '–'} operations in ${i2.sessions} sessions`]);
    }
}
table(head, rows);

// ---- decisions --------------------------------------------------------------
p('## Decisions under the frozen rule');
p();
const drows = [];
if (su) {
    for (const cond of ['warm', 'cold']) {
        drows.push(...cmpRows(`Startup, ${cond}`, (k) => su[cond].compare[k]?.usableMs, f0, COMPS, 5));
    }
}
if (q) {
    drows.push(...cmpRows('Idle PSS', (k) => q.compare[k]?.pssMiB, f1, COMPS, 5));
    if (q.compare['final vs fork0']?.totalMiB) {
        drows.push(...cmpRows('Idle PSS + graphics memory', (k) => q.compare[k]?.totalMiB, f1, COMPS, 5));
        drows.push(...cmpRows('Idle graphics memory', (k) => q.compare[k]?.drmMiB, f1, COMPS, 5));
    }
    for (const k of COMPS) {
        const c = q.compare[k]?.cpuPct;
        const lo = c?.ci?.[0] ?? c?.minDiff;
        const hi = c?.ci?.[1] ?? c?.maxDiff;
        drows.push(['Idle CPU', k.replace('fork0b', 'copy').replace('fork0', 'starting fork'), c ? `${sign(c.meanDiff, f2)} points` : '–', c ? `${sign(lo, f2)} to ${sign(hi, f2)} points` : '–', c ? decide(c.meanDiff, lo, hi, 0.25) : '–', c ? String(c.n) : '–']);
    }
}
if (i2) {
    for (const [k, label] of [['switch', 'Revisit p95'], ['send', 'Send p95'], ['thread', 'Thread reopen p95']]) {
        drows.push(...cmpRows(label, (kk) => i2.compare[kk]?.[k]?.p95, f0, COMPS, 5));
    }
}
table(['Metric', 'Comparison', 'Difference', 'Relative (95% interval)', 'Decision', 'n'], drows);

// ---- detail tables ----------------------------------------------------------
const all4 = ['upstream', 'fork0', 'fork0b', 'final'];
if (su) {
    p('## Startup detail');
    p();
    for (const cond of ['warm', 'cold']) {
        const s = su[cond].stats;
        const row = (label, m, f = f0) => [label, ...all4.map((v) => (s[m][v] ? `${f(s[m][v].median)} (${f(s[m][v].p25)}–${f(s[m][v].p75)})` : '–'))];
        p(`**${cond} profile**, median (interquartile range), ${s.usableMs.final?.n ?? s.usableMs.fork0?.n} launches per build, host ${f0(su[cond].hostBusy.median)}% busy, invalid launches repeated: ${R.startup.invalidRuns}`);
        p();
        table(['', ...all4.map((v) => LABEL[v])], [
            row('Shell window visible (ms)', 'windowMs'), row('Channel populated (ms)', 'channelMs'), row('Composer usable (ms)', 'usableMs'),
            row('First channel switch after start (ms)', 'firstSwitchMs'), row('First dropdown open after start, no pointer rest (ms)', 'firstDropdownMs'),
            row('PSS 5 s after usable (MiB)', 'pssAt5sMiB'), row('Peak PSS during startup (MiB)', 'peakPssMiB'), row('Processes 5 s after usable', 'processes'),
            row('CPU time to usable (s)', 'cpuToReadyS', f1), row('Received from server (kB)', 'netFromServerKB'), row('Disk read (MB)', 'diskReadMB', f1), row('Quit to exit (ms)', 'quitMs'),
        ]);
    }
}
if (R.idle?.fg) {
    p('## Idle detail (foreground, side by side)');
    p();
    for (const [name, w] of Object.entries(R.idle.fg.windows)) {
        const s = w.stats;
        p(`**${name}** window, ${w.n} sessions, host busy ${w.hostBusyPct.join(', ')}%${w.trafficPosts?.some(Boolean) ? `, incoming messages per window ${w.trafficPosts.join(', ')} (mentions ${w.trafficMentions?.join(', ')}, direct ${w.trafficDms?.join(', ')})` : ''}`);
        p();
        const row = (label, m, f = f1) => [label, ...all4.map((v) => (s[m]?.[v] ? `${f(s[m][v].mean)} (${s[m][v].values.map(f).join(', ')})` : '–'))];
        const rws = [row('CPU, % of one core', 'cpuPct', f2), row('PSS, MiB', 'pssMiB', f0), row('USS, MiB', 'ussMiB', f0), row('RSS, MiB', 'rssMiB', f0), row('Graphics memory, MiB', 'drmMiB', f0), row('Processes', 'processes', f0), row('PSS drift over the window, MiB', 'pssDriftMiB')];
        if (w.notifications) {
            rws.push(['Notifications raised', ...all4.map((v) => (w.notifications[v] || []).join(', '))]);
            rws.push(['Messages shown / sent to the open channel', ...all4.map((v) => (w.delivery[v] || []).map((x) => `${x?.homeShown}/${x?.homeSent}`).join(', '))]);
            rws.push(['Unread badge mismatches', ...all4.map((v) => (w.delivery[v] || []).map((x) => x?.badgeMismatch?.length ?? '–').join(', '))]);
        }
        table(['', ...all4.map((v) => LABEL[v])], rws);
    }
}
if (i2) {
    p('## Interaction detail (side by side)');
    p();
    p(`${i2.sessions} sessions, host ${f0(i2.hostBusyPct.median)}% busy, invalid sessions repeated: ${i2.invalidSessions}. Median / p95 in ms (operations).`);
    p();
    const kinds = [['switch', 'Revisit a channel'], ['send', 'Send a message'], ['thread', 'Reopen a thread'], ['firstVisit', 'First visit to a channel'], ['threadFirst', 'First open of a thread'], ['quick', 'Quick switcher to a channel']];
    table(['', ...all4.map((v) => LABEL[v])], kinds.map(([k, label]) => [label, ...all4.map((v) => (i2.stats[k]?.[v] ? `${f0(i2.stats[k][v].median)} / ${f0(i2.stats[k][v].p95)} (${i2.stats[k][v].n})` : '–'))]).concat([
        ['History scroll: older posts loaded (ms, median)', ...all4.map((v) => f0(i2.scroll[v]?.historyLoadMs.median))],
        ['History scroll: frames over 50 ms per scroll', ...all4.map((v) => f1(i2.scroll[v]?.historyLong50PerScroll))],
        ['Image channel scroll: loaded (ms, median)', ...all4.map((v) => f0(i2.scroll[v]?.imageLoadMs.median))],
        ['Image channel scroll: frames over 50 ms per scroll', ...all4.map((v) => f1(i2.scroll[v]?.imageLong50PerScroll))],
        ['PSS right after the workload (MiB, median)', ...all4.map((v) => f0(i2.memory[v]?.afterWorkPssMiB.median))],
        ['PSS about 10 s later, after three changes of N (MiB, median)', ...all4.map((v) => f0(i2.memory[v]?.afterLimitChangesPssMiB.median))],
        ['Peak PSS (MiB, median)', ...all4.map((v) => f0(i2.memory[v]?.peakPssMiB.median))],
        ['Failed operations', ...all4.map((v) => String(i2.errors[v] ?? '–'))],
    ]));
}
console.log(out.join('\n'));
