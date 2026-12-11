// Launching, isolating and stopping app variants; headless compositor management; profile clones.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {BENCH_HOME, REPO, readJSON, writeJSON, sleep, now, sh, shTry} from './util.mjs';
import {CDP, NodeInspector} from './cdp.mjs';
import {listTree, Sampler} from './proc.mjs';

export const FIXTURES = readJSON(path.join(REPO, 'bench/fixtures/fixtures.json'), {});
export const variants = () => readJSON(path.join(BENCH_HOME, 'variants.json'), {});
export const secrets = () => readJSON(path.join(BENCH_HOME, 'secrets.json'), {users: {}});

// Every user-data folder name a variant may use. Each run dir exposes them all as links to one
// real folder, so a profile clone works for any variant.
const CONFIG_NAMES = ['Mattermost', 'Electron', 'mm-boosted', 'MM Boosted', 'mattermost-desktop'];
const CACHE_DIRS = ['Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Shared Dictionary', 'blob_storage', 'Service Worker/CacheStorage', 'Service Worker/ScriptCache'];

const WESTON_ROOT = path.join(BENCH_HOME, 'weston/root');
const WLIB = path.join(WESTON_ROOT, 'usr/lib/x86_64-linux-gnu');

export function allowedOrigins() {
    const set = new Set();
    for (const f of Object.values(FIXTURES)) {
        for (const s of f.servers || []) {
            set.add(new URL(s.url).origin);
        }
    }
    return set;
}

// ---- headless compositor ---------------------------------------------------
const westons = new Map();
// labwc (wlroots, headless backend) is used where windows must really be minimised, restored
// and focused: Weston's shell cannot restore a minimised window and its headless backend has
// no seat. Select it with BENCH_COMPOSITOR=labwc. It is unpacked under BENCH_HOME/labwc.
const LABWC = path.join(BENCH_HOME, 'labwc');
export const labwcEnv = (slot) => ({XDG_RUNTIME_DIR: path.join(LABWC, `run-${slot}`), WAYLAND_DISPLAY: 'wayland-0', LD_LIBRARY_PATH: path.join(LABWC, 'root/usr/lib/x86_64-linux-gnu')});
async function ensureLabwc(slot) {
    const run = path.join(LABWC, `run-${slot}`);
    const sock = path.join(run, 'wayland-0');
    const pidFile = path.join(BENCH_HOME, `weston/wl-bench-${slot}.pid`);
    const oldPid = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : 0);
    if (oldPid && fs.existsSync(`/proc/${oldPid}`) && fs.existsSync(sock) && fs.readFileSync(`/proc/${oldPid}/cmdline`, 'utf8').includes('labwc')) {
        westons.set(slot, oldPid);
        return {name: sock, pid: oldPid};
    }
    stopWeston(slot);
    fs.rmSync(run, {recursive: true, force: true});
    fs.mkdirSync(run, {recursive: true, mode: 0o700});
    const log = fs.openSync(path.join(LABWC, `labwc-${slot}.log`), 'w');
    const env = {...process.env, ...labwcEnv(slot), WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1', WLR_RENDERER: 'gles2', WLR_HEADLESS_OUTPUTS: '1'};
    delete env.WAYLAND_DISPLAY;
    delete env.DISPLAY;
    const child = spawn(path.join(LABWC, 'root/usr/bin/labwc'), ['-C', path.join(LABWC, 'cfg')], {detached: true, stdio: ['ignore', log, log], env});
    child.unref();
    fs.writeFileSync(pidFile, String(child.pid));
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) {
        await sleep(50);
    }
    if (!fs.existsSync(sock)) {
        throw new Error('labwc did not start, see labwc-' + slot + '.log');
    }
    await sleep(500);

    // A virtual keyboard held open for the compositor's lifetime gives the seat a keyboard, so
    // windows receive keyboard focus as they do on a desktop. It is a child of labwc's process
    // group and ends with it.
    const kb = spawn(path.join(LABWC, 'root/usr/bin/wtype'), ['-s', '2000000000', ''], {detached: false, stdio: 'ignore', env: {...process.env, ...labwcEnv(slot)}});
    kb.unref();
    fs.writeFileSync(pidFile + '.kb', String(kb.pid));
    await sleep(300);
    westons.set(slot, child.pid);
    return {name: sock, pid: child.pid};
}

