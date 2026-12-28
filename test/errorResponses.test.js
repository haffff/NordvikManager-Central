'use strict';

require('./setupEnv');
// Featured addons would be fetched from the network; unset, the route answers its 503.
process.env.ADDON_REPO = '';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../db/database');
const runMigration = require('../db/migrations/001_initial');
const mountRoutes = require('../routes/index');
const errorHandler = require('../middleware/errorHandler');
const { applyRequestLimits } = require('../middleware/requestLimits');
const { mountApiNotFound } = require('../middleware/notFound');
const sessionService = require('../services/gameSessionService');
const authService = require('../services/authService');
const userService = require('../services/userService');

// Every API route, sent what a broken or hostile client might send: no body, a body that
// isn't JSON, fields of the wrong type (numbers, arrays, objects, null), repeated query
// parameters, ids that don't exist. None of it may end in a 500, and every answer that
// isn't a success says what went wrong, in words, as { error: "..." }.

// Routes that call GitHub (addons, releases) are left out: they'd go to the network. Their
// failures are 502s with a message (test/addons.test.js, test/releases.test.js).
const SKIP = [/^\/api\/addons/, /^\/api\/releases/];

// Messages that explain nothing.
const VAGUE = [/^invalid value\.?$/i, /^internal server error\.?$/i, /^error\.?$/i, /^bad request\.?$/i, /^not found\.?$/i];

// The routers this server mounts (routes/index.js); Express 5 doesn't keep a router's
// mount path on its layer, so the route list matches layers against these.
const MOUNTS = ['/api/user', '/api/gamelist', '/webrtc', '/api/addons', '/api/releases', '/api/content'];

const PASSWORD = 'fuzz-password';

let server;
let baseUrl;
let adminId;
let routes;
let gameId;
let ip = 0;

before(async () => {
  runMigration();
  // A cheap hash, so the thousands of password checks below stay fast.
  adminId = randomUUID();
  db.prepare('INSERT INTO users (id, username, password_hash, is_admin) VALUES (?, ?, ?, 1)')
    .run(adminId, 'fuzz_admin', bcrypt.hashSync(PASSWORD, 4));
  // A second admin, so the fuzz demoting or deleting one never meets the last-admin rule only.
  db.prepare('INSERT INTO users (id, username, password_hash, is_admin) VALUES (?, ?, ?, 1)')
    .run(randomUUID(), 'fuzz_admin_2', bcrypt.hashSync(PASSWORD, 4));
  gameId = (await sessionService.createSession(adminId, { name: 'Fuzz game', passwordRequired: true, password: 'pw' })).id;

  const app = express();
  app.set('trust proxy', true);
  applyRequestLimits(app, { apiRateLimit: 0 });
  app.use(cookieParser());
  mountRoutes(app);
  mountApiNotFound(app);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  routes = listRoutes(app).filter((r) => !SKIP.some((re) => re.test(r.path)));
});

after(() => server.close());

/** Every method + path under /api and /webrtc, from Express's router stack. */
function listRoutes(app) {
  const found = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          for (const path of [].concat(layer.route.path)) found.push({ method: method.toUpperCase(), path: prefix + path });
        }
      } else if (layer.handle?.stack) {
        const mount = prefix ? '' : MOUNTS.find((m) => layer.matchers?.[0]?.(m)) ?? '';
        walk(layer.handle.stack, prefix + mount);
      }
    }
  };
  walk(app.router.stack, '');
  return found.filter((r) => r.path.startsWith('/api') || r.path.startsWith('/webrtc'));
}

const STRANGE = [null, 42, true, [], ['a', 'b'], {}, { $gt: '' }, '', ' ', 'x'.repeat(5000), '../../etc/passwd'];

