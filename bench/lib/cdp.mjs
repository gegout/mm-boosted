// Minimal Chrome DevTools Protocol client over the browser-level WebSocket (loopback only).
import {sleep, now} from './util.mjs';

export class CDP {
    constructor(port) {
        this.port = port;
        this.id = 0;
        this.pending = new Map();
        this.listeners = new Set();
        this.sessions = new Map(); // targetId -> sessionId
    }

    static async connect(port, timeoutMs = 30000) {
        const c = new CDP(port);
        const start = now();
        for (;;) {
            try {
                const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
                c.ws = new WebSocket(v.webSocketDebuggerUrl);
                await new Promise((res, rej) => {
                    c.ws.onopen = res;
                    c.ws.onerror = rej;
                });
                break;
            } catch (e) {
                if (now() - start > timeoutMs) {
                    throw new Error(`CDP connect timeout on port ${port}`);
                }
                await sleep(15);
            }
        }
        c.connectedAt = now();
        c.ws.onmessage = (m) => {
            const d = JSON.parse(m.data);
            if (d.id && c.pending.has(d.id)) {
                const p = c.pending.get(d.id);
                c.pending.delete(d.id);
                p(d);
            } else if (d.method) {
                for (const l of c.listeners) {
                    l(d);
                }
            }
        };
        c.ws.onclose = () => {
            c.closed = true;
            for (const p of c.pending.values()) {
                p({error: {message: 'socket closed'}});
            }
            c.pending.clear();
        };
        return c;
    }

    send(method, params = {}, sessionId) {
        if (this.closed) {
            return Promise.resolve({error: {message: 'socket closed'}});
        }
        return new Promise((resolve) => {
            const id = ++this.id;
            this.pending.set(id, resolve);
            this.ws.send(JSON.stringify({id, method, params, sessionId}));
        });
    }

    on(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    async targets() {
        const r = await this.send('Target.getTargets');
        return r.result?.targetInfos || [];
    }

    async findTarget(match) {
        const pred = typeof match === 'function' ? match : (t) => t.url.includes(match);
        return (await this.targets()).find((t) => t.type === 'page' && pred(t));
    }

    async waitTarget(match, timeoutMs = 30000, pollMs = 20) {
        const start = now();
        for (;;) {
            const t = await this.findTarget(match);
            if (t) {
                return t;
            }
            if (now() - start > timeoutMs) {
                return null;
            }
            await sleep(pollMs);
        }
    }

    async session(targetId) {
        if (this.sessions.has(targetId)) {
            return this.sessions.get(targetId);
        }
        const r = await this.send('Target.attachToTarget', {targetId, flatten: true});
        if (!r.result) {
            throw new Error('attach failed: ' + JSON.stringify(r.error));
        }
        this.sessions.set(targetId, r.result.sessionId);
        return r.result.sessionId;
    }

    // Evaluate in the page matched by `match` (url substring, predicate or target info).
    async eval(match, expression, {awaitPromise = true, timeoutMs = 30000} = {}) {
        const t = typeof match === 'object' && match.targetId ? match : await this.findTarget(match);
        if (!t) {
            return {error: 'no-target'};
        }
        const s = await this.session(t.targetId);
        const r = await Promise.race([
            this.send('Runtime.evaluate', {expression, awaitPromise, returnByValue: true}, s),
            sleep(timeoutMs).then(() => ({error: {message: 'eval timeout'}})),
        ]);
        if (r.error) {
            return {error: r.error.message};
        }
        if (r.result.exceptionDetails) {
            return {error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text};
        }
        return {value: r.result.result.value};
    }

    async value(match, expression, opts) {
        const r = await this.eval(match, expression, opts);
        return r.error ? undefined : r.value;
    }

    // Poll an expression until it returns a truthy value. Returns {value, t} with t = monotonic ms.
    async waitFor(match, expression, {timeoutMs = 60000, pollMs = 25} = {}) {
        const start = now();
        for (;;) {
            const r = await this.eval(match, expression, {timeoutMs: 5000});
            if (!r.error && r.value) {
                return {value: r.value, t: now()};
            }
            if (now() - start > timeoutMs) {
                return {timeout: true, t: now(), last: r};
            }
            await sleep(pollMs);
        }
    }

    async sessionFor(match) {
        const t = typeof match === 'object' && match.targetId ? match : await this.findTarget(match);
        if (!t) {
            throw new Error('no target for ' + match);
        }
        return this.session(t.targetId);
    }

    async click(match, x, y) {
        const s = await this.sessionFor(match);
        await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y}, s);
        await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1}, s);
        await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1}, s);
    }

    async type(match, text) {
        const s = await this.sessionFor(match);
        await this.send('Input.insertText', {text}, s);
    }

    async key(match, key, {code = key, vk = 0, modifiers = 0} = {}) {
        const s = await this.sessionFor(match);
        const base = {key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers};
        if (key === 'Enter') {
            await this.send('Input.dispatchKeyEvent', {type: 'keyDown', text: '\r', unmodifiedText: '\r', ...base}, s);
        } else {
            await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...base}, s);
        }
        await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base}, s);
    }

    async screenshot(match, file) {
        const s = await this.sessionFor(match);
        const r = await this.send('Page.captureScreenshot', {format: 'png'}, s);
        if (r.result?.data) {
            const fs = await import('node:fs');
            fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
            return true;
        }
        return false;
    }

    close() {
        try {
            this.ws.close();
        } catch { /* ignore */ }
    }
}

// Connect to a Node inspector (main process, unpackaged builds only) and evaluate with require access.
export class NodeInspector {
    static async connect(port, timeoutMs = 20000) {
        const start = now();
        for (;;) {
            try {
                const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                const n = new NodeInspector();
                n.id = 0;
                n.pending = new Map();
                n.ws = new WebSocket(list[0].webSocketDebuggerUrl);
                await new Promise((res, rej) => {
                    n.ws.onopen = res;
                    n.ws.onerror = rej;
                });
                n.ws.onmessage = (m) => {
                    const d = JSON.parse(m.data);
                    if (d.id && n.pending.has(d.id)) {
                        n.pending.get(d.id)(d);
                        n.pending.delete(d.id);
                    }
                };
                return n;
            } catch (e) {
                if (now() - start > timeoutMs) {
                    throw new Error('node inspector connect timeout');
                }
                await sleep(50);
            }
        }
    }

    async eval(expression, timeoutMs = 30000) {
        const r = await Promise.race([new Promise((resolve) => {
            const id = ++this.id;
            this.pending.set(id, resolve);
            this.ws.send(JSON.stringify({id, method: 'Runtime.evaluate', params: {expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true}}));
        }), sleep(timeoutMs).then(() => ({error: {message: 'main-process eval timeout'}}))]);
        if (r.error) {
            return {error: r.error.message};
        }
        if (r.result.exceptionDetails) {
            return {error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text};
        }
        return {value: r.result.result.value};
    }

    close() {
        try {
            this.ws.close();
        } catch { /* ignore */ }
    }
}