export async function ensureWeston(slot = 0) {
    if (process.env.BENCH_COMPOSITOR === 'labwc') {
        return ensureLabwc(slot);
    }
    const name = `wl-bench-${slot}`;
    const sock = path.join(process.env.XDG_RUNTIME_DIR, name);
    const pidFile = path.join(BENCH_HOME, `weston/${name}.pid`);
    const oldPid = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : 0);
    if (oldPid && fs.existsSync(`/proc/${oldPid}`) && fs.existsSync(sock) && fs.readFileSync(`/proc/${oldPid}/cmdline`, 'utf8').includes('weston')) {
        westons.set(slot, oldPid);
        return {name, pid: oldPid};
    }
    stopWeston(slot);
    for (const f of [sock, sock + '.lock']) {
        fs.rmSync(f, {force: true});
    }
    const ini = path.join(BENCH_HOME, 'weston/weston.ini');
    fs.writeFileSync(ini, [
        '[core]', 'shell=desktop-shell.so', 'idle-time=0',
        '[shell]', `client=${WESTON_ROOT}/usr/libexec/weston-desktop-shell`, 'locking=false', 'panel-position=none',
        'animation=none', 'close-animation=none', 'startup-animation=none',
        '[output]', 'name=headless', 'mode=1600x1000', '',
    ].join('\n'));
    const mods = [];
    for (const d of ['libweston-14', 'weston']) {
        for (const f of fs.readdirSync(path.join(WLIB, d))) {
            if (f.endsWith('.so')) {
                mods.push(`${f}=${path.join(WLIB, d, f)}`);
            }
        }
    }
    const log = fs.openSync(path.join(BENCH_HOME, `weston/${name}.log`), 'w');
    const child = spawn(path.join(WESTON_ROOT, 'usr/bin/weston'), ['--backend=headless', '--renderer=gl', `--socket=${name}`, '--width=1600', '--height=1000', `--config=${ini}`], {
        detached: true,
        stdio: ['ignore', log, log],
        env: {...process.env, LD_LIBRARY_PATH: `${WLIB}:${WLIB}/weston`, WESTON_MODULE_MAP: mods.join(';')},
    });
    child.unref();
    fs.writeFileSync(pidFile, String(child.pid));
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) {
        await sleep(50);
    }
    if (!fs.existsSync(sock)) {
        throw new Error('weston did not start, see ' + name + '.log');
    }
    await sleep(500);
    westons.set(slot, child.pid);
    return {name, pid: child.pid};
}

// A private session bus per slot, with a silent notification service that records what the app
// raises. Keeps app notifications and tray icons off the real desktop and makes them countable.
export async function ensureBus(slot = 0) {
    const dir = path.join(BENCH_HOME, 'dbus');
    fs.mkdirSync(dir, {recursive: true});
    const sock = path.join(dir, `bus-${slot}.sock`);
    const address = `unix:path=${sock}`;
    const notifyLog = path.join(dir, `notifications-${slot}.jsonl`);
    const pidFile = path.join(dir, `bus-${slot}.pid`);
    const old = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split(' ').map(Number) : [];
    if (old.length === 2 && old.every((p) => p && fs.existsSync(`/proc/${p}`)) && fs.existsSync(sock)) {
        return {address, notifyLog};
    }
    for (const p of old) {
        try {
            process.kill(p, 'SIGKILL');
        } catch { /* gone */ }
    }
    fs.rmSync(sock, {force: true});
    const env = {...process.env, XDG_CONFIG_HOME: path.join(dir, 'home'), XDG_CACHE_HOME: path.join(dir, 'home')};
    const bus = spawn('dbus-daemon', ['--session', '--nofork', `--address=${address}`], {detached: true, stdio: 'ignore', env});
    bus.unref();
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) {
        await sleep(50);
    }
    const sink = spawn('python3', [path.join(REPO, 'bench/fixtures/notify_sink.py'), notifyLog], {detached: true, stdio: 'ignore', env: {...env, DBUS_SESSION_BUS_ADDRESS: address}});
    sink.unref();
    fs.writeFileSync(pidFile, `${bus.pid} ${sink.pid}`);
    await sleep(700);
    return {address, notifyLog};
}

export function stopWeston(slot) {
    const pidFile = path.join(BENCH_HOME, `weston/wl-bench-${slot}.pid`);
    if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8'));
        for (const p of listTree(pid)) {
            try {
                process.kill(p.pid, 'SIGTERM');
            } catch { /* gone */ }
        }
        fs.rmSync(pidFile, {force: true});
    }
    if (fs.existsSync(pidFile + '.kb')) {
        try {
            process.kill(Number(fs.readFileSync(pidFile + '.kb', 'utf8')), 'SIGTERM');
        } catch { /* gone */ }
        fs.rmSync(pidFile + '.kb', {force: true});
    }
}

