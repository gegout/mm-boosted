// What the Mattermost views execute while idle: JS self time per function, timers and network
// requests per view, over a quiet period.   node bench/e2e/viewprofile.mjs [--seconds 120] [--minimized]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';
const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const SECONDS = Number(arg('seconds', 120));
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-viewprofile'});
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(45000);
    if (process.argv.includes('--minimized')) {
        for (const k of ['main', 'dms', 'channels']) {
            await S.setWindowState(k, 'minimized');
        }
        await sleep(20000);
    }
    const targets = (await S.cdp.targets()).filter((t) => t.type === 'page' && S.isServer(t));
    const sessions = [];
    const net = new Map();
    S.cdp.on((ev) => {
        if (ev.method === 'Network.requestWillBeSent') {
            const k = ev.sessionId + ' ' + ev.params.request.method + ' ' + new URL(ev.params.request.url).pathname.replace(/[a-z0-9]{26}/g, 'ID');
            net.set(k, (net.get(k) || 0) + 1);
        }
    });
    for (const t of targets) {
        const s = await S.cdp.session(t.targetId);
        await S.cdp.send('Network.enable', {}, s);
        await S.cdp.send('Profiler.enable', {}, s);
        await S.cdp.send('Profiler.setSamplingInterval', {interval: 1000}, s);
        await S.cdp.send('Profiler.start', {}, s);
        sessions.push({t, s});
    }
    await sleep(SECONDS * 1000);
    for (const {t, s} of sessions) {
        const prof = (await S.cdp.send('Profiler.stop', {}, s)).result?.profile;
        const self = {};
        const idx = new Map(prof.nodes.map((n) => [n.id, n]));
        prof.samples.forEach((id, i) => {
            const n = idx.get(id);
            const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-1)[0].slice(0, 40)}:${n.callFrame.lineNumber}`;
            self[k] = (self[k] || 0) + (prof.timeDeltas[i] || 0);
        });
        const busy = Object.entries(self).filter(([k]) => !k.startsWith('(idle)')).reduce((n, [, v]) => n + v, 0);
        const vis = await S.cdp.value((x) => x.targetId === t.targetId, `JSON.stringify({vis: document.visibilityState, focus: document.hasFocus(), caretIdle: document.documentElement.hasAttribute('data-mmb-caret-idle'), anims: document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a.animationName || a.transitionProperty || 'anim') + ' on ' + (a.effect?.target?.className || a.effect?.target?.tagName)).slice(0, 8)})`);
        console.log(`== ${new URL(t.url).pathname}  JS busy ${(busy / 1000).toFixed(0)} ms in ${SECONDS} s = ${(busy / 10000 / SECONDS).toFixed(2)} %  ${vis}`);
        for (const [k, v] of Object.entries(self).sort((a, b) => b[1] - a[1]).slice(1, 16)) {
            console.log('   ', Math.round(v / 1000), 'ms', k);
        }
        console.log('  requests:', [...net.entries()].filter(([k]) => k.startsWith(s + ' ')).map(([k, v]) => `${v}x ${k.split(' ').slice(1).join(' ')}`).join('; '));
    }
} catch (e) {
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
process.exit(0);
