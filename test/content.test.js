'use strict';

require('./setupEnv');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const sharp = require('sharp');
const db = require('../db/database');
const userService = require('../services/userService');
const { sweep } = require('../services/content/contentService');
const { createLocalStorage } = require('../services/content/localStorage');
const { createContentRouter } = require('../routes/content');
const { applyRequestLimits } = require('../middleware/requestLimits');
const errorHandler = require('../middleware/errorHandler');
const { startApp, createUser } = require('./helpers/userApp');

// Shared images: who sees and uploads them, what is refused, and that files go with their rows.

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-content-'));
const storage = createLocalStorage(folder);
const servers = [];
let n = 0;
let admin; let ann; let bob;

/** A server with these settings, and a way to call it as someone. */
async function open(settings = {}) {
  const app = express();
  applyRequestLimits(app, { apiRateLimit: 0 });
  app.use(cookieParser());
  app.use('/api/content', createContentRouter({
    storage,
    settings: { uploads: 'public', review: 'none', maxFileMb: 1, userMb: 100, totalMb: 1000, dailyUploads: 0, ...settings },
  }));
  app.use(errorHandler);
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  const call = async (user, method, url, sent, headers = {}) => {
    const raw = Buffer.isBuffer(sent);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/content${url}`, {
      method,
      headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), ...(sent ? { 'Content-Type': raw ? 'image/png' : 'application/json' } : {}), ...headers },
      body: sent === undefined || raw ? sent : JSON.stringify(sent),
    });
    const data = Buffer.from(await res.arrayBuffer());
    let body; try { body = JSON.parse(data); } catch { body = null; }
    return { status: res.status, headers: res.headers, data, body };
  };
  const upload = async (user, file) => call(user, 'POST', '/', file ?? await picture());
  const share = async (user, details) => {
    const draft = await upload(user);
    assert.equal(draft.status, 201, draft.body?.error);
    return call(user, 'POST', `/${draft.body.id}/update`, { ...DETAILS, ...details });
  };
  return { call, upload, share };
}

const DETAILS = { title: 'Goblin cave', type: 'map', licence: 'cc-by-4.0', author: 'Ann', tags: ['Cave', 'cave', 'dark'], mayShare: true };
// Each one different: the same file twice is refused.
const picture = () => { n++; return sharp({ create: { width: 60, height: 40, channels: 3, background: { r: n % 256, g: n >> 8, b: 9 } } }).png().toBuffer(); };
const files = () => fs.readdirSync(folder);
const set = (user, column, value) => db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(value, user.id);

before(async () => {
  servers.push((await startApp()).server); // makes the tables
  admin = await createUser('admin', { isAdmin: true });
});
beforeEach(async () => {
  db.prepare('DELETE FROM content_items').run();
  db.prepare('DELETE FROM content_blocked').run();
  for (const f of files()) fs.unlinkSync(path.join(folder, f));
  n += 1;
  ann = await createUser(`ann_${n}`);
  bob = await createUser(`bob_${n}`);
  set(ann, 'trusted', 1);
  set(bob, 'trusted', 1);
});
after(() => {
  servers.forEach((s) => s.close());
  fs.rmSync(folder, { recursive: true, force: true });
});

test('an uploaded image is a draft of its owner until its details are in, then everyone trusted gets it', async () => {
  const { call, upload } = await open();
  const file = await picture();
  const draft = await upload(ann, file);
  assert.equal(draft.status, 201);
  assert.deepEqual([draft.body.status, draft.body.width, draft.body.height, draft.body.format], ['draft', 60, 40, 'png']);
  const url = `/${draft.body.id}`;
  for (const part of ['', '/file', '/thumbnail']) assert.equal((await call(bob, 'GET', url + part)).status, 404);
  assert.equal((await call(ann, 'GET', '/')).body.total, 0);

  assert.match((await call(ann, 'POST', `${url}/update`, { ...DETAILS, mayShare: false })).body.error, /Confirm that you may share/);
  assert.match((await call(ann, 'POST', `${url}/update`, { ...DETAILS, author: '' })).body.error, /name the author/);
  const shared = await call(ann, 'POST', `${url}/update`, DETAILS);
  assert.equal(shared.body.status, 'published');
  assert.deepEqual(shared.body.tags, ['cave', 'dark']);

  const seen = (await call(bob, 'GET', '/')).body;
  assert.equal(seen.total, 1);
  assert.equal(seen.data[0].title, 'Goblin cave');
  assert.equal(seen.data[0].owner.name, ann.username);
  assert.equal(seen.data[0].status, undefined, 'the state is for its owner');

  const got = await call(bob, 'GET', `${url}/file`);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.equal(require('node:crypto').createHash('sha256').update(got.data).digest('hex'), draft.body.sha256);
  assert.equal((await sharp((await call(bob, 'GET', `${url}/thumbnail`)).data).metadata()).format, 'webp');
  const again = await call(bob, 'GET', `${url}/file`, undefined, { 'If-None-Match': got.headers.get('etag'), 'Cache-Control': 'max-age=0' });
  assert.equal(again.status, 304);
});

test('only signed-in, trusted accounts see shared content', async () => {
  const { call } = await open();
  assert.equal((await call(null, 'GET', '/')).status, 401);
  set(bob, 'trusted', null);
  const refused = await call(bob, 'GET', '/');
  assert.deepEqual([refused.status, refused.body.code], [403, 'not_trusted']);
  set(bob, 'email_confirmed_at', '2026-01-01');
  assert.equal((await call(bob, 'GET', '/')).status, 200);
  set(bob, 'trusted', 0);
  set(bob, 'may_upload', 1);
  assert.equal((await call(bob, 'GET', '/')).status, 403, "an administrator's no counts whatever else is set");
});

test('who may upload: nobody, permitted accounts, or all but the stopped ones', async () => {
  const code = async (app, user) => (await app.upload(user)).body.code ?? 'ok';
  const off = await open({ uploads: 'off' });
  assert.equal(await code(off, admin), 'uploads_off');
  const permitted = await open({ uploads: 'permitted' });
  assert.equal(await code(permitted, ann), 'not_permitted');
  assert.equal((await permitted.call(ann, 'GET', '/options')).body.mayUpload, false);
  assert.equal((await permitted.call(bob, 'POST', '/setmayupload', { userID: ann.id, mayUpload: true })).status, 403);
  assert.equal((await permitted.call(admin, 'POST', '/setmayupload', { userID: ann.id, mayUpload: true })).status, 200);
  assert.equal(userService.list(1, ann.username).data[0].mayUpload, true);
  assert.equal(await code(permitted, ann), 'ok');
  assert.equal((await permitted.call(ann, 'GET', '/options')).body.mayUpload, true);
  const open_ = await open();
  assert.equal(await code(open_, bob), 'ok');
  set(bob, 'may_upload', 0);
  assert.equal(await code(open_, bob), 'uploads_blocked');
});

test('refused files leave nothing behind', async () => {
  const { upload, call } = await open();
  assert.equal((await upload(ann, Buffer.from('<svg/>'))).status, 400);
  const big = await upload(ann, Buffer.alloc(1024 * 1024 + 1));
  assert.deepEqual([big.status, big.body.code], [413, 'too_big']);
  // Without its size announced, it's counted while it's read.
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1024 * 1024 + 1)); c.close(); } });
  const port = servers.at(-1).address().port;
  const chunked = await fetch(`http://127.0.0.1:${port}/api/content`, { method: 'POST', duplex: 'half', body: stream, headers: { Authorization: `Bearer ${ann.token}`, 'Content-Type': 'image/png' } });
  assert.equal(chunked.status, 413);
  assert.equal((await call(ann, 'POST', '/', { not: 'an image' })).status, 415);
  const file = await picture();
  assert.equal((await upload(ann, file)).status, 201);
  assert.equal((await upload(ann, file)).body.code, 'duplicate');
  assert.equal(files().length, 2);
});