// ---- profiles --------------------------------------------------------------
export const goldenDir = (fixture, kind = 'base', variant = '') => path.join(BENCH_HOME, 'profiles', fixture, kind + (variant ? '-' + variant : ''));

function linkConfigNames(runDir) {
    const cfg = path.join(runDir, 'config');
    fs.mkdirSync(path.join(cfg, 'app'), {recursive: true});
    for (const n of CONFIG_NAMES) {
        const l = path.join(cfg, n);
        if (!fs.existsSync(l)) {
            fs.symlinkSync('app', l);
        }
    }
    fs.mkdirSync(path.join(runDir, 'cache'), {recursive: true});
}

export function newProfile(runDir, fixture, extraConfig = {}) {
    fs.rmSync(runDir, {recursive: true, force: true});
    linkConfigNames(runDir);
    const fx = FIXTURES[fixture];
    const app = path.join(runDir, 'config/app');
    writeJSON(path.join(app, 'config.json'), {
        version: 4,
        servers: fx.servers.map((s, i) => ({name: s.name, url: s.url, isPredefined: false, order: i})),
        lastActiveServer: 0,
        // Everything else is left at the shipped default. These three are pinned so a launch
        // cannot register a login item or contact hosts outside the mock servers.
        autostart: false,
        enableSentry: false,
        autoCheckForUpdates: false,
        ...extraConfig,
    });
    // Pre-approve notifications for the mock origins so no permission dialog blocks startup.
    const perms = {};
    for (const s of fx.servers) {
        perms[new URL(s.url).origin] = {notifications: {allowed: true}};
    }
    writeJSON(path.join(app, 'permissions.json'), perms);
    return runDir;
}

export function cloneProfile(src, runDir, {cold = false, config = null} = {}) {
    fs.rmSync(runDir, {recursive: true, force: true});
    fs.mkdirSync(path.dirname(runDir), {recursive: true});
    sh('cp', ['-a', src, runDir]);
    const app = path.join(runDir, 'config/app');
    for (const f of fs.readdirSync(app)) {
        if (f.startsWith('Singleton') || f === 'DevToolsActivePort') {
            fs.rmSync(path.join(app, f), {force: true, recursive: true});
        }
    }
    fs.rmSync(path.join(app, 'logs'), {recursive: true, force: true});
    if (cold) {
        for (const d of CACHE_DIRS) {
            fs.rmSync(path.join(app, d), {recursive: true, force: true});
        }
        fs.rmSync(path.join(runDir, 'cache'), {recursive: true, force: true});
        fs.mkdirSync(path.join(runDir, 'cache'), {recursive: true});
    }
    if (config) {
        const file = path.join(app, 'config.json');
        writeJSON(file, {...readJSON(file, {}), ...config});
    }
    return runDir;
}

// Refuse to launch anything that is not provably pointed at the mock servers only.
export function assertIsolated(runDir) {
    const real = fs.realpathSync(runDir);
    if (!real.startsWith(fs.realpathSync(BENCH_HOME) + path.sep)) {
        throw new Error('profile outside BENCH_HOME: ' + real);
    }
    const cfg = readJSON(path.join(runDir, 'config/app/config.json'));
    if (!cfg || !Array.isArray(cfg.servers) || !cfg.servers.length) {
        throw new Error('profile has no server list: ' + runDir);
    }
    const ok = allowedOrigins();

    // The end-to-end campaign reaches the mock server through a relay on loopback, which it
    // names here. Nothing else on loopback is accepted.
    if (process.env.BENCH_LOOPBACK_RELAY && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.BENCH_LOOPBACK_RELAY)) {
        ok.add(process.env.BENCH_LOOPBACK_RELAY);
    }
    for (const s of cfg.servers) {
        const o = new URL(s.url).origin;
        if (!ok.has(o) || /canonical/i.test(s.url)) {
            throw new Error('profile points at a non-mock server: ' + s.url);
        }
    }
    return true;
}

// ---- launching -------------------------------------------------------------
export class App {
    constructor(opts) {
        Object.assign(this, opts);
    }

    // The marker ends with a separator so that one run directory can never match another whose
    // name merely starts the same way (runs/idle-fork0 vs runs/idle-fork0b).
    get marker() {
        return this.runDir + path.sep;
    }

