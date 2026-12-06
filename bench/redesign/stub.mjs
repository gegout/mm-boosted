// Deterministic stand-in for an OpenAI-compatible model endpoint. It derives its answer from
// markers in the messages it is sent (TOPIC:, ACTION:, DONE:, REQUEST:, DEADLINE:, urgent) and records every request,
// so a test can assert what left the application and how often.
import http from 'node:http';

export async function startStub() {
    const stub = {requests: [], mode: 'ok', modes: {}, slowMs: 20000, delayMs: 0, server: null, url: ''};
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
        if (want.includes('"sentiment"')) {
            const theirs = msgs.filter((m) => m.author !== me);
            const last = theirs[theirs.length - 1] || msgs[msgs.length - 1];
            const forced = msgs.map((m) => /TONE: (-?\d+)/.exec(m.text)).filter(Boolean).pop();
            if (forced) { // a test sets the score it wants read
                out.sentiment = {score: Number(forced[1]), label: 'Set by test', reason: 'Score given in the message', refs: [last.ref]};
            } else if (theirs.some((m) => /urgent|outage/i.test(m.text))) {
                out.sentiment = {score: -70, label: 'Stressed', reason: 'Reports an outage and asks for a call', refs: [theirs.find((m) => /urgent|outage/i.test(m.text)).ref]};
            } else if (theirs.some((m) => /budget/i.test(m.text))) {
                out.sentiment = {score: -20, label: 'Waiting', reason: 'Still waiting for numbers', refs: [last.ref]};
            } else {
                out.sentiment = {score: 40, label: 'Friendly', reason: 'Casual greeting', refs: [last.ref]};
            }
        }
        if (want.includes('"requests"')) {
            // REQUEST: and DEADLINE: markers, and two wordings no English pattern would catch.
            out.requests = [];
            for (const m of msgs) {
                if (m.author === me) {
                    continue;
                }
                const r = /REQUEST: (.+)$/.exec(m.text);
                if (r) {
                    out.requests.push({kind: 'request', summary: r[1].trim(), due: null, refs: [m.ref]});
                } else if (/peux-tu|pourrais-tu|kannst du/i.test(m.text)) {
                    out.requests.push({kind: 'request', summary: 'Asks you for something (not in English)', due: null, refs: [m.ref]});
                }
                const d = /DEADLINE: (.+?)(?: (\d{4}-\d{2}-\d{2}))?$/.exec(m.text);
                if (d) {
                    out.requests.push({kind: 'deadline', summary: d[1].trim(), due: d[2] || null, refs: [m.ref]});
                }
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
            // A request holds one or more conversations. For a single one, expose it the way
            // the checks read it.
            if (payload?.conversations?.length === 1) {
                payload.conversation = payload.conversations[0];
                payload.messages = payload.conversations[0].messages;
            }
            stub.requests.push({at: Date.now(), path: req.url, auth: req.headers.authorization || '', cookie: req.headers.cookie || '', model: body.model, system: body.messages?.find((m) => m.role === 'system')?.content || '', payload, raw});
            if (stub.delayMs) {
                await new Promise((r) => setTimeout(r, stub.delayMs));
            }
            // Behaviour can be set for everything (stub.mode) or per model name (stub.modes).
            const mode = stub.modes[body.model] || stub.mode;
            if (mode === 'slow') {
                await new Promise((r) => setTimeout(r, stub.slowMs));
            }
            if (mode === 'rate') {
                res.writeHead(429, {'Content-Type': 'application/json'});
                res.end('{"error":"rate limited"}');
                return;
            }
            if (mode === 'malformed' && payload?.conversations) {
                res.writeHead(200, {'Content-Type': 'application/json'});
                res.end(JSON.stringify({choices: [{message: {role: 'assistant', content: 'Sure! Here is what I found: {"conversations": [[[ not json'}}]}));
                return;
            }
            if (mode === 'fail') {
                res.writeHead(500, {'Content-Type': 'application/json'});
                res.end('{"error":"stub failure"}');
                return;
            }
            let content = '{"ok": true}';
            if (payload?.conversations) {
                const conversations = {};
                for (const c of payload.conversations) {
                    conversations[c.id] = answer({...payload, conversation: c, messages: c.messages});
                    if (mode === 'contradictory') {
                        // Claims that contradict the messages and each other: a source that does
                        // not exist, a source from another conversation, an action both open and done.
                        const first = c.messages[0].ref;
                        conversations[c.id].topics = [{title: 'CONTRADICT invented', summary: '', refs: ['m99999']}];
                        conversations[c.id].actions = [{task: 'CONTRADICT task', owner: null, due: null, status: 'open', refs: [first]}, {task: 'CONTRADICT task', owner: null, due: null, status: 'done', refs: [first]}];
                        conversations[c.id].importance = {score: 100, reason: 'CONTRADICT', refs: ['m99998']};
                    }
                }
                content = JSON.stringify({conversations});
            }
            res.writeHead(200, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({choices: [{message: {role: 'assistant', content}}]}));
        });
    });
    await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
    stub.url = `http://127.0.0.1:${stub.server.address().port}/v1`;
    stub.analysis = () => stub.requests.filter((r) => r.payload?.conversations);
    stub.close = () => new Promise((r) => stub.server.close(r));
    return stub;
}
