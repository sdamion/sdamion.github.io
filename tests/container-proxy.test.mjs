import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';

test('container hostname preserves HTTPS origins and proxies only approved routes', async () => {
    const calls = [];
    const upstream = createServer((req, res) => {
        calls.push({ path: req.url, origin: req.headers.origin });
        if (req.url.startsWith('/api/portfolio/images/')) {
            res.writeHead(200, { 'content-type': 'image/png' });
            res.end(Buffer.from([137, 80, 78, 71]));
        } else {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"ok":true}');
        }
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const previous = { TDSP_API_ORIGIN: process.env.TDSP_API_ORIGIN, PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN };
    process.env.TDSP_API_ORIGIN = `http://127.0.0.1:${upstream.address().port}`;
    process.env.PUBLIC_ORIGIN = 'https://info.seedorf.it';
    let server;
    const get = (path, headers = {}) => new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: server.address().port, path,
            headers: { Host: 'info.seedorf.it', ...headers } }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
    try {
        ({ server } = await import('../dev-server.mjs'));
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        assert.equal((await get('/')).status, 200);
        assert.equal((await get('/__health_proxy__')).status, 200);
        assert.equal((await get('/api/portfolio/auth/config', { Origin: 'https://info.seedorf.it' })).status, 200);
        assert.equal(calls.at(-1).origin, 'https://info.seedorf.it');
        const image = await get(`/api/portfolio/images/${'a'.repeat(64)}.png`);
        assert.equal(image.headers['content-type'], 'image/png');
        assert.deepEqual([...image.body], [137, 80, 78, 71]);
        const beforeRejected = calls.length;
        for (const [path, headers, status] of [
            ['/', { Host: 'attacker.example' }, 403],
            ['/', { Origin: 'https://attacker.example' }, 403],
            ['/', { Origin: 'http://info.seedorf.it' }, 403],
            ['/api/portfolio/images/not-a-hash.png', {}, 404],
            ['/api/portfolio/arbitrary', {}, 404],
            ['/.env', {}, 403],
        ]) assert.equal((await get(path, headers)).status, status, path);
        assert.equal(calls.length, beforeRejected);
    } finally {
        if (server?.listening) await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => upstream.close(resolve));
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});