    tree() {
        return listTree(this.pid, this.marker);
    }

    sampler(opts) {
        return new Sampler(this.pid, this.marker, opts);
    }

    async connect(timeoutMs = 30000) {
        this.cdp = await CDP.connect(this.port, timeoutMs);
        return this.cdp;
    }

    async inspector() {
        if (!this.inspectPort) {
            throw new Error('variant was not launched with a main-process inspector');
        }
        this.node ||= await NodeInspector.connect(this.inspectPort);
        return this.node;
    }

    alive() {
        return fs.existsSync(`/proc/${this.pid}`);
    }

    // Notifications this app has raised on its private bus since launch.
    notifications() {
        if (!this.notifyLog) {
            return null;
        }
        let lines = [];
        try {
            lines = fs.readFileSync(this.notifyLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        } catch { /* none yet */ }
        return lines.filter((n) => n.t * 1000 >= this.wall0);
    }

    // Remote endpoints of every TCP socket the app's processes hold.
    peers() {
        const pids = new Set(this.tree().map((p) => p.pid));
        const r = shTry('ss', ['-tnpH']);
        const peers = new Set();
        for (const line of r.out.split('\n')) {
            const m = /pid=(\d+)/.exec(line);
            if (!m || !pids.has(Number(m[1]))) {
                continue;
            }
            const cols = line.trim().split(/\s+/);
            const peer = cols[4];
            if (peer) {
                peers.add(peer.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''));
            }
        }
        return [...peers];
    }

    routingViolations() {
        const ok = new Set(['127.0.0.1', '::1', ...[...allowedOrigins()].map((o) => new URL(o).hostname)]);
        return this.peers().filter((p) => !ok.has(p));
    }

    // Stop the app and report how it went down. Only processes of this launch are signalled.
    async stop({signal = 'SIGTERM', graceMs = 15000} = {}) {
        const t0 = now();
        this.cdp?.close();
        this.node?.close();
        const before = this.tree();
        if (this.alive()) {
            try {
                process.kill(this.pid, signal);
            } catch { /* gone */ }
        }
        let left = [];
        for (;;) {
            left = before.filter((p) => fs.existsSync(`/proc/${p.pid}`)).concat(this.tree()).filter((p, i, a) => a.findIndex((q) => q.pid === p.pid) === i && fs.existsSync(`/proc/${p.pid}`));
            if (!left.length || now() - t0 > graceMs) {
                break;
            }
            await sleep(100);
        }
        const exitMs = now() - t0;
        const orphans = left.map((p) => ({pid: p.pid, comm: p.comm}));
        for (const p of left) {
            try {
                process.kill(p.pid, 'SIGKILL');
            } catch { /* gone */ }
        }
        try {
            fs.closeSync(this.logFd);
        } catch { /* closed */ }
        return {exitMs, clean: orphans.length === 0, orphans};
    }
}

// Apps left over from an interrupted harness run. An app is recognised by its executable living
// under BENCH_HOME (every variant is built there); nothing else on the machine can match. It is
// stale when the harness that launched it is gone, i.e. its main process has been re-parented
// away from a node process. Apps of a harness that is still running are left alone.
export function killStale() {
    const killed = [];
    const root = fs.realpathSync(BENCH_HOME) + path.sep;
    const stat = (pid) => {
        try {
            const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
            const rp = st.lastIndexOf(')');
            const f = st.slice(rp + 2).split(' ');
            return {comm: st.slice(st.indexOf('(') + 1, rp), ppid: Number(f[1]), sid: Number(f[3])};
        } catch {
            return null;
        }
    };
    const exeOf = (pid) => {
        try {
            return fs.readlinkSync(`/proc/${pid}/exe`);
        } catch {
            return '';
        }
    };
    const pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number);
    const staleSessions = new Set();
    for (const pid of pids) {
        if (!exeOf(pid).startsWith(root)) {
            continue;
        }
        const st = stat(pid);
        if (!st || st.sid !== pid) {
            continue; // not an app's main process (the harness starts each app as a session leader)
        }
        const parent = stat(st.ppid);
        const launcherAlive = parent && /(^|\/)node$/.test(exeOf(st.ppid));
        if (!launcherAlive) {
            staleSessions.add(pid);
        }
    }
    for (const pid of pids) {
        const st = stat(pid);
        if (st && staleSessions.has(st.sid) && exeOf(pid).startsWith(root)) {
            try {
                process.kill(pid, 'SIGKILL');
                killed.push(pid);
            } catch { /* gone */ }
        }
    }
    return killed;
}

