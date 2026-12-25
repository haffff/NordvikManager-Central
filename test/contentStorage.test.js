'use strict';

require('./setupEnv');

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createLocalStorage } = require('../services/content/localStorage');
const { createS3Storage } = require('../services/content/s3Storage');
const { checkStorage } = require('../services/content/storage');
const { createContentRouter } = require('../routes/content');
const errorHandler = require('../middleware/errorHandler');
const { startApp, createUser } = require('./helpers/userApp');

// The storages for content files do the same: a folder, and an S3 bucket (played by a server
// here, in memory; it checks which key signed a request, not the signature).

const KEY_ID = 'key-1';
const objects = new Map(); // path → { data, type, at }
const s3 = { fail: null, open: false, seen: [] };
const xml = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/xml' }); res.end(`<?xml version="1.0"?>${body}`); };

const bucket = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://s3');
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const data = Buffer.concat(chunks);
  s3.seen.push({ method: req.method, url, headers: req.headers });
  if (s3.fail) return xml(res, s3.fail, '<Error><Code>Broken</Code></Error>');
  const signedBy = req.headers.authorization ?? url.searchParams.get('X-Amz-Credential') ?? '';
  if (!s3.open && !signedBy.includes(`${KEY_ID}/`)) return xml(res, 403, '<Error><Code>AccessDenied</Code><Message>No &amp; no</Message></Error>');
  if (!url.pathname.startsWith('/files')) return xml(res, 404, '<Error><Code>NoSuchBucket</Code></Error>');
  const name = url.pathname.slice('/files/'.length);
  if (!name) {
    // Two a page.
    const names = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get('prefix') ?? '')).sort();
    const from = Number((url.searchParams.get('continuation-token') ?? 'a&b0').slice(3));
    const more = from + 2 < names.length;
    return xml(res, 200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>a&amp;b${from + 2}</NextContinuationToken>` : ''}${
      names.slice(from, from + 2).map((k) => `<Contents><Key>${k}</Key><LastModified>${objects.get(k).at}</LastModified><Size>1</Size></Contents>`).join('')}</ListBucketResult>`);
  }
  if (req.method === 'PUT') {
    if (crypto.createHash('sha256').update(data).digest('hex') !== req.headers['x-amz-content-sha256']) return xml(res, 400, '<Error><Code>XAmzContentSHA256Mismatch</Code></Error>');
    objects.set(name, { data, type: req.headers['content-type'], at: new Date().toISOString() });
    return res.end();
  }
  if (req.method === 'DELETE') { objects.delete(name); return res.writeHead(204).end(); }
  const found = objects.get(name);
  if (!found) return xml(res, 404, '<Error><Code>NoSuchKey</Code></Error>');
  res.writeHead(200, { 'content-type': found.type, 'content-length': found.data.length });
  return res.end(found.data);
});

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-storage-'));
let endpoint;
const s3Storage = (settings) => createS3Storage({ endpoint, bucket: 'files', region: 'auto', keyId: KEY_ID, secret: 's', prefix: '', ...settings }, { retries: 0, timeoutMs: 2000 });
before(async () => {
  await new Promise((resolve) => bucket.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${bucket.address().port}`;
});
after(() => { bucket.closeAllConnections(); bucket.close(); fs.rmSync(folder, { recursive: true, force: true }); });

const newKey = (end = '.png') => crypto.randomUUID() + end;
const bytes = async (file) => { const chunks = []; for await (const c of file.stream) chunks.push(c); return Buffer.concat(chunks); };

for (const [name, create, stranger] of [
  ['a folder', () => createLocalStorage(folder), () => fs.writeFileSync(path.join(folder, 'notes.txt'), 'x')],
  ['a bucket', () => s3Storage(), () => objects.set('notes.txt', { data: Buffer.from('x'), at: new Date().toISOString() })],
  ['a bucket with a prefix and links', () => s3Storage({ prefix: 'central-1/', links: true }), () => objects.set(`central-2/${newKey()}`, { data: Buffer.from('x'), at: new Date().toISOString() })],
]) {
  describe(name, () => {
    let storage;
    before(() => { objects.clear(); storage = create(); });

    test('gives back what was stored, and replaces it', async () => {
      const key = newKey();
      const data = crypto.randomBytes(300000);
      await storage.put(key, Buffer.from('first'));
      await storage.put(key, data);
      const file = await storage.read(key);
      assert.equal(file.size, data.length);
      assert.ok((await bytes(file)).equals(data));
      await storage.remove(key);
    });

    test('has nothing for a missing file, and removing one is fine', async () => {
      assert.equal(await storage.read(newKey()), null);
      await storage.remove(newKey());
    });

    test('refuses a key that is not one of ours', async () => {
      for (const key of ['../x.png', 'x', `${crypto.randomUUID()}.exe`]) {
        await assert.rejects(async () => storage.put(key, Buffer.from('x')), /Not a content key/);
        await assert.rejects(async () => storage.read(key), /Not a content key/);
      }
    });

    test('lists all of its files, and only those', async () => {
      stranger();
      const keys = [newKey(), newKey('.thumb.webp'), newKey('.json'), newKey('.jpeg'), newKey('.webp')];
      for (const key of keys) await storage.put(key, Buffer.from('x'));
      const listed = await storage.list();
      assert.deepEqual(listed.map((f) => f.key).sort(), [...keys].sort());
      for (const file of listed) assert.ok(!file.partial && Math.abs(file.modifiedAt - Date.now()) < 60000);
      for (const key of keys) await storage.remove(key);
      assert.deepEqual(await storage.list(), []);
    });

    test('passes the check, which leaves nothing behind', async () => {
      await checkStorage(storage);
      assert.deepEqual(await storage.list(), []);
    });
  });
}

test('the check finds a bucket anyone can read, and a wrong bucket', async () => {
  s3.open = true;
  await assert.rejects(checkStorage(s3Storage()), /without a link/);
  s3.open = false;
  await assert.rejects(checkStorage(s3Storage({ bucket: 'nope' })), /storing a file: 404 NoSuchBucket/);
  await assert.rejects(checkStorage(s3Storage({ keyId: 'other' })), /403 AccessDenied No & no/);
  await assert.rejects(s3Storage({ bucket: 'nope' }).read(newKey()), { code: 'storage' }, 'not taken for a missing file');
});

test('incomplete S3 settings stop the start, naming what is wrong', () => {
  const start = (env) => {
    try {
      return execFileSync(process.execPath, ['-e', "console.log(JSON.stringify(require('./config/config').content.s3))"], {
        cwd: path.join(__dirname, '..'), stdio: 'pipe', encoding: 'utf8',
        env: { ...process.env, CONTENT_STORAGE: 's3', CONTENT_S3_ENDPOINT: 'https://x.test/', CONTENT_S3_BUCKET: 'b', CONTENT_S3_KEY_ID: 'k', CONTENT_S3_SECRET: 's', ...env },
      });
    } catch (error) { return error.stderr; }
  };
  assert.match(start({ CONTENT_S3_SECRET: '' }), /CONTENT_S3_SECRET is missing/);
  assert.match(start({ CONTENT_S3_ENDPOINT: 'https://x.test/b' }), /without the bucket/);
  const s = JSON.parse(start({ CONTENT_S3_PREFIX: '/one/' }).trim().split('\n').pop());
  assert.deepEqual([s.endpoint, s.prefix, s.region, s.links], ['https://x.test', 'one/', 'auto', false]);
});

test('files in a bucket come through this server; with direct links, GM servers are sent there', async (t) => {
  objects.clear();
  const users = await startApp();
  t.after(() => users.server.close());
  const ann = await createUser('annie');
  require('../db/database').prepare('UPDATE users SET trusted = 1 WHERE id = ?').run(ann.id);
  const open = async (storage) => {
    const app = express();
    app.use(cookieParser(), express.json());
    app.use('/api/content', createContentRouter({ storage, settings: { uploads: 'public', review: 'none', maxFileMb: 1, userMb: 100, totalMb: 100, dailyUploads: 0 } }));
    app.use(errorHandler);
    const server = app.listen(0);
    t.after(() => { server.closeAllConnections(); server.close(); });
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/content`;
    return Object.assign((url, options = {}) => fetch(`${base}${url}`, { redirect: 'manual', ...options, headers: { authorization: `Bearer ${ann.token}`, ...options.headers } }), { base });
  };
  const call = await open(s3Storage({ links: true }));
  const file = await require('sharp')({ create: { width: 60, height: 40, channels: 3, background: '#123' } }).png().toBuffer();
  const post = await call('/', { method: 'POST', body: file, headers: { 'content-type': 'image/png' } });
  assert.equal(post.status, 201);
  const { id, sha256, size } = await post.json();
  assert.equal(objects.size, 2);

  // As a GM server asks: Node's fetch calls itself a script in a page (Sec-Fetch-Mode).
  const sent = await new Promise((resolve, reject) => {
    http.get(`${call.base}/${id}/file`, { headers: { authorization: `Bearer ${ann.token}` } }, (res) => { res.resume(); resolve({ status: res.statusCode, headers: new Headers(res.headers) }); }).on('error', reject);
  });
  assert.equal(sent.status, 302);
  assert.equal(sent.headers.get('cache-control'), 'no-store');
  assert.equal(sent.headers.get('etag'), null);
  const link = new URL(sent.headers.get('location'));
  assert.equal(link.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(link.searchParams.get('response-content-type'), 'image/png');
  const arrived = Buffer.from(await (await fetch(link)).arrayBuffer());
  assert.deepEqual([arrived.length, crypto.createHash('sha256').update(arrived).digest('hex')], [size, sha256]);

  const noLinks = await open(s3Storage());
  for (const answer of [await call(`/${id}/file`, { headers: { origin: 'https://page.test' } }), await noLinks(`/${id}/file`)]) {
    assert.deepEqual([answer.status, answer.headers.get('content-type')], [200, 'image/png']);
    assert.ok(Buffer.from(await answer.arrayBuffer()).equals(arrived));
  }
  const thumbnail = await call(`/${id}/thumbnail`);
  assert.deepEqual([thumbnail.status, thumbnail.headers.get('content-type')], [200, 'image/webp']);

  s3.fail = 500;
  t.after(() => { s3.fail = null; });
  const other = await require('sharp')({ create: { width: 61, height: 40, channels: 3, background: '#124' } }).png().toBuffer();
  for (const answer of [await call(`/${id}/thumbnail`), await call('/', { method: 'POST', body: other, headers: { 'content-type': 'image/png' } })]) {
    assert.equal(answer.status, 503);
    assert.equal((await answer.json()).code, 'storage');
  }
  s3.fail = null;
  assert.equal((await (await call('/?mine=true&status=all')).json()).total, 1, 'nothing is left of an upload that could not be stored');

  assert.equal((await call(`/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal(objects.size, 0);
});
