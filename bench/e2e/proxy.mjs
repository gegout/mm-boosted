// An HTTP forward proxy for the application under test, started with --proxy-server. Everything
// the application's browser session sends (pages, REST calls, the web app's websocket) passes
// through it, so its route to the mock server can be cut, slowed and restored without touching
// the server or the accounts the harness uses to check outcomes. Any other destination is
// refused, which also enforces that the application talks to the mock server only.
// Not covered: the main process's own websocket to the server and its calls to model endpoints,
// which do not use the browser session.
import http from 'node:http';
import net from 'node:net';

export async function startProxy({targetHost, targetPort, port}) {
    const proxy = {mode: 'pass', delayMs: 0, sockets: new Set(), requests: 0, refused: [], bytesUp: 0, bytesDown: 0, port};
    const allowed = (host, p) => host === targetHost && Number(p || 80) === targetPort;
    const later = (fn) => (proxy.delayMs ? setTimeout(fn, proxy.delayMs) : fn());
    const track = (s) => {
        proxy.sockets.add(s);
        s.on('close', () => proxy.sockets.delete(s));
        s.on('error', () => {});
        return s;
    };
    const server = http.createServer((req, res) => {
        track(req.socket);
        let url;
        try {
            url = new URL(req.url);
        } catch {
            res.writeHead(400).end();
            return;
        }
        if (proxy.mode === 'down') {
            req.socket.destroy();
            return;
        }
        if (!allowed(url.hostname, url.port)) {
            proxy.refused.push(url.host);
            res.writeHead(403).end('refused by the test relay');
            return;
        }
        proxy.requests++;
        const headers = {...req.headers};
        delete headers['proxy-connection'];
        const up = http.request({host: targetHost, port: targetPort, method: req.method, path: url.pathname + url.search, headers}, (r) => {
            later(() => {
                if (res.destroyed) {
                    return;
                }
                res.writeHead(r.statusCode, r.headers);
                r.on('data', (d) => {
                    proxy.bytesDown += d.length;
                    res.write(d);
                });
                r.on('end', () => res.end());
            });
        });
        track(up.on('socket', (s) => track(s)));
        up.on('error', () => res.destroy());
        req.on('data', (d) => {
            proxy.bytesUp += d.length;
            up.write(d);
        });
        req.on('end', () => up.end());
    });
    // Websockets (and anything else tunnelled) arrive as CONNECT.
    server.on('connect', (req, client, head) => {
        track(client);
        const [host, p] = req.url.split(':');
        if (proxy.mode === 'down' || !allowed(host, p)) {
            if (proxy.mode !== 'down') {
                proxy.refused.push(req.url);
            }
            client.destroy();
            return;
        }
        const upstream = track(net.connect(targetPort, targetHost, () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head?.length) {
                upstream.write(head);
            }
            client.on('data', (d) => {
                proxy.bytesUp += d.length;
                upstream.write(d);
            });
            upstream.on('data', (d) => {
                proxy.bytesDown += d.length;
                later(() => !client.destroyed && client.write(d));
            });
        }));
        const end = () => {
            client.destroy();
            upstream.destroy();
        };
        client.on('close', end);
        upstream.on('close', end);
    });
    // Chromium also sends websocket upgrades for plain http as ordinary proxied requests.
    server.on('upgrade', (req, client, head) => {
        track(client);
        let url;
        try {
            url = new URL(req.url);
        } catch {
            client.destroy();
            return;
        }
        if (proxy.mode === 'down' || !allowed(url.hostname, url.port)) {
            client.destroy();
            return;
        }
        const upstream = track(net.connect(targetPort, targetHost, () => {
            const headers = Object.entries(req.headers).filter(([k]) => k !== 'proxy-connection').map(([k, v]) => `${k}: ${v}`).join('\r\n');
            upstream.write(`${req.method} ${url.pathname}${url.search} HTTP/1.1\r\n${headers}\r\n\r\n`);
            if (head?.length) {
                upstream.write(head);
            }
            client.on('data', (d) => {
                proxy.bytesUp += d.length;
                upstream.write(d);
            });
            upstream.on('data', (d) => {
                proxy.bytesDown += d.length;
                later(() => !client.destroyed && client.write(d));
            });
        }));
        const end = () => {
            client.destroy();
            upstream.destroy();
        };
        client.on('close', end);
        upstream.on('close', end);
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
    proxy.arg = `--proxy-server=http://127.0.0.1:${port}`;
    proxy.cut = () => {
        proxy.mode = 'down';
        for (const s of proxy.sockets) {
            s.destroy();
        }
    };
    proxy.restore = () => {
        proxy.mode = 'pass';
        proxy.delayMs = 0;
    };
    proxy.close = () => new Promise((r) => {
        proxy.cut();
        server.close(r);
        setTimeout(r, 1000);
    });
    return proxy;
}
