// "user_updated" events about other people are held back in a Mattermost view and handed to
// the web app together: the view stays in step with the server (no reconnection), and the
// profiles arrive, the latest of each, at the next round.
//   node bench/e2e/userupdates.mjs [--variant dev]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const EVERY_MS = 20000;
process.env.MM_BOOSTED_USER_UPDATES_EVERY_MS = String(EVERY_MS);
process.env.MM_BOOSTED_LISTENER_ALWAYS = '1'; // the view under test stays awake
const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-userupdates'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    const view = await S.mainView();
    const inView = async (expr) => {
        const r = await S.cdp.eval(view, expr);
        if (r.error) {
            throw new Error(`in the view: ${r.error} (${expr.slice(0, 80)})`);
        }
        return r.value;
    };
    const alice = fx.name('alice');
    const nickname = `JSON.stringify(Object.values(window.store.getState().entities.users.profiles).find((p) => p.username === ${JSON.stringify(alice)})?.nickname ?? null)`;
    const stats = async () => JSON.parse(await inView('JSON.stringify(window.mmBoostedUserUpdates ? window.mmBoostedUserUpdates() : null)'));
    for (let i = 0; i < 60 && !(await inView('Boolean(window.store && window.store.getState().entities.users.currentUserId)').catch(() => false)); i++) {
        await sleep(500);
    }
    await sleep(3000);
    const before = await stats();
    check('the view carries the filter', Boolean(before) && before.off === '', JSON.stringify(before));

    // Three changes of one person's profile in a row: held, not shown yet.
    const startedAt = Date.now();
    for (const n of ['One', 'Two', 'Three']) {
        await fx.api('alice', 'PUT', '/users/me/patch', {nickname: `Held ${n} ${fx.runId}`});
        await sleep(700);
    }
    await sleep(2500);
    const held = await stats();
    const early = JSON.parse(await inView(nickname));
    check('updates about someone else are held back', held.held - before.held >= 3 && held.waiting >= 1 && held.rounds === before.rounds, JSON.stringify(held));
    check('the web app has not worked on them yet', !String(early).includes('Held'), String(early));

    // The view is still in step with the server: the next message arrives live, no reconnection.
    const channel = Object.values(fx.channels)[0].id;
    const post = await fx.post('bob', channel, `after the held updates ${fx.runId}`);
    let live = false;
    for (let i = 0; i < 20 && !live; i++) {
        await sleep(500);
        live = await inView(`Boolean(window.store.getState().entities.posts.posts[${JSON.stringify(post.id)}])`);
    }
    const log = (await import('fs')).readFileSync(`${S.runDir}/app.log`, 'utf8');
    check('the view stays in step with the server', live && !/missed websocket event/.test(log), JSON.stringify({live, missed: /missed websocket event/.test(log)}));

    // At the next round the latest profile is there, in one go.
    let late = early;
    for (let i = 0; i < 80 && !String(late).includes('Held Three'); i++) {
        await sleep(500);
        late = JSON.parse(await inView(nickname));
    }
    const after = await stats();
    const waited = Date.now() - startedAt;
    check('the latest profile is handed over at the next round', String(late).includes('Held Three') && waited > EVERY_MS - 6000, `${late} after ${Math.round(waited / 1000)} s`);
    check('in one go', after.rounds === before.rounds + 1 && after.waiting === 0 && after.off === '', JSON.stringify(after));

    // An update about the user themselves is not held.
    const mine = await stats();
    await fx.api('me', 'PUT', '/users/me/patch', {position: `Own ${fx.runId}`});
    await sleep(3000);
    const own = await inView(`window.store.getState().entities.users.profiles[window.store.getState().entities.users.currentUserId].position`);
    check('an update about the user passes at once', String(own).includes('Own') && (await stats()).held === mine.held, String(own));
    await fx.api('me', 'PUT', '/users/me/patch', {position: ''});
    await fx.api('alice', 'PUT', '/users/me/patch', {nickname: ''});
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
