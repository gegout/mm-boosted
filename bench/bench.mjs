#!/usr/bin/env node
// mm-boosted benchmark harness: single entry point. See bench/README.md.
//
//   node bench/bench.mjs env                         record host, toolchain and build facts
//   node bench/bench.mjs fixture                     verify fixtures and print counts
//   node bench/bench.mjs run <scenario> [options]    startup | interact | interact2 | idle | idle-quiet | idle-solo | idle-bg | dropdown | soak | functional | two | smoke
//   node bench/bench.mjs suite <name> [options]      baseline | final | repeat (ordered, resumable)
//   node bench/bench.mjs profiles                    sign in the base profiles (once, after seeding)
//   node bench/bench.mjs report                      rebuild bench/results/*.json summaries
//
// Options: --phase P --variants a,b --fork a,b --reps N --sessions N --window S --quick
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RESULTS, REPO, sh, shTry, writeJSON, readJSON, loadavg, sleep} from './lib/util.mjs';
import {FIXTURES, variants, stopWeston, killStale, acquireLock} from './lib/app.mjs';
import * as S from './scenarios.mjs';
import {mmfx} from './lib/ops.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i === -1 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true);
};
const list = (name, def) => String(opt(name, def)).split(',').filter(Boolean);
const quick = !!opt('quick', false);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function env() {
    const v = variants();
    const out = {
        recordedAt: new Date().toISOString(),
        host: {
            kernel: sh('uname', ['-r']).trim(),
            os: shTry('lsb_release', ['-ds']).out.trim(),
            cpu: /Model name:\s+(.*)/.exec(sh('lscpu'))?.[1],
            logicalCpus: Number(sh('nproc').trim()),
            memTotalMiB: Math.round(Number(/MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024),
            memAvailableMiB: Math.round(Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024),
            swapTotalMiB: Math.round(Number(/SwapTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024),
            session: `${process.env.XDG_SESSION_TYPE} ${process.env.XDG_CURRENT_DESKTOP}`,
            governor: shTry('cat', ['/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor']).out.trim(),
            energyPref: shTry('cat', ['/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference']).out.trim(),
            onAC: shTry('sh', ['-c', 'cat /sys/class/power_supply/A*/online 2>/dev/null | head -1']).out.trim(),
            loadavg: loadavg(),
            mesa: /OpenGL ES 3\.2 (Mesa [\d.]+)/.exec(shTry('sh', ['-c', `grep -h "GL version" ${BENCH_HOME}/weston/*.log | head -1`]).out)?.[1] || null,
        },
        toolchain: {
            buildNode: shTry(path.join(process.env.HOME, '.local/opt/node-v24.16.0-linux-x64/bin/node'), ['-v']).out.trim(),
            harnessNode: process.version,
            gcc: shTry('/usr/bin/gcc', ['--version']).out.split('\n')[0],
            make: shTry('/usr/bin/make', ['--version']).out.split('\n')[0],
        },
        compositor: {bench: 'weston 14.0.2 headless backend, GL renderer (one instance per app)', desktop: shTry('gnome-shell', ['--version']).out.trim()},
        variants: {},
    };
    for (const [name, x] of Object.entries(v)) {
        const pkg = readJSON(path.join(x.root, 'package.json'), {});
        const epkg = readJSON(path.join(x.root, 'node_modules/electron/package.json'), {});
        const exe = path.join(x.root, 'release/linux-unpacked', x.exeName);
        const asar = path.join(x.root, 'release/linux-unpacked/resources/app.asar');
        out.variants[name] = {
            sha: x.sha, note: x.note, appVersion: pkg.version, electron: epkg.version,
            lockSha256: shTry('sha256sum', [path.join(x.root, 'package-lock.json')]).out.slice(0, 16),
            exeBytes: fs.existsSync(exe) ? fs.statSync(exe).size : null,
            asarBytes: fs.existsSync(asar) ? fs.statSync(asar).size : null,
            distBytes: Number(shTry('du', ['-sb', path.join(x.root, 'dist')]).out.split('\t')[0]) || null,
            buildSeconds: x.buildSeconds || null,
        };
    }
    out.repo = {head: sh('git', ['-C', REPO, 'rev-parse', 'HEAD']).trim(), dirty: sh('git', ['-C', REPO, 'status', '--porcelain']).trim().split('\n').filter(Boolean).length};
    writeJSON(path.join(RESULTS, 'env.json'), out);
    console.log(JSON.stringify(out, null, 1));
}

function fixture() {
    const out = {};
    const manifest = readJSON(path.join(BENCH_HOME, 'fixture/busy/manifest.json'), null);
    const state = readJSON(path.join(BENCH_HOME, 'fixture/busy/state.json'), null);
    out.busy = {generated: manifest, unreadState: state, server: mmfx('mm-mock', ['counts'])};
    out.second = {server: mmfx('mm-mock2', ['counts'])};
    out.snapshots = S.SNAPSHOT;
    writeJSON(path.join(RESULTS, 'fixtures.json'), out);
    console.log(JSON.stringify(out.busy.server), JSON.stringify(out.second.server));
}

async function run(scenario, o = {}) {
    const phase = o.phase || opt('phase', 'dev');
    const variantNames = o.variants || list('variants', 'upstream,fork0');
    const forkVariants = o.fork || list('fork', variantNames.filter((v) => v !== 'upstream').join(','));
    const fx = o.fixture || opt('fixture', 'busy');
    switch (scenario) {
    case 'startup':
        return S.startup({phase, variantNames, fixture: fx, reps: Number(o.reps || opt('reps', quick ? 2 : 10))});
    case 'interact':
        return S.interact({phase, variantNames, fixture: fx, sessions: Number(o.sessions || opt('sessions', quick ? 1 : 4)), forkVariants});
    case 'interact2':
        return S.interact2({phase, variantNames, fixture: fx, sessions: Number(o.sessions || opt('sessions', quick ? 1 : 8)), forkVariants});
    case 'idle':
    case 'idle-bg': {
        const n = Number(o.sessions || opt('sessions', quick ? 1 : 3));
        for (let i = 0; i < n; i++) {
            await S.idleSession({phase, variantNames, fixture: fx, session: i, kind: scenario === 'idle' ? 'fg' : 'bg', windowS: Number(o.window || opt('window', quick ? 60 : 600)), settleS: quick ? 20 : 120});
        }
        return null;
    }
    case 'idle-solo': {
        // One app alone on the machine's compositor and no other instance running: absolute values.
        const n = Number(o.sessions || opt('sessions', 1));
        for (let i = 0; i < n; i++) {
            for (const v of variantNames) {
                await S.idleSession({phase, variantNames: [v], fixture: fx, session: `${v}-${i}`, kind: 'fg', quietOnly: true, scenario: 'idle-solo', windowS: Number(o.window || opt('window', quick ? 60 : 600)), settleS: quick ? 20 : 120});
            }
        }
        return null;
    }
    case 'idle-quiet': {
        const n = Number(o.sessions || opt('sessions', quick ? 1 : 3));
        for (let i = 0; i < n; i++) {
            await S.idleSession({phase, variantNames, fixture: fx, session: i, kind: 'fg', quietOnly: true, scenario: 'idle-quiet', windowS: Number(o.window || opt('window', quick ? 60 : 600)), settleS: quick ? 20 : 120});
        }
        return null;
    }
    case 'soak':
        return S.soak({phase, variantNames, fixture: fx, run: Number(o.run || opt('run', 0)), forkVariants, ...(quick ? {segments: 2, segmentS: 120, quietS: 30} : {})});
    // Rewritten for the three-window application: one build at a time, signed in through the
    // login page, against the mock server with the model stub (bench/e2e/scenarios.mjs).
    case 'functional':
    case 'dropdown':
    case 'two': {
        const E = await import('./e2e/scenarios.mjs');
        const result = await E[scenario]({label: String(opt('label', 'dev')), variant: String(opt('variant', 'dev'))});
        if (result.failed) {
            process.exitCode = 1;
        }
        return result;
    }
    case 'smoke': {
        const F = await import('./functional.mjs');
        return F.smoke({phase, variantNames, fixture: fx, desktopVariants: o.desktopVariants || (opt('desktop', '') ? list('desktop', '') : null)});
    }
    default:
        throw new Error('unknown scenario ' + scenario);
    }
}

// Ordered suites. Each step is resumable; rerunning a suite continues where it stopped.
// They compare builds of the application as it was before the three-window redesign. The
// scenarios functional, dropdown and two no longer take part: they were rewritten for the
// current application and run one build at a time (`run functional --variant <name>`).
const SUITES = {
    // Upstream vs the frozen starting fork. `fork0b` is the same build as `fork0` under a second
    // name: the baseline measured against itself, under the same conditions, to size the noise.
    // Latency-sensitive scenarios run first, the long idle and soak runs last.
    baseline: async () => {
        const aa = {phase: 'baseline', variants: ['upstream', 'fork0', 'fork0b'], fork: ['fork0', 'fork0b']};
        const ab = {phase: 'baseline', variants: ['upstream', 'fork0'], fork: ['fork0']};
        await run('startup', aa);
        await run('interact', aa);
        await run('idle', aa);
        await run('idle-bg', aa);
        await run('soak', aa);
    },
    // The combined run: upstream, the frozen starting fork, an independent copy of it (the
    // baseline against itself) and the final candidate, all under the same conditions. Every
    // variant runs from its own copy of the binaries, so no two running apps share an executable.
    final: async () => {
        const phase = opt('phase', 'final');
        const all4 = {phase, variants: list('variants', 'upstream,fork0,fork0b,final'), fork: list('fork', 'fork0,fork0b,final')};
        const three = {phase, variants: all4.variants.filter((v) => v !== 'fork0b'), fork: all4.fork.filter((v) => v !== 'fork0b')};
        await run('idle', all4);
        await run('soak', all4);
        await run('idle-bg', all4);
        await run('startup', {...all4, reps: 30});
        await run('interact2', {...all4, sessions: 10});
        await run('idle-solo', three);
        await run('smoke', {...three, desktopVariants: ['final']});
    },
    // Independent repeat of the headline runs and the soak, from clean fixture snapshots.
    repeat: async () => {
        const phase = opt('phase', 'repeat');
        const all4 = {phase, variants: list('variants', 'upstream,fork0,fork0b,final'), fork: list('fork', 'fork0,fork0b,final')};
        await run('startup', {...all4, reps: 10});
        await run('interact2', {...all4, sessions: 4});
        await run('idle-quiet', all4);
        await run('soak', all4);
    },
};

const main = async () => {
    if (['run', 'suite', 'profiles'].includes(cmd) && !opt('parallel', false)) {
        if (!acquireLock()) {
            throw new Error('another harness run is active (see harness.lock); pass --parallel only for an instrumented side run');
        }
        const stale = killStale();
        if (stale.length) {
            log('stopped', stale.length, 'leftover harness processes');
            await sleep(1500);
        }
    }
    if (cmd === 'env') {
        await env();
    } else if (cmd === 'fixture') {
        fixture();
    } else if (cmd === 'profiles') {
        // Sign-in base profiles (needs the fixtures seeded). Take server snapshots afterwards.
        const {createBaseProfile} = await import('./lib/session.mjs');
        for (const f of list('fixtures', 'busy,light,two')) {
            for (const mode of list('modes', 'packaged,unpackaged-inspect')) {
                console.log(f, mode, JSON.stringify(await createBaseProfile(f, {mode})));
            }
        }
    } else if (cmd === 'run') {
        await run(args[1]);
    } else if (cmd === 'suite') {
        await SUITES[args[1]]();
    } else if (cmd === 'report') {
        const R = await import('./report.mjs');
        await R.summarize();
    } else {
        console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).join('\n'));
    }
};
main().then(() => {
    log('done', cmd, args[1] || '');
    process.exit(0);
}).catch((e) => {
    console.error('FAILED', e);
    process.exit(1);
});
