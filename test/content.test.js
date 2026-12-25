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
const http = require('node:http');
const { checkLinks } = require('../services/content/links');
const { createFileFetcher, parseAddress } = require('../services/content/remoteFile');
const { createLocalStorage } = require('../services/content/localStorage');
const { createContentRouter } = require('../routes/content');
const { applyRequestLimits } = require('../middleware/requestLimits');
const errorHandler = require('../middleware/errorHandler');
const { startApp, createUser } = require('./helpers/userApp');

// Shared images: who sees and uploads them, what is refused, and that files go with their rows.

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-content-'));
const storage = createLocalStorage(folder);
const servers = [];
// Links lead to a server here, which plays someone's own: what it answers is in `remote`.
const fetchFile = createFileFetcher({ transport: http, protocol: 'http:', isAllowed: () => true });
const remote = { data: Buffer.alloc(0), status: 200, headers: {}, asked: 0 };
let cave;
let n = 0;
let admin; let ann; let bob;

/** A server with these settings, and a way to call it as someone. */
async function open(settings = {}) {
  const app = express();
  applyRequestLimits(app, { apiRateLimit: 0 });
  app.use(cookieParser());
  app.use('/api/content', createContentRouter({
    storage, fetchFile, readAddress: (text) => parseAddress(text, { protocol: 'http:' }),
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
  const elsewhere = http.createServer((_req, res) => { remote.asked++; res.writeHead(remote.status, { 'Content-Length': remote.data.length, ...remote.headers }).end(remote.data); }).listen(0);
  servers.push(elsewhere);
  await new Promise((resolve) => elsewhere.once('listening', resolve));
  cave = `http://localhost:${elsewhere.address().port}/cave.png`;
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

// ── links ───────────────────────────────────────────────────────────────────

const answer = (data, { status = 200, headers = {} } = {}) => Object.assign(remote, { data, status, headers, asked: 0 });
const age = (id, sql) => db.prepare(`UPDATE content_items SET ${sql} WHERE id = ?`).run(id);
const DAY_OLD = "link_checked_at = datetime('now', '-25 hours')";
const stateOf = (id) => db.prepare('SELECT link_state FROM content_items WHERE id = ?').pluck().get(id);

async function shareLink(app, user = ann) {
  answer(await picture(), { headers: { ETag: `"${n}"` } });
  const draft = await app.call(user, 'POST', '/link', { url: cave });
  assert.equal(draft.status, 201, draft.body?.error);
  return (await app.call(user, 'POST', `/${draft.body.id}/update`, DETAILS)).body;
}

test('a link is checked like an upload, and only its thumbnail is kept', async () => {
  const app = await open();
  const item = await shareLink(app);
  assert.deepEqual([item.status, item.format, item.width, item.link.url, item.link.state], ['published', 'png', 60, cave, 'ok']);
  assert.equal(item.sha256, require('node:crypto').createHash('sha256').update(remote.data).digest('hex'));
  assert.deepEqual(files(), [`${item.id}.thumb.webp`]);
  const { usedBytes, links } = (await app.call(ann, 'GET', '/options')).body;
  assert.deepEqual([usedBytes, links], [fs.statSync(path.join(folder, files()[0])).size, 1]);
  assert.equal((await app.call(bob, 'GET', `/${item.id}/thumbnail`)).status, 200);
  const passed = await app.call(bob, 'GET', `/${item.id}/file`);
  assert.deepEqual([passed.headers.get('content-type'), passed.data.equals(remote.data)], ['image/png', true]);

  assert.equal((await app.call(ann, 'POST', '/link', { url: cave })).body.code, 'duplicate');
  assert.equal((await app.upload(ann, remote.data)).body.code, 'duplicate');
});

test('links that are refused', async () => {
  const app = await open({ userLinks: 1 });
  const refused = async (url = cave) => { const r = await app.call(ann, 'POST', '/link', { url }); return [r.status, r.body.code]; };
  assert.deepEqual(await refused('cave.png'), [400, 'bad_link']);
  answer(Buffer.from('<html>'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  assert.deepEqual(await refused(), [400, 'bad_link']);
  answer(Buffer.from('nothing'), { status: 404 });
  assert.deepEqual(await refused(), [400, 'link_unreachable']);
  answer(Buffer.alloc(1024 * 1024 + 1));
  assert.deepEqual(await refused(), [413, 'too_big']);
  answer(Buffer.from('<svg/>'));
  assert.deepEqual(await refused(), [400, 'bad_image']);
  const base = sharp({ create: { width: 9, height: 9, channels: 3, background: '#123' } });
  answer(await base.clone().withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } }).jpeg().toBuffer());
  const located = await app.call(ann, 'POST', '/link', { url: cave });
  assert.match(located.body.error, /where it was taken/);
  assert.equal((await app.upload(ann, remote.data)).status, 201, 'uploaded, that is removed');
  answer(await base.clone().withExif({ IFD0: { Software: 'Paint' } }).png().toBuffer());
  assert.deepEqual((await refused())[0], 201, 'other metadata is fine');
  answer(await picture());
  assert.deepEqual(await refused(), [409, 'links_full']);
  const off = await open({ uploads: 'off' });
  assert.equal((await off.call(ann, 'POST', '/link', { url: cave })).body.code, 'uploads_off');
});

test('the daily look: only headers while they fit, all of it when they do not', async () => {
  const app = await open();
  const { id } = await shareLink(app);
  const file = remote.data;
  remote.asked = 0;
  assert.deepEqual(await checkLinks(fetchFile), { ok: 0, unreachable: 0, changed: 0 }, 'not due yet');
  age(id, DAY_OLD);
  assert.deepEqual(await checkLinks(fetchFile), { ok: 1, unreachable: 0, changed: 0 });
  assert.equal(remote.asked, 1);
  // Another file of the same size: found by the weekly comparison, when its host names another version.
  const other = Buffer.from(file); other[other.length - 20] ^= 1;
  answer(other, { headers: { ETag: '"other"' } });
  age(id, DAY_OLD);
  assert.equal((await checkLinks(fetchFile)).ok, 1);
  age(id, `${DAY_OLD}, link_full_at = datetime('now', '-8 days')`);
  assert.equal((await checkLinks(fetchFile)).changed, 1);
  assert.equal((await app.call(bob, 'GET', '/')).body.total, 0);
  assert.equal((await app.call(bob, 'GET', `/${id}`)).status, 404);
  assert.equal((await app.call(ann, 'GET', '/?mine=true')).body.data[0].link.state, 'changed');
  // The shared file is back: so is the item.
  answer(file);
  age(id, DAY_OLD);
  assert.equal((await checkLinks(fetchFile)).ok, 1);
  assert.equal((await app.call(bob, 'GET', '/')).body.total, 1);
});

test('a link that is gone is marked, and leaves the list after three days', async () => {
  const app = await open();
  const { id } = await shareLink(app);
  const file = remote.data;
  answer(Buffer.from('<html>not here, sorry'), { headers: { 'Content-Type': 'text/html' } }); // a page instead of an error
  age(id, DAY_OLD);
  assert.equal((await checkLinks(fetchFile)).unreachable, 1);
  assert.equal((await app.call(bob, 'GET', '/')).body.data[0].link.state, 'unreachable');
  age(id, `${DAY_OLD}, link_failed_at = datetime('now', '-4 days')`);
  answer(Buffer.alloc(0), { status: 500 });
  await checkLinks(fetchFile);
  assert.equal((await app.call(bob, 'GET', '/')).body.total, 0);
  assert.equal((await app.call(admin, 'GET', '/?status=all')).body.total, 1);
  answer(file);
  assert.equal((await app.call(ann, 'POST', `/${id}/relink`, {})).body.link.state, 'ok');
  assert.equal((await app.call(bob, 'GET', '/')).body.total, 1);
});

test('a file swapped behind a link never comes through, and leaves the list', async () => {
  const app = await open();
  const { id } = await shareLink(app);
  answer(await sharp({ create: { width: 200, height: 200, channels: 3, background: '#f00' } }).png().toBuffer());
  const got = await app.call(bob, 'GET', `/${id}/file`);
  assert.deepEqual([got.status, got.body.code], [410, 'link_changed']);
  assert.equal(stateOf(id), 'changed');
  assert.equal((await app.call(bob, 'GET', '/')).body.total, 0);
});

test('the owner takes the new file or another address; a new file is reviewed again', async () => {
  const app = await open({ review: 'all' });
  const { id, sha256 } = await shareLink(app);
  await app.call(admin, 'POST', `/${id}/status`, { status: 'published' });
  assert.equal((await app.call(bob, 'POST', `/${id}/relink`, {})).status, 403);
  const moved = `${cave}?moved`;
  const same = (await app.call(ann, 'POST', `/${id}/relink`, { url: moved })).body;
  assert.deepEqual([same.status, same.link.url, same.sha256], ['published', moved, sha256]);
  answer(await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0f0' } }).png().toBuffer());
  const replaced = (await app.call(ann, 'POST', `/${id}/relink`, {})).body;
  assert.deepEqual([replaced.status, replaced.width, replaced.link.state], ['pending', 30, 'ok']);
  assert.notEqual(replaced.sha256, sha256);
  assert.equal((await sharp((await app.call(ann, 'GET', `/${id}/thumbnail`)).data).metadata()).width, 30);
  await app.call(admin, 'POST', `/${id}/status`, { status: 'hidden' });
  assert.equal((await app.call(ann, 'POST', `/${id}/relink`, {})).body.status, 'hidden');
  const uploaded = (await app.share(ann)).body;
  assert.equal((await app.call(ann, 'POST', `/${uploaded.id}/relink`, {})).status, 400);
});

test('a removed file is refused as an upload and as a link', async () => {
  const app = await open();
  const { id } = await shareLink(app);
  await app.call(admin, 'DELETE', `/${id}?block=true`);
  assert.equal((await app.call(bob, 'POST', '/link', { url: cave })).body.code, 'blocked');
  assert.equal((await app.upload(bob, remote.data)).body.code, 'blocked');
});

test('a removed upload is refused as a link too, with the metadata it came with', async () => {
  const app = await open();
  const raw = await sharp({ create: { width: 50, height: 30, channels: 3, background: '#123' } }).withExif({ IFD0: { Artist: 'Ann' } }).jpeg().toBuffer();
  const { body } = await app.upload(ann, raw);
  assert.notEqual(body.sha256, require('node:crypto').createHash('sha256').update(raw).digest('hex'), 'its metadata was removed');
  await app.call(admin, 'DELETE', `/${body.id}?block=true`);
  answer(raw);
  assert.equal((await app.call(bob, 'POST', '/link', { url: cave })).body.code, 'blocked');
});

test("a hidden file doesn't come back by replacing it, or by deleting the account", async () => {
  const app = await open();
  const { id } = await shareLink(app);
  const bad = remote.data;
  await app.call(admin, 'POST', `/${id}/status`, { status: 'hidden' });
  answer(await picture());
  assert.equal((await app.call(ann, 'POST', `/${id}/relink`, {})).body.status, 'hidden');
  await app.call(ann, 'DELETE', `/${id}`);
  assert.equal((await app.upload(ann, bad)).body.code, 'blocked');

  const file = await picture();
  const kept = await picture();
  const hidden = (await app.upload(ann, file)).body;
  await app.upload(ann, kept);
  await app.call(ann, 'POST', `/${hidden.id}/update`, DETAILS);
  await app.call(admin, 'POST', `/${hidden.id}/status`, { status: 'hidden' });
  userService.deleteUser(ann.id);
  assert.equal((await app.upload(bob, file)).body.code, 'blocked');
  assert.equal((await app.upload(bob, kept)).status, 201);
});

test("an admin taking the new file of someone's link: reviewed as if the owner did", async () => {
  for (const [review, status] of [['none', 'published'], ['all', 'pending']]) {
    const app = await open({ review });
    const { id } = await shareLink(app);
    await app.call(admin, 'POST', `/${id}/status`, { status: 'published' });
    answer(await picture());
    assert.equal((await app.call(admin, 'POST', `/${id}/relink`, {})).body.status, status, review);
    await app.call(admin, 'DELETE', `/${id}`);
  }
});

test('an admin approves only what they were shown', async () => {
  const app = await open({ review: 'all' });
  const { id } = await shareLink(app);
  const shown = async () => { const { sha256, updatedAt } = (await app.call(admin, 'GET', '/?status=pending')).body.data[0]; return { status: 'published', sha256, updatedAt }; };
  const first = await shown();
  answer(await picture());
  await app.call(ann, 'POST', `/${id}/relink`, {});
  const refused = await app.call(admin, 'POST', `/${id}/status`, first);
  assert.deepEqual([refused.status, refused.body.code], [409, 'changed_since']);
  const second = await shown();
  db.prepare("UPDATE content_items SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(id); // details edited at another time
  assert.equal((await app.call(admin, 'POST', `/${id}/status`, second)).status, 409);
  assert.equal((await app.call(admin, 'POST', `/${id}/status`, await shown())).body.status, 'published');
});

test('the page tells animated pictures by their chunks, not by a title', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../static/content/content.js'), 'utf8');
  const isAnimated = new Function(`${source.match(/async function isAnimated[\s\S]*?\n}/)[0]}; return isAnimated;`)();
  const image = (format, options) => sharp({ create: { width: 20, height: 10, channels: 3, background: '#456' } }).withExif({ IFD0: { ImageDescription: 'ANIMAL CAVE acTL' } })[format](options).toBuffer();
  for (const format of ['jpeg', 'png', 'webp']) assert.equal(await isAnimated(new Blob([await image(format)])), false, format);
  assert.equal(await isAnimated(new Blob(['x'])), false);
  const frames = await sharp(Buffer.alloc(20 * 20 * 3, 7).fill(200, 600), { raw: { width: 20, height: 20, channels: 3, pageHeight: 10 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.equal(await isAnimated(new Blob([frames])), true, 'webp');
  const png = await image('png');
  const acTL = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.alloc(12)]);
  assert.equal(await isAnimated(new Blob([png.subarray(0, 33), acTL, png.subarray(33)])), true, 'png');
});

// ── property packs ──────────────────────────────────────────────────────────

test('a property pack is shared like an image, without a picture', async () => {
  const { call, upload } = await open();
  const pack = Buffer.from(JSON.stringify({ format: 'nordvik-property-pack', version: 1, template: 'dnd5e_character', entries: [{ name: 'Goblin', properties: { hp: '7' } }] }, null, 2));
  const draft = (await upload(ann, pack)).body;
  assert.deepEqual([draft.type, draft.format, draft.template, draft.entries, draft.width], ['property_pack', 'json', 'dnd5e_character', 1, null]);
  assert.match((await call(ann, 'POST', `/${draft.id}/update`, DETAILS)).body.error, /stays a property pack/);
  assert.equal((await call(ann, 'POST', `/${draft.id}/update`, { ...DETAILS, type: 'property_pack' })).body.status, 'published');
  assert.equal((await call(bob, 'GET', '/?type=property_pack')).body.total, 1);
  assert.equal((await call(bob, 'GET', `/${draft.id}/thumbnail`)).status, 404);
  const file = await call(bob, 'GET', `/${draft.id}/file`);
  assert.match(file.headers.get('content-type'), /^application\/json/);
  assert.equal(require('node:crypto').createHash('sha256').update(file.data).digest('hex'), draft.sha256);
  assert.equal(file.body.entries[0].properties.hp, '7');
  const code = await upload(ann, Buffer.from('{"format":"nordvik-property-pack","version":1,"template":"x","entries":[],"mainResource":"y"}'));
  assert.deepEqual([code.status, code.body.code], [400, 'bad_pack']);
  const image = (await upload(ann)).body;
  assert.match((await call(ann, 'POST', `/${image.id}/update`, { ...DETAILS, type: 'property_pack' })).body.error, /An image is/);
  assert.equal((await call(ann, 'DELETE', `/${draft.id}`)).status, 200);
  assert.deepEqual(files().filter((f) => f.startsWith(draft.id)), []);
});