test('the space of an account and of the server, and the uploads a day', async () => {
  const oneKb = 1 / 1024;
  assert.equal((await (await open({ userMb: oneKb / 10 })).upload(ann)).body.code, 'user_full');
  assert.equal((await (await open({ totalMb: oneKb / 10 })).upload(ann)).body.code, 'server_full');
  const daily = await open({ dailyUploads: 2 });
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await daily.upload(ann)).status);
  assert.deepEqual(statuses, [201, 201, 429]);
  assert.equal((await daily.upload(bob)).status, 201, 'the limit is per account');
});

test('one upload at a time per account, and the refused one can be tried again', async () => {
  const { upload } = await open();
  const results = await Promise.all([upload(ann), upload(ann)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 503]);
  assert.equal((await upload(ann)).status, 201);
});

test('review: nobody, until the first approval, or always', async () => {
  const first = await open({ review: 'first' });
  const one = (await first.share(ann)).body;
  assert.equal(one.status, 'pending');
  assert.equal((await first.call(bob, 'GET', `/${one.id}`)).status, 404);
  assert.equal((await first.call(bob, 'GET', '/?status=pending')).status, 403);
  assert.equal((await first.call(admin, 'GET', '/?status=pending')).body.total, 1);
  assert.equal((await first.share(ann)).body.status, 'pending');
  assert.equal((await first.call(ann, 'POST', `/${one.id}/status`, { status: 'published' })).status, 403);
  assert.equal((await first.call(admin, 'POST', `/${one.id}/status`, { status: 'published' })).body.status, 'published');
  assert.equal((await first.share(ann)).body.status, 'published');

  const all = await open({ review: 'all' });
  assert.equal((await all.share(ann)).body.status, 'pending');
  assert.equal((await all.call(ann, 'POST', `/${one.id}/update`, DETAILS)).body.status, 'pending', 'an edit is looked at too');
});