// A body most routes would accept, so a strange value in one field gets past the others.
function baselineBody() {
  return {
    UserName: 'fuzz_admin', userName: 'someone_new', password: 'wrong-password', confirmPassword: 'wrong-password',
    email: 'fuzz@example.com', inviteCode: 'no-such-invite', userID: 'no-such-user', isAdmin: false,
    newPassword: 'new-password', currentPassword: 'wrong-password', nickname: 'Nick', login: 'nobody_here',
    token: 'no-such-token', refreshToken: 'no-such-token', refreshMode: 'cookie', sessionId: gameId, gameID: gameId,
    name: 'A game', summary: 'Short', description: 'Long', image: 'data:image/png;base64,AAAA', passwordRequired: false,
    isPublic: false, title: 'A map', type: 'map', licence: 'cc0', author: 'Me', sourceUrl: 'https://example.com', tags: ['cave'],
    mayShare: true, text: 'More', status: 'hidden', reason: 'Why', mayUpload: true,
  };
}

/** The requests each route gets. */
function* requestsFor(route) {
  const path = route.path.replace(':sessionId', 'no-such-session').replace(':key', 'no-such-key').replace(':id', 'no-such-content');
  const queries = [
    '',
    '?page=abc&count=-1&hours=0&uses=-1',
    '?userID=a&userID=b&id=a&id=b&key=a&key=b&gameId=a&gameId=b&userId=a&userId=b&q=a&q=b&hours=1&hours=2',
    `?userID=nope&id=nope&key=nope&gameId=nope&userId=nope&q=${'%'.repeat(300)}`,
    `?gameId=${gameId}&userId=${adminId}`,
  ];
  for (const q of queries) yield { method: route.method, url: path + q };
  if (route.method === 'GET' || route.method === 'DELETE') return;

  yield { method: route.method, url: path, raw: '{"not json', type: 'application/json' };
  yield { method: route.method, url: path, raw: 'plain text', type: 'text/plain' };
  yield { method: route.method, url: path, raw: '[1,2,3]', type: 'application/json' };
  yield { method: route.method, url: path, raw: '"just a string"', type: 'application/json' };
  yield { method: route.method, url: path, body: {} };
  yield { method: route.method, url: path, body: baselineBody() };
  const fields = Object.keys(baselineBody());
  for (const value of STRANGE) {
    yield { method: route.method, url: path, body: Object.fromEntries(fields.map((f) => [f, value])) };
  }
  // One field at a time, the rest plausible.
  for (const field of fields) {
    for (const value of STRANGE) yield { method: route.method, url: path, body: { ...baselineBody(), [field]: value } };
  }
}

async function send(req) {
  // A token for the admin as the database has them now: the fuzz includes logout, which
  // (rightly) ends the tokens issued before it. Each request comes from its own address,
  // so the per-address limits don't hide what's behind them.
  const user = userService.findById(adminId);
  const headers = {
    Authorization: `Bearer ${authService.generateAccessToken(user)}`,
    'X-Forwarded-For': `10.77.${Math.floor(++ip / 250) % 250}.${ip % 250}`,
  };
  let body;
  if (req.raw !== undefined) { headers['Content-Type'] = req.type; body = req.raw; }
  else if (req.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(req.body); }
  const res = await fetch(baseUrl + req.url, { method: req.method, headers, body });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, text, json };
}

function problemWith(res) {
  // 502/503: a third party or the server's setup, said in words (checked below).
  if (res.status >= 500 && res.status !== 502 && res.status !== 503) return `status ${res.status}: ${res.text.slice(0, 160)}`;
  if (res.status < 400) return null;
  if (typeof res.json?.error !== 'string' || !res.json.error.trim()) return `no { error } message: ${res.text.slice(0, 120)}`;
  if (VAGUE.some((re) => re.test(res.json.error.trim()))) return `vague message "${res.json.error}"`;
  return null;
}

