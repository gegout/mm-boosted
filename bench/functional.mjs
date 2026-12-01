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

export async function functional({phase, variantNames, forkVariants = [], fixture = 'busy'}) {
    const server = FIXTURES[fixture].servers[0];
    const have = done(phase, 'functional');
    await ensureWarm(fixture, variantNames, 'unpackaged-inspect');
    for (const v of variantNames) {
        const key = `${fixture}/${v}`;
        if (have.has(key)) {
            continue;
        }
        await restoreAll(fixture);
        const dir = cloneProfile(goldenDir(fixture, kindFor('unpackaged-inspect', 'warm'), v), runDir(`functional-${v}`), {config: {showTrayIcon: true}});
        const out = {key, variant: v, checks: {}, notes: {}};
        const c = out.checks;
        let app = await launch({variant: v, runDir: dir, mode: 'unpackaged-inspect'});
        try {
            await waitReady(app, server);
            const cdp = app.cdp;
            const ops = await new Ops(app, server).init();
            // -- application menu: structure and handlers
            const menu = await mainEval(app, `${MENU_WALK} return walk(E.Menu.getApplicationMenu().items, '');`);
            out.notes.menuItems = (menu.value || []).length;
            out.notes.menuError = menu.error;
            out.notes.menuTop = (menu.value || []).filter((m) => !m.path.includes(' > ')).map((m) => m.path.replace(/&/g, ''));
            c.menuBuilt = (menu.value || []).length > 20;
            // -- settings through the menu handler, then the real settings UI
            const r1 = await clickMenu(app, '/^(Settings|Preferences)/');
            out.notes.settingsClick = r1.value || r1.error;
            const st = await cdp.waitTarget('renderer/settings.html', 10000);
            c.settingsOpens = !!st;
            if (st) {
                await cdp.waitFor('renderer/settings.html', `document.querySelectorAll('button, input').length > 3`, {timeoutMs: 10000});
                out.notes.settingsTabs = await cdp.value('renderer/settings.html', `[...document.querySelectorAll('[role="tab"], .SettingsModal__sidebar button, .SettingsModal__sidebar a, nav button')].map((x) => x.innerText.trim()).filter(Boolean)`);
                if (forkVariants.includes(v)) {
                    // Change N the way a user would. The fork's two settings are on the General tab.
                    const S = 'renderer/settings.html';
                    const where = await cdp.value(S, `(() => { const out = {}; for (const b of document.querySelectorAll('.SettingsModal__category')) { b.click(); out[b.innerText.trim()] = !!document.getElementById('numberSetting_sidebarChannelLimit'); } [...document.querySelectorAll('.SettingsModal__category')].find((b) => out[b.innerText.trim()])?.click(); return out; })()`);
                    out.notes.limitTab = Object.keys(where || {}).find((k) => where[k]) || null;
                    await sleep(500);
                    const found = await cdp.value(S, `(() => { const i = document.getElementById('numberSetting_sidebarChannelLimit'); if (!i) return null; i.scrollIntoView({block: 'center'}); i.focus(); i.select(); return {id: i.id, value: i.value}; })()`);
                    out.notes.limitInput = found;
                    c.settingsHasLimit = !!found;
                    if (found) {
                        await cdp.type(S, '7');
                        await cdp.eval(S, `document.activeElement.blur()`);
                        await sleep(4000);
                        const cfg = readJSON(path.join(dir, 'config/app/config.json'), {});
                        out.notes.limitSaved = cfg.sidebarChannelLimit;
                        c.settingsLimitPersists = cfg.sidebarChannelLimit === 7;
                        const side = await checkSidebar(app, server, ops, 7);
                        out.notes.sidebarAt7 = side;
                        c.sidebarFollowsLimit = side.channelsShown === 7 && side.missing.length === 0 && side.extra.length === 0;
                        c.dmUnreadsShown = side.dmsUnreadShown === side.dmUnreadServer;
                        // Toggle the filter off with the real checkbox control.
                        const tog = await cdp.value(S, `(() => { const b = document.querySelector('#CheckSetting_sidebarFilterEnabled .CheckSetting__checkbox'); if (!b) return null; b.scrollIntoView({block: 'center'}); b.click(); return true; })()`);
                        await sleep(4000);
                        const off = await ops.visibleSidebar();
                        out.notes.filterOffChannels = off.filter((x) => x.href.includes('/channels/')).length;
                        c.filterToggleOff = tog === true && out.notes.filterOffChannels > 200;
                        await cdp.eval(S, `document.querySelector('#CheckSetting_sidebarFilterEnabled .CheckSetting__checkbox').click()`);
                        await cdp.eval(SHELL, `window.desktop.updateConfiguration([{key: 'sidebarChannelLimit', data: 15}])`);
                        await sleep(4000);
                        const back = await checkSidebar(app, server, ops, 15);
                        out.notes.sidebarAt15 = back;
                        c.filterBackOn = back.channelsShown === 15 && back.missing.length === 0;
                        c.unreadBadgesCorrect = back.badgeMismatch.length === 0;
                        out.notes.hiddenUnread = {channels: back.hiddenUnreadChannels, withMentions: back.hiddenMentionChannels};
                    }
                }
                await cdp.eval('renderer/settings.html', `(() => { const b = document.querySelector('button.close'); b && b.click(); return !!b; })()`);
                await sleep(800);
                if (await cdp.findTarget('renderer/settings.html')) {
                    await cdp.key('renderer/settings.html', 'Escape', {code: 'Escape', vk: 27});
                    await sleep(800);
                }
                c.settingsCloses = !(await cdp.findTarget('renderer/settings.html'));
            }
            // -- text cursor: blinks while typing, goes steady after 10 s idle, blinks again on input
            {
                const caret = () => ops.ev(`({idle: document.documentElement.hasAttribute('data-mmb-caret-idle'), anim: getComputedStyle(document.getElementById('post_textbox')).caretAnimation || null})`);
                await ops.ev(`document.getElementById('post_textbox').focus()`);
                await cdp.type(serverTarget(server), 'c');
                await cdp.key(serverTarget(server), 'Backspace', {code: 'Backspace', vk: 8});
                const typing = await caret();
                await sleep(11500);
                const idle = await caret();
                await cdp.key(serverTarget(server), 'Shift', {code: 'ShiftLeft', vk: 16});
                const again = await caret();
                out.notes.caret = {typing, idle, again};
                if (forkVariants.includes(v)) {
                    out.notes.caretTimeoutPresent = idle.idle === true;
                    if (idle.idle) {
                        c.caretBlinksWhileTyping = typing.idle === false && typing.anim !== 'manual';
                        c.caretSteadyAfterIdle = idle.anim === 'manual';
                        c.caretBlinksAgainOnInput = again.idle === false && again.anim !== 'manual';
                    }
                }
            }
            // -- link address preview on hover. The app shows it for links that leave the server,
            //    so post one and hover it.
            {
                out.notes.urlViewBeforeHover = (await cdp.targets()).filter((t) => t.url.includes('urlView.html')).length;
                await ops.send(`address preview check https://example.test/some/page ${Date.now() % 100000}`);
                await sleep(800);
                const link = await ops.ev(`(() => { const as = [...document.querySelectorAll('#postListContent a[href^="https://example.test"]')]; const a = as[as.length - 1]; if (!a) return null; a.scrollIntoView({block: 'center'}); const r = a.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
                if (link) {
                    const s3 = await cdp.sessionFor(serverTarget(server));
                    const t0 = now();
                    for (let i = 0; i < 4; i++) {
                        await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: link.x - 4 + i, y: link.y}, s3);
                        await sleep(30);
                    }
                    const shown = await cdp.waitFor('renderer/urlView.html', `document.body.innerText.trim().length > 0 && innerWidth > 20`, {timeoutMs: 5000, pollMs: 20});
                    out.notes.urlPreviewMs = shown.timeout ? null : Math.round(shown.t - t0);
                    out.notes.urlPreviewText = await cdp.value('renderer/urlView.html', `document.body.innerText.trim().slice(0, 80)`);
                    c.addressPreviewOnHover = !shown.timeout && (out.notes.urlPreviewText || '').includes('example.test/some/page');
                    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 700, y: 30}, s3);
                } else {
                    c.addressPreviewOnHover = false;
                }
            }
            // -- view menu handlers on the server view
            const before = await ops.ev(`performance.timeOrigin`);
            const loadingBefore = (await cdp.targets()).filter((t) => t.url.includes('loadingScreen.html')).length;
            const rr = await clickMenu(app, '/^Reload$/');
            out.notes.reloadClick = rr.value || rr.error;
            // The loading screen must come up for the reload, whether or not its renderer was kept.
            const ls = await cdp.waitFor('renderer/loadingScreen.html', `document.visibilityState === 'visible' && innerWidth > 100`, {timeoutMs: 4000, pollMs: 20});
            out.notes.loadingScreenRendererBeforeReload = loadingBefore;
            c.loadingScreenOnReload = !ls.timeout;
            await sleep(1500);
            const re = await cdp.waitFor(serverTarget(server), `document.querySelectorAll('#postListContent [id^="post_"]').length > 0 && performance.timeOrigin !== ${before}`, {timeoutMs: 30000});
            c.menuReloadWorks = !re.timeout;
            // -- history handlers
            const ops2 = await new Ops(app, server).init();
            await ops2.switchSidebar({name: 'bc-178'});
            await sleep(500);
            const hb = await clickMenu(app, '/^Back$/');
            await sleep(1500);
            out.notes.backClick = hb.value || hb.error;
            c.menuBackWorks = (await ops2.current()).endsWith('/' + server.home);
            // -- a message still goes out after the menu-driven actions
            await ops2.quickSwitch({name: server.home}).catch(() => null);
            c.sendAfterMenuActions = (await ops2.send(`functional ${v} ${Date.now() % 100000}`)) > 0;
            // -- minimise / restore
            const min = await mainEval(app, `const w = E.BrowserWindow.getAllWindows().find((x) => x.isVisible()); w.minimize(); await new Promise((r) => setTimeout(r, 2500)); return {min: w.isMinimized(), vis: w.isVisible()};`);
            out.notes.minimize = min.value || min.error;
            await sleep(1500);
            out.notes.pageWhenMinimized = (await ops2.visibility()).server;
            c.minimizeHidesPage = /^hidden/.test(out.notes.pageWhenMinimized);
            const res = await mainEval(app, `const w = E.BrowserWindow.getAllWindows()[0]; w.restore(); w.show(); w.focus(); await new Promise((r) => setTimeout(r, 3000)); return {min: w.isMinimized(), vis: w.isVisible()};`);
            out.notes.restore = res.value || res.error;
            out.notes.pageAfterRestore = (await ops2.visibility()).server;
            c.restoreShowsPage = /^visible/.test(out.notes.pageAfterRestore);
            // Does the restored window actually draw again? Under the headless bench compositor a
            // client-requested restore does not re-map the surface, so this is reported, not asserted.
            out.notes.framesAfterRestore = await ops2.ev(`new Promise((r) => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 1500); })`);
            if (!out.notes.framesAfterRestore) {
                out.notes.restoreNote = 'window state and page visibility recover, but no frames are drawn after a client-requested restore in the headless compositor; verify drawing after restore on the real desktop';
            }
            // -- tray: object creation only (no status-notifier host in the bench compositor)
            const tr = fs.readFileSync(app.logFile, 'utf8');
            out.notes.trayLog = /tray/i.test(tr) ? tr.split('\n').filter((l) => /tray/i.test(l)).slice(0, 2) : [];
            const trayState = await mainEval(app, `return {windows: E.BrowserWindow.getAllWindows().length};`);
            out.notes.windows = trayState.value;
            // -- quit through the app's own quit request (what its UI sends), then relaunch
            out.notes.before = snap(app);
            const q1 = await quit(app);
            out.notes.quitViaAppMs = q1.mainExitMs;
            c.quitViaAppExits = q1.viaApp && q1.clean;
            app = await launch({variant: v, runDir: dir, mode: 'unpackaged-inspect'});
            const m = await waitReady(app, server);
            out.notes.relaunchUsableMs = m.composerUsable;
            const ops3 = await new Ops(app, server).init();
            c.relaunchSignedInSameChannel = (await ops3.current()).endsWith('/' + server.home);
            c.sendAfterRelaunch = (await ops3.send(`relaunch ${v} ${Date.now() % 100000}`)) > 0;
            out.routing = app.routingViolations();
            c.mockOnlyRouting = out.routing.length === 0;
            // -- Electron's app.quit(), the path the menu and tray "Quit" items take
            const tq = now();
            await mainEval(app, `setTimeout(() => E.app.quit(), 300); return true;`);
            app.node.close(); // an attached debugger would keep the process alive
            app.node = null;
            for (let i = 0; i < 300 && app.alive(); i++) {
                await sleep(50);
            }
            c.quitExits = !app.alive();
            out.notes.quitMs = now() - tq;
            const left = await app.stop({graceMs: 3000});
            c.noOrphans = left.clean || !c.quitExits;
            out.notes.orphans = left.orphans;
        } catch (e) {
            out.error = String(e.stack || e.message).slice(0, 500);
        }
        out.quit = await quit(app);
        out.failed = Object.entries(c).filter(([, ok]) => ok === false).map(([k]) => k);
        out.valid = !out.error;
        record(phase, 'functional', out);
        log('functional', key, out.error ? 'ERROR ' + out.error.slice(0, 200) : `${Object.values(c).filter(Boolean).length}/${Object.keys(c).length} checks pass; failed: ${out.failed.join(',') || 'none'}`);
    }
}

// Two distinct servers: what the inactive server costs before selection, on first use and after.
export async function twoServers({phase, variantNames, forkVariants = [], reps = 5, fixture = 'two'}) {
    const fx = FIXTURES[fixture];
    const [A, B] = fx.servers;
    const have = done(phase, 'two');
    await ensureWarm(fixture, variantNames);
    const pick = async (app, index) => {
        const cdp = app.cdp;
        const pos = await cdp.value(SHELL, `(() => { const r = document.querySelector('.ServerDropdownButton').getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
        await cdp.click(SHELL, pos.x, pos.y);
        const ready = await cdp.waitFor('renderer/dropdown.html', `innerWidth > 50 && document.querySelectorAll('.ServerDropdown__button:not(.addServer)').length >= 2`, {timeoutMs: 15000, pollMs: 10});
        if (ready.timeout) {
            throw new Error('server dropdown did not list both servers');
        }
        const bpos = await cdp.value('renderer/dropdown.html', `(() => { const b = [...document.querySelectorAll('.ServerDropdown__button:not(.addServer)')][${index}]; const r = b.getBoundingClientRect(); return {x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2), label: b.innerText.trim().split('\\n')[0]}; })()`);
        const t0 = now();
        await cdp.click('renderer/dropdown.html', bpos.x, bpos.y);
        return {t0, label: bpos.label};
    };
    const bState = async (app) => {
        const t = (await app.cdp.targets()).filter((x) => x.type === 'page');
        const b = t.find((x) => x.url.startsWith(new URL(B.url).origin));
        return {loaded: !!b, pages: t.length};
    };
    for (const kind of ['early', 'late']) {
        for (let rep = 0; rep < reps; rep++) {
            for (const v of variantNames) {
                const key = `${kind}/${v}/${rep}`;
                if (have.has(key)) {
                    continue;
                }
                const dir = cloneProfile(goldenDir(fixture, 'warm', v), runDir(`two-${v}`));
                hostCpuBusy();
                const linkB0 = linkBytes(B.container);
                const app = await launch({variant: v, runDir: dir});
                const out = {key, variant: v, kind, rep};
                try {
                    const m = await waitReady(app, A);
                    out.usableMs = m.composerUsable;
                    out.bytesFromBAtUsable = linkBytes(B.container).fromServer - linkB0.fromServer;
                    await sleep(3000);
                    out.atReady = {...snap(app), ...(await bState(app))};
                    const linkB1 = linkBytes(B.container);
                    out.bytesFromBBeforeSelect = linkB1.fromServer - linkB0.fromServer;
                    if (kind === 'late') {
                        await sleep(27000); // past the fork's 20 s deferred load
                        out.at30s = {...snap(app), ...(await bState(app))};
                        out.bytesFromBAt30s = linkBytes(B.container).fromServer - linkB0.fromServer;
                    }
                    const p = await pick(app, 1);
                    const shown = await app.cdp.waitFor(serverTarget(B), `document.querySelectorAll('#postListContent [id^="post_"]').length > 0 && document.querySelectorAll('.SidebarChannel').length > 0 && document.visibilityState === 'visible'`, {timeoutMs: 60000, pollMs: 15});
                    out.firstSwitchToBMs = shown.t - p.t0;
                    out.switchLabel = p.label;
                    out.switchOk = !shown.timeout;
                    await sleep(3000);
                    out.afterB = {...snap(app), ...(await bState(app))};
                    const opsB = await new Ops(app, B).init();
                    out.bSidebar = (await opsB.visibleSidebar()).length;
                    // Back to A, then to B again (both warm now).
                    const pa = await pick(app, 0);
                    const backA = await app.cdp.waitFor(serverTarget(A), `document.visibilityState === 'visible' && document.querySelectorAll('#postListContent [id^="post_"]').length > 0`, {timeoutMs: 30000, pollMs: 15});
                    out.switchBackToAMs = backA.t - pa.t0;
                    await sleep(1500);
                    const pb = await pick(app, 1);
                    const againB = await app.cdp.waitFor(serverTarget(B), `document.visibilityState === 'visible' && document.querySelectorAll('#postListContent [id^="post_"]').length > 0`, {timeoutMs: 30000, pollMs: 15});
                    out.secondSwitchToBMs = againB.t - pb.t0;
                    await sleep(2000);
                    out.end = {...snap(app), ...(await bState(app))};
                    out.routing = app.routingViolations();
                } catch (e) {
                    out.error = String(e.message).slice(0, 300);
                }
                out.quit = await quit(app);
                out.hostBusy = hostCpuBusy();
                out.valid = !out.error && !out.routing?.length;
                record(phase, 'two', out);
                log('two', key, out.error || `usable=${Math.round(out.usableMs)} atReady renderers=${out.atReady.renderers} pss=${out.atReady.pssMiB} Bloaded=${out.atReady.loaded} firstB=${Math.round(out.firstSwitchToBMs)}ms back=${Math.round(out.switchBackToAMs)}ms`);
            }
        }
    }
}

// Shipped configuration, no debugging port: verify from the outside that it starts, signs in,
// receives messages and stays within the mock servers, and sample its processes.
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