// Only one measuring harness at a time: a second one would stop the first one's apps.
export function acquireLock() {
    const file = path.join(BENCH_HOME, 'harness.lock');
    const pid = Number(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 0);
    if (pid && pid !== process.pid && fs.existsSync(`/proc/${pid}`)) {
        return false;
    }
    fs.writeFileSync(file, String(process.pid));
    return true;
}

function portFree(port) {
    return !shTry('ss', ['-ltnH', `sport = :${port}`]).out.trim();
}

let portSeq = 0;
// BENCH_SLOT moves a whole side run (compositor, bus, ports) away from a measurement in progress.
const SLOT_BASE = Number(process.env.BENCH_SLOT || 0);

export async function launch({variant, runDir, slot = 0, mode = 'packaged', debug = true, extraArgs = [], display = 'weston', label = ''}) {
    const v = variants()[variant];
    if (!v) {
        throw new Error('unknown variant ' + variant);
    }
    slot += SLOT_BASE;
    if (v.config) {
        // A variant may be the same build with different settings (e.g. a feature switched off).
        const file = path.join(runDir, 'config/app/config.json');
        writeJSON(file, {...readJSON(file, {}), ...v.config});
    }
    assertIsolated(runDir);
    let port = 9400 + (slot * 20) + (portSeq++ % 10);
    for (let i = 0; i < 10 && !(portFree(port) && portFree(port + 10)); i++) {
        port = 9400 + (slot * 20) + (portSeq++ % 10);
    }
    const inspectPort = mode === 'unpackaged-inspect' ? port + 10 : 0;
    // Test instances must stay silent: the notification chime would otherwise play through the
    // real sound server of the person working on this machine.
    const args = ['--password-store=basic', '--mute-audio'];
    if (debug) {
        args.push(`--remote-debugging-port=${port}`);
    }
    let exe;
    let cwd;
    if (mode === 'packaged') {
        exe = path.join(v.root, 'release/linux-unpacked', v.exeName);
        cwd = path.dirname(exe);
    } else {
        exe = path.join(v.root, 'node_modules/electron/dist/electron');
        cwd = v.root;
        if (inspectPort) {
            args.unshift(`--inspect=127.0.0.1:${inspectPort}`);
        }
        args.unshift(path.join(v.root, 'dist'), '--disable-dev-mode');
    }
    args.push(...extraArgs);
    const env = {...process.env, XDG_CONFIG_HOME: path.join(runDir, 'config'), XDG_CACHE_HOME: path.join(runDir, 'cache')};
    delete env.DISPLAY;
    env.MM_BOOSTED_UPDATES_PER_HOUR ??= '0'; // the checks expect an analysis right after a change; updates.mjs sets a limit
    if (display === 'weston' || display === 'desktop') { // silent on the real desktop as well
        env.PIPEWIRE_RUNTIME_DIR = '/nonexistent';
        env.PULSE_SERVER = 'unix:/nonexistent/pulse';
        env.PULSE_RUNTIME_PATH = '/nonexistent';
        env.ALSA_CONFIG_PATH = '/dev/null';
    }
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    let westonPid = 0;
    let notifyLog = null;
    if (display === 'weston') {
        const w = await ensureWeston(slot);
        env.WAYLAND_DISPLAY = w.name;

        // The application acts differently under GNOME and KDE (see UnshownGuard): a test
        // instance runs in the harness's own compositor, not in the desktop of whoever started it.
        env.XDG_CURRENT_DESKTOP = process.env.BENCH_COMPOSITOR === 'labwc' ? 'labwc:wlroots' : 'weston';
        delete env.XDG_SESSION_DESKTOP;
        westonPid = w.pid;
        const bus = await ensureBus(slot);
        env.DBUS_SESSION_BUS_ADDRESS = bus.address;
        notifyLog = bus.notifyLog;
    } // display === 'desktop': inherit the real session's display and bus
    const logFile = path.join(runDir, 'app.log');
    const logFd = fs.openSync(logFile, 'a');
    const t0 = now();
    const wall0 = Date.now();
    const child = spawn(exe, args, {cwd, env, detached: true, stdio: ['ignore', logFd, logFd]});
    child.unref();
    return new App({variant, mode, runDir, slot, port: debug ? port : 0, inspectPort, pid: child.pid, t0, wall0, logFile, logFd, westonPid, label, display, notifyLog});
}

export function variantInfo(name) {
    return variants()[name];
}

export {WESTON_ROOT};
