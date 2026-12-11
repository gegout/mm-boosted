// A Mattermost view whose script does not return: does the application notice by itself, say
// in its log where the script is, leave alone a view that comes back, and load again one that
// does not?
//   MM_BOOSTED_UNRESPONSIVE_MS=20000 node bench/e2e/stuckprobe.mjs [--variant dev]
import fs from 'node:fs';

import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

process.env.MM_BOOSTED_UNRESPONSIVE_MS ||= '20000';
process.env.MM_BOOSTED_STARTING_MS ||= '5000'; // the view under test has only just loaded
process.env.MM_BOOSTED_PREPARE_AFTER_MS ||= '1000'; // and is made busy at once
const GIVE_UP = Number(process.env.MM_BOOSTED_UNRESPONSIVE_MS);
const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-stuckprobe'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const logSince = (from) => fs.readFileSync(S.app.logFile).subarray(from).toString('utf8');
const spin = (ms) => `setTimeout(() => { const until = Date.now() + ${ms}; function spinForTheProbe() { let n = 0; while (Date.now() < until) { n++; } return n; } spinForTheProbe(); }, 50); 1`;

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    const dm = fx.dms.alice.id;
    await fx.post('alice', dm, 'STUCK a message to open');
    const {view} = await S.openEntry('dms', dm, 'STUCK a message');
    await sleep(2000);
    const path = await S.cdp.value(view, 'location.pathname');

    // 1. A script that is busy for a while and then returns.
    let from = fs.statSync(S.app.logFile).size;
    await S.cdp.value(view, spin(Math.round(GIVE_UP * 0.6)));
    await sleep(Math.round(GIVE_UP * 0.6) + 6000);
    let text = logSince(from);
    check('a busy view is noticed without anybody touching it', text.includes('a view stopped responding'));
    check('the log says where its script is', /stopped responding is in[\s\S]{0,200}spinForTheProbe/.test(text), (text.match(/spinForTheProbe [^'"\n]*/) ?? [''])[0]);
    check('a view that answers again is left alone', text.includes('the view responds again') && !text.includes('it is loaded again'));
    check('the view still works afterwards', await S.cdp.value(view, '1 + 1') === 2);

    // 2. A script that does not return.
    from = fs.statSync(S.app.logFile).size;
    await S.cdp.value(view, spin(10 * 60 * 1000));
    await sleep(GIVE_UP + 25000);
    text = logSince(from);
    check('a view that stays busy is loaded again', text.includes('it is loaded again'));
    const dmsView = await S.webView('dms');
    const back = await S.cdp.waitFor(dmsView, `!!document.getElementById('post_textbox')`, {timeoutMs: 40000}).catch((e) => ({timeout: String(e.message)}));
    check('it comes back with its conversation', !back.timeout && await S.cdp.value(dmsView, 'location.pathname') === path, String(back.timeout ?? ''));
    await sleep(GIVE_UP + 10000);
    check('and is not taken for stuck again', !logSince(from).split('it is loaded again').slice(2).length && (logSince(from).match(/a view stopped responding/g) ?? []).length === 1);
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
