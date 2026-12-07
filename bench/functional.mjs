// Functional and lifecycle checks, the two-server scenario, and the no-debugging-port smoke test.
import fs from 'node:fs';
import path from 'node:path';
import {BENCH_HOME, RAW, sleep, now, appendLine, readJSON, loadavg, hostCpuBusy} from './lib/util.mjs';
import {FIXTURES, cloneProfile, launch, goldenDir} from './lib/app.mjs';
import {waitReady, quit, serverTarget, SHELL, kindFor} from './lib/session.mjs';
import {Ops, mmfx, linkBytes, restoreServer} from './lib/ops.mjs';
import {sampleTree, totals} from './lib/proc.mjs';
import {done, ensureWarm, restoreAll, checkSidebar, SNAPSHOT} from './scenarios.mjs';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const runDir = (name) => path.join(BENCH_HOME, 'runs', name);
const record = (phase, scenario, obj) => appendLine(path.join(RAW, phase, scenario + '.jsonl'), {...obj, at: new Date().toISOString()});
const mib = (kib) => Math.round((kib / 1024) * 10) / 10;
const snap = (app) => {
    const t = totals(sampleTree(app.pid, app.marker));
    return {n: t.n, renderers: t.renderers, pssMiB: mib(t.pss), ussMiB: mib(t.uss)};
};

// Evaluate in the main process (unpackaged build with --inspect). `E` is the electron module.
const mainEval = async (app, body) => {
    const n = await app.inspector();
    return n.eval(`(async () => { const E = (typeof require === 'function' ? require : process.mainModule.require)('electron'); ${body} })()`);
};
const MENU_WALK = `const walk = (items, pfx) => items.flatMap((i) => [{path: pfx + (i.label || i.role || ''), id: i.id || null, role: i.role || null, enabled: i.enabled, visible: i.visible, acc: i.accelerator || null, click: typeof i.click === 'function'}].concat(i.submenu ? walk(i.submenu.items, pfx + (i.label || '') + ' > ') : []));`;
const clickMenu = (app, re) => mainEval(app, `${MENU_WALK} const find = (items) => { for (const i of items) { if (${re}.test((i.label || '').replace(/&/g, '')) && !i.submenu) return i; if (i.submenu) { const r = find(i.submenu.items); if (r) return r; } } return null; };
    const it = find(E.Menu.getApplicationMenu().items); if (!it) return 'not-found'; it.click(undefined, E.BrowserWindow.getAllWindows()[0], E.webContents.getFocusedWebContents()); return 'clicked:' + it.label;`);

export async function smoke({phase, variantNames, fixture = 'busy', displays = ['weston', 'desktop'], desktopVariants = null}) {
    const server = FIXTURES[fixture].servers[0];
    const have = done(phase, 'smoke');
    await ensureWarm(fixture, variantNames);
    for (const display of displays) {
        for (const v of variantNames) {
            if (display === 'desktop' && desktopVariants && !desktopVariants.includes(v)) {
                continue; // windows on the real desktop are kept to the builds that need them
            }
            const key = `${display}/${v}`;
            if (have.has(key)) {
                continue;
            }
            await restoreAll(fixture);
            const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`smoke-${v}`));
            const link0 = linkBytes(server.container);
            const app = await launch({variant: v, runDir: dir, debug: false, display});
            const smp = app.sampler({cpuMs: 1000, memMs: 5000}).start();
            const out = {key, variant: v, display, debugPort: false};
            try {
                await sleep(20000);
                out.listening = app.tree().length > 0;
                out.args = fs.readFileSync(`/proc/${app.pid}/cmdline`, 'utf8').split('\0').filter(Boolean).slice(1);
                out.noDebugPort = !out.args.some((a) => a.includes('remote-debugging')) ;
                out.at20s = snap(app);
                // External evidence of a live signed-in session: a message into the open channel is
                // marked read by the client, so the server reports no unread for it afterwards.
                const t = mmfx(server.container, ['traffic', '--duration', '20', '--rate', '12', '--team', server.team, '--target', server.user, '--senders', 'u001', '--channels', server.home, '--tag', 'smoke' + v], server.user);
                await sleep(8000);
                const truth = mmfx(server.container, ['unreads', '--team', server.team, '--target', server.user], server.user);
                out.trafficPosts = t.posts.length;
                out.homeUnreadAfter = truth.unread[server.home]?.unread || 0;
                out.clientMarkedRead = out.homeUnreadAfter === 0;
                const t0 = now();
                await sleep(60000);
                out.idle60s = smp.window(t0, now());
                const link1 = linkBytes(server.container);
                out.net = {fromServer: link1.fromServer - link0.fromServer, toServer: link1.toServer - link0.toServer};
                out.routing = app.routingViolations();
            } catch (e) {
                out.error = String(e.message).slice(0, 300);
            }
            smp.stop();
            out.stop = await app.stop({graceMs: 15000});
            if (display === 'desktop' && !out.error) {
                // The headless compositor cannot show whether a restored window draws again, so
                // check it here, on the real desktop, with the main-process inspector attached.
                try {
                    await ensureWarm(fixture, [v], 'unpackaged-inspect');
                    const dir2 = cloneProfile(goldenDir(fixture, kindFor('unpackaged-inspect', 'warm'), v), runDir(`smoke-restore-${v}`));
                    const app2 = await launch({variant: v, runDir: dir2, mode: 'unpackaged-inspect', display});
                    await waitReady(app2, server);
                    const ops = await new Ops(app2, server).init();
                    const frames = () => ops.ev(`new Promise((r) => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 2000); })`);
                    const r = {};
                    r.framesBefore = await frames();
                    r.minimize = (await mainEval(app2, `const w = E.BrowserWindow.getAllWindows().find((x) => x.isVisible()); w.minimize(); await new Promise((res) => setTimeout(res, 2500)); return {min: w.isMinimized()};`)).value;
                    r.pageWhenMinimized = (await ops.visibility()).server;
                    r.restore = (await mainEval(app2, `const w = E.BrowserWindow.getAllWindows()[0]; w.restore(); w.show(); await new Promise((res) => setTimeout(res, 3000)); return {min: w.isMinimized(), vis: w.isVisible()};`)).value;
                    r.pageAfterRestore = (await ops.visibility()).server;
                    r.framesAfterRestore = await frames();
                    r.sendAfterRestore = r.framesAfterRestore ? (await ops.send(`after restore ${Date.now() % 100000}`)) > 0 : false;
                    r.gpu = await app2.cdp.send('SystemInfo.getInfo').then((x) => ({renderer: x.result?.gpu?.auxAttributes?.glRenderer, compositing: x.result?.gpu?.featureStatus?.gpu_compositing})).catch(() => null);
                    out.desktopRestore = r;
                    await quit(app2);
                } catch (e) {
                    out.desktopRestore = {error: String(e.message).slice(0, 200)};
                }
            }
            out.valid = !out.error && out.noDebugPort && out.clientMarkedRead && !out.routing?.length && out.stop.clean;
            record(phase, 'smoke', out);
            log('smoke', key, out.error || `procs=${out.at20s.n} pss=${out.at20s.pssMiB} cpu60=${out.idle60s?.cpuPct?.toFixed(2)}% markedRead=${out.clientMarkedRead} cleanExit=${out.stop.clean}`);
        }
    }
}