test('the route list covers the API', () => {
  const paths = routes.map((r) => `${r.method} ${r.path}`);
  for (const expected of ['POST /api/user/login', 'POST /api/user/updateuser', 'POST /api/gamelist/join', 'GET /webrtc/sessions', 'GET /api/meta']) {
    assert.ok(paths.includes(expected), `${expected} missing from ${paths.join(', ')}`);
  }
});

test('no request to any route ends in a 500, and every refusal explains itself', async () => {
  const problems = [];
  const statuses = {}; // route → { status: count }, printed with FUZZ_STATS=1
  for (const route of routes) {
    for (const req of requestsFor(route)) {
      const res = await send(req);
      const key = `${route.method} ${route.path}`;
      statuses[key] ??= {};
      statuses[key][res.status] = (statuses[key][res.status] ?? 0) + 1;
      const problem = problemWith(res);
      if (problem) {
        const sent = req.raw ?? (req.body ? JSON.stringify(req.body).slice(0, 80) : '');
        problems.push(`${req.method} ${req.url.slice(0, 80)} ${sent} → ${problem}`);
      }
    }
  }
  if (process.env.FUZZ_STATS) {
    for (const [key, counts] of Object.entries(statuses)) console.log(`${key} ${JSON.stringify(counts)}`);
  }
  const unique = [...new Set(problems)];
  if (unique.length) console.log(`${unique.length} problems:\n${unique.join('\n')}`);
  assert.equal(unique.length, 0, 'see the problems listed above');
  assert.ok(userService.findById(adminId), 'the fuzzing admin is still there');
});

test('validation errors name the field and say what is wrong', async () => {
  const res = await send({ method: 'POST', url: '/api/user/createuser', body: { userName: ['a'], password: 'x' } });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /Username must be text\./);
  assert.match(res.json.error, /new password must be between 6 and 128 characters/);
  assert.ok(Array.isArray(res.json.errors) && res.json.errors.every((e) => e.msg !== 'Invalid value'));
});

test('a body that is not JSON is a 400 or 415 that says so', async () => {
  const broken = await send({ method: 'POST', url: '/api/user/login', raw: '{"not json', type: 'application/json' });
  assert.equal(broken.status, 400);
  assert.equal(broken.json.error, 'The request body is not valid JSON.');
  const text = await send({ method: 'POST', url: '/api/user/login', raw: 'hello', type: 'text/plain' });
  assert.equal(text.status, 415);
  assert.match(text.json.error, /must be JSON/);
});

test('an unknown API path is a JSON 404 that names it', async () => {
  const res = await send({ method: 'GET', url: '/api/user/no-such-endpoint' });
  assert.equal(res.status, 404);
  assert.match(res.json.error, /GET \/api\/user\/no-such-endpoint/);
});

test('without a token, protected routes say so (401) rather than failing', async () => {
  const res = await fetch(`${baseUrl}/api/user/users`);
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /sign in/i);
});

test('a server fault is a 500 with a reference, not a stack trace', async () => {
  const app = express();
  app.get('/boom', () => { throw new Error('secret detail'); });
  app.use(errorHandler);
  const s = app.listen(0);
  await new Promise((resolve) => s.once('listening', resolve));
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/boom`);
    const body = await res.json();
    assert.equal(res.status, 500);
    assert.match(body.error, /Something went wrong on the server\. .*reference [0-9a-f]{8}/);
    assert.doesNotMatch(body.error, /secret detail/);
    assert.equal(body.reference.length, 8);
  } finally {
    process.env.NODE_ENV = previous;
    s.close();
  }
});

test('a refusal never echoes what was sent (it may be a password)', async () => {
  const res = await send({ method: 'POST', url: '/api/user/register', body: { UserName: 'ok_name', password: 'x', confirmPassword: 'x' } });
  assert.equal(res.status, 400);
  assert.doesNotMatch(res.text, /"value"/);
});

test('a repeated query parameter is refused as such', async () => {
  const res = await send({ method: 'GET', url: '/api/user/profile?userId=a&userId=b' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /must be given once/);
});