test("a hidden image stays hidden when edited, and can't be brought back by deleting and uploading it", async () => {
  const { call, upload } = await open();
  const file = await picture();
  const { id } = (await upload(ann, file)).body;
  await call(ann, 'POST', `/${id}/update`, DETAILS);
  await call(admin, 'POST', `/${id}/status`, { status: 'hidden', reason: 'Not yours' });
  assert.equal((await call(bob, 'GET', `/${id}/file`)).status, 404);
  assert.equal((await call(ann, 'GET', `/${id}`)).body.statusReason, 'Not yours');
  assert.equal((await call(ann, 'POST', `/${id}/update`, DETAILS)).body.status, 'hidden');
  assert.equal((await call(ann, 'DELETE', `/${id}`)).status, 200);
  assert.equal((await upload(ann, file)).body.code, 'blocked');
});

test('reports: once per person, hidden at the limit, closed by an administrator', async () => {
  const { call, share } = await open({ autoHide: 2 });
  const { id } = (await share(ann)).body;
  const report = (user, body = { reason: 'copyright', text: 'From my book' }) => call(user, 'POST', `/${id}/report`, body);
  assert.match((await report(ann)).body.error, /your own/);
  assert.equal((await report(bob, { reason: 'nonsense' })).status, 400);
  assert.match((await report(bob, { reason: 'other' })).body.error, /Say what's wrong/);
  assert.equal((await report(bob)).status, 200);
  assert.equal((await report(bob)).body.code, 'reported');
  assert.equal((await call(bob, 'GET', '/reports')).status, 403);
  assert.equal((await call(bob, 'GET', '/options')).body.waiting, undefined);
  assert.deepEqual((await call(admin, 'GET', '/options')).body.waiting, { reported: 1, pending: 0 });
  const [reported] = (await call(admin, 'GET', '/reports')).body.data;
  assert.equal(reported.id, id);
  assert.deepEqual(reported.reports.map((r) => [r.reporter, r.reason, r.text]), [[bob.username, 'copyright', 'From my book']]);

  // Kept: it takes that many new reports to hide it, not one more.
  await call(admin, 'POST', `/${id}/status`, { status: 'published' });
  assert.equal((await call(admin, 'GET', '/reports')).body.total, 0);
  assert.equal((await report(bob)).status, 409, 'not again by the same person');
  const others = [];
  for (const name of ['cid', 'dee']) { const u = await createUser(`${name}_${n}`); set(u, 'trusted', 1); others.push(u); }
  await report(others[0], { reason: 'unsuitable' });
  assert.equal((await call(bob, 'GET', `/${id}`)).status, 200);
  await report(others[1], { reason: 'unsuitable' });
  assert.equal((await call(bob, 'GET', `/${id}/file`)).status, 404);
  assert.match((await call(ann, 'GET', `/${id}`)).body.statusReason, /Several people reported/);
  assert.equal((await call(ann, 'POST', `/${id}/update`, DETAILS)).body.status, 'hidden');
  userService.deleteUser(others[1].id);
  assert.deepEqual((await call(admin, 'GET', '/reports')).body.data[0].reports.map((r) => r.reporter), [others[0].username, null]);
});

test('an administrator lists everything, or one state', async () => {
  const { call, share, upload } = await open();
  const a = (await share(ann)).body;
  await upload(ann);
  await call(admin, 'POST', `/${a.id}/status`, { status: 'hidden' });
  await share(bob);
  const total = async (user, status) => { const r = await call(user, 'GET', `/?status=${status}`); return r.body.total ?? r.status; };
  assert.deepEqual([await total(admin, 'all'), await total(admin, 'hidden'), await total(admin, 'published')], [3, 1, 1]);
  assert.equal(await total(bob, 'all'), 403);
});

test('deleting: by the owner or an admin, with the files; an admin can block the file for good', async () => {
  const { call, share, upload } = await open();
  const own = (await share(ann)).body;
  assert.equal((await call(bob, 'DELETE', `/${own.id}`)).status, 403);
  assert.equal((await call(bob, 'POST', `/${own.id}/update`, DETAILS)).status, 403);
  assert.equal((await call(ann, 'DELETE', `/${own.id}?block=true`)).status, 403);
  assert.equal((await call(ann, 'DELETE', `/${own.id}`)).status, 200);
  assert.deepEqual(files(), []);
  const file = await picture();
  const bad = (await upload(ann, file)).body;
  assert.equal((await call(admin, 'DELETE', `/${bad.id}?block=true`)).status, 200);
  assert.equal((await upload(bob, file)).body.code, 'blocked');
});

test('finding: by words, tag, type and your own', async () => {
  const { call, share } = await open();
  await share(ann);
  await share(ann, { title: '100% orc', type: 'token', tags: ['orc'] });
  await share(bob, { title: 'Castle', tags: [] });
  const titles = async (query) => (await call(bob, 'GET', `/${query}`)).body.data.map((i) => i.title).sort();
  assert.deepEqual(await titles(''), ['100% orc', 'Castle', 'Goblin cave']);
  assert.deepEqual(await titles('?q=dark%20gob'), ['Goblin cave']);
  assert.deepEqual(await titles('?q=%25'), ['100% orc']);
  assert.deepEqual(await titles('?tag=ORC'), ['100% orc']);
  assert.deepEqual(await titles('?type=map'), ['Castle', 'Goblin cave']);
  assert.deepEqual(await titles('?mine=true'), ['Castle']);
  assert.equal((await call(bob, 'GET', '/?type=script')).status, 400);
});

test('the cleanup removes unfinished drafts and files without a row, and nothing else', async () => {
  const { share, upload } = await open();
  const kept = (await share(ann)).body;
  const draft = (await upload(ann)).body;
  await share(bob);
  userService.deleteUser(bob.id);
  fs.writeFileSync(path.join(folder, `${kept.id}.png.part`), 'x');
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'x');

  assert.deepEqual(await sweep(storage), { drafts: 0, files: 0 }, 'new files may still be getting their row');
  assert.equal(files().length, 8);
  await sweep(storage, Date.now() + 2 * 3600000);
  assert.equal(files().length, 5, "the deleted account's files and the cut-off one are gone");
  db.prepare("UPDATE content_items SET created_at = datetime('now', '-25 hours') WHERE id = ?").run(draft.id);
  await sweep(storage, Date.now() + 2 * 3600000);
  assert.deepEqual(files().sort(), [`${kept.id}.png`, `${kept.id}.thumb.webp`, 'notes.txt'].sort());
});
