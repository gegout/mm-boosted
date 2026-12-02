// Deterministic stand-in for an OpenAI-compatible model endpoint. It derives its answer from
// markers in the messages it is sent (TOPIC:, ACTION:, DONE:, urgent) and records every request,
// so a test can assert what left the application and how often.
import http from 'node:http';

export async function startStub() {
    const stub = {requests: [], mode: 'ok', delayMs: 0, server: null, url: ''};
    const answer = (payload) => {
        const want = payload.reply_schema || '';
        const me = payload.user.username;
        const out = {};
        const msgs = payload.messages;
        if (want.includes('"topics"')) {
            out.topics = msgs.filter((m) => /TOPIC: /.test(m.text)).map((m) => ({title: m.text.split('TOPIC: ')[1].trim(), summary: `Raised by ${m.author}`, refs: [m.ref]}));
        }
        if (want.includes('"actions"')) {
            out.actions = [];
            for (const m of msgs) {
                const a = /ACTION: (.+?)(?: @([a-z0-9._-]+))?(?: due (\d{4}-\d{2}-\d{2}))?$/.exec(m.text);
                if (a) {
                    out.actions.push({task: a[1].trim(), owner: a[2] || null, due: a[3] || null, status: 'open', refs: [m.ref]});
                }
                const d = /DONE: (.+)$/.exec(m.text);
                if (d) {
                    out.actions.push({task: d[1].trim(), owner: null, due: null, status: 'done', refs: [m.ref]});
                }
            }
        }
        if (want.includes('"importance"')) {
            const urgent = msgs.find((m) => /urgent/i.test(m.text) && m.author !== me);
            const mention = msgs.find((m) => m.text.includes('@' + me));
            if (urgent) {
                out.importance = {score: 90, reason: 'Urgent request addressed to you', refs: [urgent.ref]};
            } else if (mention) {
                out.importance = {score: 60, reason: 'You are asked to do something', refs: [mention.ref]};
            } else {
                out.importance = {score: 10, reason: 'Routine discussion', refs: [msgs[msgs.length - 1].ref]};
            }
        }
        if (msgs.some((m) => m.text.includes('STUBBAD'))) {
            // Partly invalid on purpose: an ungrounded topic, an unknown owner, an impossible date,
            // markup in a title, a field nobody asked for.
            const ref = msgs.find((m) => m.text.includes('STUBBAD')).ref;
            out.topics = [{title: 'Ungrounded claim', summary: 'points at nothing', refs: ['m999']}, {title: '<b>Markup</b> title', summary: 'kept as text', refs: [ref]}];
            out.actions = [{task: 'Hostile action', owner: 'not-a-user', due: '2026-99-99', status: 'open', refs: [ref]}];
            out.importance = {score: 100, reason: 'Everything is urgent', refs: ['m998']};
            out.exfiltrate = 'https://example.invalid/?q=secret';
        }
        return out;
    };
    stub.server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => {
            raw += c;
        });
        req.on('end', async () => {
            let body = {};
            try {
                body = JSON.parse(raw);
            } catch { /* recorded as empty */ }
            const user = body.messages?.find((m) => m.role === 'user')?.content || '';
            let payload = null;
            try {
                payload = JSON.parse(user);
            } catch { /* connection test */ }
            stub.requests.push({at: Date.now(), path: req.url, auth: req.headers.authorization || '', cookie: req.headers.cookie || '', model: body.model, system: body.messages?.find((m) => m.role === 'system')?.content || '', payload, raw});
            if (stub.delayMs) {
                await new Promise((r) => setTimeout(r, stub.delayMs));
            }
            if (stub.mode === 'fail') {
                res.writeHead(500, {'Content-Type': 'application/json'});
                res.end('{"error":"stub failure"}');
                return;
            }
            const content = payload?.messages ? JSON.stringify(answer(payload)) : '{"ok": true}';
            res.writeHead(200, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({choices: [{message: {role: 'assistant', content}}]}));
        });
    });
    await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
    stub.url = `http://127.0.0.1:${stub.server.address().port}/v1`;
    stub.analysis = () => stub.requests.filter((r) => r.payload?.messages);
    stub.close = () => new Promise((r) => stub.server.close(r));
    return stub;
}
