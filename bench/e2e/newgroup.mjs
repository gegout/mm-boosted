// A group conversation the user has just created is first shown by the web app at
// `/team/channels/<its name>`: the Direct messages window keeps it, and the Channels window
// is neither opened on it nor changed.
//   node bench/e2e/newgroup.mjs [--variant dev]
import fs from 'fs';
import path from 'path';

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
const S = new Session({fx, stub, proxy, variant: String(arg('variant', 'dev')), name: 'e2e-newgroup'});
const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const pathOf = async (kind) => S.cdp.value(await S.webView(kind), 'location.pathname');

try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(4000);
    const before = await pathOf('channels');

    // The group is made on the server; the page then does what the web app does after "Go" in
    // its dialog: it goes to the group under /channels/.
    const group = await fx.api('me', 'POST', '/channels/group', [fx.meId, fx.users.dave.id, fx.users.gina.id]);
    check('the group exists, named as groups are', /^[0-9a-f]{40}$/.test(group.name), String(group.name));
    const view = await S.webView('dms');
    const sid = await S.cdp.sessionFor(view);
    await S.cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16}, sid); // the user is at work in this window
    await S.cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16}, sid);
    await S.cdp.value(view, `(() => { history.pushState({}, '', ${JSON.stringify(`/${fx.team}/channels/${group.name}`)}); dispatchEvent(new PopStateEvent('popstate')); return true; })()`);
    let shown = '';
    for (let i = 0; i < 40 && !shown.endsWith(`/messages/${group.name}`); i++) {
        await sleep(500);
        shown = await pathOf('dms').catch(() => '');
    }
    check('the Direct messages window keeps the new group', shown.endsWith(`/messages/${group.name}`) || shown.endsWith(`/channels/${group.name}`), shown);
    await sleep(3000);
    const after = await pathOf('channels');
    check('the Channels window is left as it was', after === before, `${before} -> ${after}`);
    const log = fs.readFileSync(path.join(S.runDir, 'config', 'app', 'logs', 'main.log'), 'utf8');
    check('no window is said to have left its kind', !/left its kind of conversation|keeps leaving its kind/.test(log));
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
