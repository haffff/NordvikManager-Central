'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createFileFetcher, parseAddress, isPublicAddress } = require('../services/content/remoteFile');

// Fetching addresses users type: only from the public internet, within limits.

let server; let base; let hits = [];
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req);
    const [, kind, n] = req.url.split('/');
    if (kind === 'file') return res.writeHead(200, { ETag: '"v1"', 'Content-Type': 'image/png' }).end('picture');
    if (kind === 'hop') return res.writeHead(302, { Location: Number(n) ? `/hop/${n - 1}` : '/file' }).end();
    if (kind === 'to') return res.writeHead(302, { Location: decodeURIComponent(n) }).end();
    if (kind === 'endless') { const t = setInterval(() => res.write('x'.repeat(1000)), 1); res.on('close', () => clearInterval(t)); return undefined; }
    if (kind === 'slow') return undefined;
    if (kind === 'cut') { res.writeHead(200, { 'Content-Length': 100 }); res.write('x'); return setTimeout(() => res.destroy(), 20); }
    return res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const local = (more) => createFileFetcher({ transport: http, protocol: 'http:', isAllowed: () => true, ...more });
const codeOf = (promise) => promise.then(() => 'ok', (error) => error.code);

test('which addresses are public', () => {
  for (const no of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'fc00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'localhost', '']) {
    assert.equal(isPublicAddress(no), false, no);
  }
  for (const yes of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '2606:4700::1111', '2a00:1450:4001::200e']) assert.equal(isPublicAddress(yes), true, yes);
});

test('what may be typed as a link, and Dropbox share links as the file itself', () => {
  for (const no of ['cave.png', 'http://example.com/a.png', 'ftp://example.com/a', 'https://me:pw@example.com/a.png', 'https://example.com:22/a', 'file:///etc/passwd']) {
    assert.throws(() => parseAddress(no), { code: 'bad_address' }, no);
  }
  assert.equal(parseAddress('https://example.com:8443/a b.png#x'), 'https://example.com:8443/a%20b.png');
  assert.equal(parseAddress('https://www.dropbox.com/scl/fi/abc/cave.png?rlkey=k&st=1&dl=0'), 'https://www.dropbox.com/scl/fi/abc/cave.png?rlkey=k&st=1&dl=1');
  assert.equal(parseAddress('https://dropbox.com/s/abc/cave.png'), 'https://dropbox.com/s/abc/cave.png?dl=1');
});

test('a file, or only what its headers say', async () => {
  const file = await local()(`${base}/file`, { maxBytes: 100 });
  assert.deepEqual([file.data.toString(), file.size, file.tag, file.type], ['picture', 7, '"v1"', 'image/png']);
  const head = await local()(`${base}/file`, { headersOnly: true });
  assert.deepEqual([head.data, head.size, head.tag], [null, null, '"v1"'], 'a size the host does not say is null');
  assert.equal(hits.at(-1).headers.cookie, undefined);
});

test('nothing private is connected to: by name, by address, or through a redirect', async () => {
  hits = [];
  const strict = createFileFetcher({ transport: http, protocol: 'http:' });
  for (const host of ['localhost', '127.0.0.1', '[::1]', '2130706433', '0x7f.1']) {
    assert.equal(await codeOf(strict(`http://${host}:${server.address().port}/file`, { maxBytes: 100 })), 'bad_address', host);
  }
  assert.equal(hits.length, 0);
  // The first address is allowed, the one it redirects to isn't.
  let asked = 0;
  const once = local({ isAllowed: () => ++asked === 1 });
  assert.equal(await codeOf(once(`${base}/to/${encodeURIComponent(`${base}/file`)}`, { maxBytes: 100 })), 'bad_address');
  assert.equal(hits.length, 1);
  assert.equal(await codeOf(local()(`${base}/to/${encodeURIComponent('file:///etc/passwd')}`, { maxBytes: 100 })), 'bad_address');
});

test('limits: redirects, size, time, and what is no file', async () => {
  assert.equal(await codeOf(local()(`${base}/hop/2`, { maxBytes: 100 })), 'ok');
  assert.equal(await codeOf(local()(`${base}/hop/3`, { maxBytes: 100 })), 'unreachable');
  assert.equal(await codeOf(local()(`${base}/file`, { maxBytes: 6 })), 'too_big');
  assert.equal(await codeOf(local()(`${base}/endless`, { maxBytes: 5000 })), 'too_big');
  assert.equal(await codeOf(local({ totalMs: 200 })(`${base}/slow`, { maxBytes: 100 })), 'unreachable');
  assert.equal(await codeOf(local({ totalMs: 200 })(`${base}/endless`, { maxBytes: 1e9 })), 'unreachable');
  assert.equal(await codeOf(local()(`${base}/cut`, { maxBytes: 100 })), 'unreachable');
  assert.equal(await codeOf(local()(`${base}/gone`, { maxBytes: 100 })), 'unreachable');
  assert.equal(await codeOf(local()('http://localhost:65531/x', { maxBytes: 100 })), 'unreachable');
});
