// The models are asked by themselves at most so many times an hour (a setting, two by default):
// what changes in between waits, the dashboard says until when, and Refresh does not wait.
//   node bench/e2e/updates.mjs [--variant dev]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

process.env.MM_BOOSTED_UPDATES_PER_HOUR = '60'; // a minute between two updates, whatever the setting says
const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-updates'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const settled = (x) => x.analysis.state === 'idle' && x.analysis.pending === 0;
const has = (id) => (x) => x.topics.some((t) => t.sources.some((s) => s.postId === id));

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    const first = await S.state();
    check('the setting is there, two an hour unless changed', first.settings.updatesPerHour === 2, String(first.settings.updatesPerHour));
    await S.saveSettings({endpoints: [{id: 'ep-a', name: 'Model A (test stub)', url: stub.url, model: 'model-a', allowDMs: true, allowChannels: true}], tasks: {topics: 'ep-a', actions: 'ep-a', importance: 'ep-a', sentiment: 'ep-a', requests: 'ep-a'}, analysisEnabled: true});
    await S.waitState((x) => settled(x) && x.analysis.lastSuccessAt && stub.requests.length > 0, 'the first analysis', 90000);
    await sleep(4000);
    await S.waitState(settled, 'quiet after the first analysis', 60000);
    const channel = Object.values(fx.channels)[0].id;

    // The first round after the settings were saved has just run: the next change waits.
    const startedAt = Date.now();
    const requests = stub.requests.length;
    const a = await fx.post('alice', channel, `CHMARK TOPIC: Raised between two updates ${fx.runId}`);
    const held = await S.waitState((x) => x.analysis.waiting > 0 && x.analysis.nextAt, 'a change that waits', 20000);
    await sleep(8000);
    check('a change between two updates asks no model', stub.requests.length === requests, `${stub.requests.length - requests} requests`);
    check('the state says how much waits and until when', held.analysis.waiting >= 1 && held.analysis.nextAt > Date.now() && held.analysis.nextAt - startedAt < 70000, JSON.stringify({waiting: held.analysis.waiting, inSeconds: Math.round((held.analysis.nextAt - Date.now()) / 1000)}));
    await S.mainSection('dashboard');
    const text = await S.shell(`document.getElementById('boosted-analysis-status')?.innerText ?? ''`);
    check('the dashboard says so', /changed\. Next update at \d/.test(text) && text.includes('Refresh'), text.slice(0, 120));

    // It is analysed by itself when its time has come.
    await S.waitState((x) => settled(x) && has(a.id)(x), 'the update at its time', 90000);
    const waited = Date.now() - startedAt;
    check('the change is analysed at the next update', waited > 20000 && waited < 85000, `${Math.round(waited / 1000)} s after it was posted`);

    // Refresh does not wait.
    const b = await fx.post('alice', channel, `CHMARK TOPIC: Raised before a refresh ${fx.runId}`);
    await S.waitState((x) => x.analysis.waiting > 0, 'a second change that waits', 20000);
    const t0 = Date.now();
    await S.shell(`document.getElementById('boosted-refresh').click()`);
    await S.waitState((x) => settled(x) && has(b.id)(x), 'the refresh', 40000);
    check('Refresh updates at once', Date.now() - t0 < 30000, `${Math.round((Date.now() - t0) / 1000)} s`);

    // The setting can be changed, within its bounds.
    await S.saveSettings({updatesPerHour: 6});
    check('the setting is kept', (await S.state()).settings.updatesPerHour === 6);
    const refused = await S.saveSettings({updatesPerHour: 0}).then(() => false, () => true);
    check('a value out of bounds is refused', refused || (await S.state()).settings.updatesPerHour === 6);
} catch (e) {
    check('the probe ran to its end', false, String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try {
        cleanup(server.container);
    } catch { /* best effort */ }
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
