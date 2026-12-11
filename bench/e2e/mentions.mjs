// "Needs my reply" lists the conversations in which the server counts unread mentions of the
// user, with no model at work: a mention in a channel, a direct message; gone once read.
//   node bench/e2e/mentions.mjs [--variant dev]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const arg = (n, d) => (process.argv.includes('--' + n) ? (process.argv[process.argv.indexOf('--' + n) + 1] ?? true) : d);
const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-mentions'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const rows = () => S.shell(`[...document.querySelectorAll('#boosted-mentions > li')].map((e) => ({channel: e.dataset.channelId, title: e.querySelector('.boosted-item__title').innerText, badge: e.querySelector('.boosted-mention__badge').innerText, quote: e.querySelector('.boosted-request__quote')?.innerText ?? '', post: e.querySelector('.boosted-source')?.dataset.postId ?? null}))`);

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.mainSection('dashboard');
    const before = (await S.state()).mentioned.map((m) => m.channelId);
    const channel = Object.values(fx.channels).map((c) => c.id).find((id) => !before.includes(id));

    const post = await fx.post('alice', channel, `@tester can you confirm the date? ${fx.runId}`);
    const state = await S.waitState((x) => x.mentioned.some((m) => m.channelId === channel), 'the mention in the state', 20000);
    const entry = state.mentioned.find((m) => m.channelId === channel);
    check('a mention in a channel is listed, no model asked', entry.mentions === 1 && entry.postId === post.id && !entry.direct && stub.requests.length === 0, JSON.stringify({mentions: entry.mentions, post: entry.postId === post.id, requests: stub.requests.length}));
    await sleep(1500); // the page draws the state a moment after it has it
    const row = (await rows()).find((r) => r.channel === channel);
    check('the dashboard shows it under "Needs my reply"', Boolean(row) && row.badge === '@1' && row.quote.includes('can you confirm the date') && row.post === post.id, JSON.stringify(row));
    const count = await S.shell(`document.querySelector('.boosted-dashboard__reply .boosted-count').innerText`);
    check('the count of the rubric includes it', Number(count) >= 1, count);
    const shown = await rows();
    check('it is the first of the rubric', state.mentioned[0].channelId === channel && shown[0]?.channel === channel, JSON.stringify({state: state.mentioned.slice(0, 3).map((m) => [m.name, m.at, m.mentions]), rows: shown.slice(0, 3).map((r) => r.title), n: shown.length}));

    await fx.api('me', 'POST', '/channels/members/me/view', {channel_id: channel});
    await S.waitState((x) => !x.mentioned.some((m) => m.channelId === channel), 'the mention read', 20000);
    check('it leaves once the conversation is read', !(await rows()).some((r) => r.channel === channel));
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
