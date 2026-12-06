// The web app's navigation columns are hidden in the list windows, and stay hidden when the
// web app no longer uses the names the style rule knows: the probe renames them in the page and
// expects the columns to be found again by what they are.
//   BENCH_COMPOSITOR=labwc node bench/e2e/sidebarprobe.mjs [--dump]
import {FIXTURES} from '../lib/app.mjs';
import {buildFixture, cleanup} from './fixture.mjs';
import {startProxy} from './proxy.mjs';
import {startStub} from '../redesign/stub.mjs';
import {Session, sleep} from './lib.mjs';

const server = FIXTURES.light.servers[0];
const u = new URL(server.url);
const fx = await buildFixture({url: server.url.replace(/\/+$/, ''), container: server.container});
const proxy = await startProxy({targetHost: u.hostname, targetPort: Number(u.port), port: 18065});
const stub = await startStub();
const S = new Session({fx, stub, proxy, name: 'e2e-sidebarprobe'});

// What is on screen at the left: conversation and team links that can be seen, where the text
// box starts, and what the application marked.
const LOOK = `JSON.stringify((() => {
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const paths = [...document.querySelectorAll('a[href]')].filter(seen).map((a) => [new URL(a.href, location.href).pathname, Math.round(a.getBoundingClientRect().right)]);
    const box = document.querySelector('textarea, [contenteditable="true"]');
    return {
        watching: Boolean(window.mmBoostedSidebars),
        navLinks: paths.filter(([p, right]) => /^\\/[^/]+\\/(channels|messages)\\/[^/]+\\/?$/.test(p) && right < innerWidth * 0.45).length,
        teamLinks: paths.filter(([p, right]) => /^\\/[^/]+\\/?$/.test(p) && right <= 120).length,
        textLeft: box ? Math.round(box.getBoundingClientRect().left) : null,
        known: [...document.querySelectorAll('#SidebarContainer, #sidebar-left, .team-sidebar, #team_sidebar')].map((e) => e.id || e.className.toString().slice(0, 30)),
        marked: [...document.querySelectorAll('[data-mm-boosted-hidden]')].map((e) => [e.getAttribute('data-mm-boosted-hidden'), e.tagName, (e.id || e.className.toString()).slice(0, 40)]),
    };
})())`;

// The web app as it would be after renaming its navigation: no element keeps a name the style
// rule knows, at any depth of the columns.
const RENAME = `(() => {
    let n = 0;
    for (const e of document.querySelectorAll('#SidebarContainer, #sidebar-left, .team-sidebar, #team_sidebar')) {
        for (const x of [e, ...e.querySelectorAll('*')]) {
            if (x.id) { x.id = 'renamed-' + (++n); }
            if (typeof x.className === 'string' && x.className) { x.className = x.className.split(/\\s+/).map((c) => 'zz-' + c).join(' '); }
        }
    }
    return n;
})()`;

let ok = true;
const check = (cond, text, detail) => {
    ok &&= Boolean(cond);
    console.log(cond ? 'ok  ' : 'FAIL', text, detail === undefined ? '' : JSON.stringify(detail));
};
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(6000);
    const all = (await S.cdp.targets()).filter((t) => t.type === 'page' && S.isServer(t));
    const lists = [];
    for (const t of all) {
        const r = JSON.parse(await S.cdp.value((x) => x.targetId === t.targetId, LOOK));
        if (r.watching) {
            lists.push(t);
        }
    }
    check(lists.length === 2, 'two list windows run the watcher', lists.length);
    for (const t of lists) {
        const is = (x) => x.targetId === t.targetId;
        const where = t.url.replace(/^https?:\/\/[^/]+/, '');
        const before = JSON.parse(await S.cdp.value(is, LOOK));
        if (process.argv.includes('--dump')) {
            console.log(where, JSON.stringify(before));
        }
        check(before.navLinks === 0 && before.teamLinks === 0, `${where}: no navigation column is shown`, before);
        check(before.marked.length === 0, `${where}: nothing but the known columns had to be hidden`, before.marked);
        check(before.known.length > 0, `${where}: the known names are present (the rename below means something)`, before.known);

        const renamed = await S.cdp.value(is, RENAME);
        const exposed = JSON.parse(await S.cdp.value(is, LOOK));
        check(renamed > 0 && exposed.known.length === 0, `${where}: names changed`, {renamed, left: exposed.known});
        await sleep(6000);
        const after = JSON.parse(await S.cdp.value(is, LOOK));
        check(after.navLinks === 0 && after.teamLinks === 0, `${where}: the renamed columns are hidden again`, after);
        check(after.marked.some((m) => m[0] === 'channels'), `${where}: the channel column was recognised`, after.marked);
        check(after.textLeft !== null && before.textLeft !== null && Math.abs(after.textLeft - before.textLeft) <= 2, `${where}: the conversation is where it was`, {before: before.textLeft, after: after.textLeft});
    }
} catch (e) {
    ok = false;
    console.log(String(e.stack).slice(0, 600));
} finally {
    await S.stop();
    await proxy.close();
    await stub.close();
    try { cleanup(server.container); } catch { /* best effort */ }
}
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
