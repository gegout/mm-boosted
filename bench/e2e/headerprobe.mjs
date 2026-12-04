// The web app's product menu and history arrows are hidden in every window.
//   BENCH_COMPOSITOR=labwc node bench/e2e/headerprobe.mjs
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
const S = new Session({fx, stub, proxy, name: 'e2e-headerprobe'});
const LOOK = `JSON.stringify((() => { const h = document.getElementById('global-header'); if (!h) return {header: false}; const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; return {header: true, visibleButtons: [...h.querySelectorAll('button, a')].filter(shown).map((b) => (b.getAttribute('aria-label') || b.id || b.className || '').toString().slice(0, 40)), productMenu: shown(document.getElementById('product_switch_menu')), branding: [...document.querySelectorAll('[class*="ProductBranding"]')].some(shown), arrows: [...h.querySelectorAll('button[aria-label="Back"], button[aria-label="Forward"], [class*="HistoryButtons"]')].map((e) => [e.tagName, (e.getAttribute('aria-label') || e.className.toString()).slice(0, 50), shown(e)])}; })())`;
let ok = true;
try {
    S.freshProfile();
    await S.start();
    await S.loginUI('tester', fx.password);
    await S.waitMain();
    await S.waitState((x) => x.me && x.syncedAt, 'sync');
    await S.openFrom('main', 'dms');
    await S.openFrom('main', 'channels');
    await sleep(4000);
    if (process.argv.includes('--dump')) {
        console.log(await S.cdp.value(S.isServer, `(() => { const h = document.getElementById('global-header'); const c = h.cloneNode(true); c.querySelectorAll('svg').forEach((x) => x.remove()); return c.outerHTML.slice(0, 2500); })()`));
    }
    const targets = (await S.cdp.targets()).filter((t) => t.type === 'page' && S.isServer(t));
    for (const t of targets) {
        const r = JSON.parse(await S.cdp.value((x) => x.targetId === t.targetId, LOOK));
        const bad = !r.header || r.visibleButtons.some((b) => /product menu|^Back$|^Forward$/i.test(b)) || r.productMenu || r.branding || r.arrows.some((a) => a[2]);
        ok &&= !bad;
        console.log(bad ? 'FAIL' : 'ok  ', t.url.replace(/^https?:\/\/[^/]+/, ''), JSON.stringify(r));
    }
    ok &&= targets.length >= 3;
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
