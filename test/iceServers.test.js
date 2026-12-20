'use strict';

require('./setupEnv');
process.env.STUN_SERVERS = 'stun:stun.example.com:19302';
process.env.TURN_URLS = 'turn:turn.example.com:3478?transport=udp, turns:turn.example.com:5349?transport=tcp';
process.env.TURN_SECRET = 'test-turn-secret';
process.env.TURN_TTL_SECONDS = '3600';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createTurnCredentials, buildIceServers, turnAllowed } = require('../services/iceServers');
const config = require('../config/config');
const signalingService = require('../services/signalingService');
const authService = require('../services/authService');
const db = require('../db/database');
const runMigration = require('../db/migrations/001_initial');
const mountRoutes = require('../routes/index');

test('createTurnCredentials follows the coturn use-auth-secret scheme', () => {
  const nowMs = Date.UTC(2026, 0, 1);
  const creds = createTurnCredentials({ secret: 's3cret', userId: 'user-1', ttlSeconds: 600, nowMs });

  const expiry = nowMs / 1000 + 600;
  assert.equal(creds.username, `${expiry}:user-1`);
  assert.equal(creds.credential, crypto.createHmac('sha1', 's3cret').update(`${expiry}:user-1`).digest('base64'));
  assert.equal(creds.ttl, 600);
});

test('createTurnCredentials matches a known coturn credential', () => {
  // Precomputed: HMAC-SHA1("s3cret", "1767226200:user-1"), base64.
  const creds = createTurnCredentials({ secret: 's3cret', userId: 'user-1', ttlSeconds: 600, nowMs: 1767225600000 });
  assert.equal(creds.username, '1767226200:user-1');
  assert.equal(creds.credential, 'SoCdqmtDkxsG9YJkKC79cYs7rO8=');
});

test('buildIceServers returns STUN plus a credentialed TURN entry', () => {
  const result = buildIceServers({
    stunServers: ['stun:a:1'],
    turn: { urls: ['turn:t:3478'], secret: 'x', ttlSeconds: 60 },
    userId: 'u',
    nowMs: 0,
  });
  assert.equal(result.iceServers.length, 2);
  assert.deepEqual(result.iceServers[0], { urls: ['stun:a:1'] });
  assert.deepEqual(result.iceServers[1].urls, ['turn:t:3478']);
  assert.equal(result.iceServers[1].username, '60:u');
  assert.ok(result.iceServers[1].credential);
  assert.equal(result.ttl, 60);
});

test('with a window, one user keeps one username for the whole window', () => {
  const base = Date.UTC(2026, 0, 1); // a whole hour
  const ask = (minutes) => createTurnCredentials({ secret: 's', userId: 'u', ttlSeconds: 7200, windowSeconds: 3600, nowMs: base + minutes * 60000 });

  const first = ask(1);
  assert.equal(ask(59).username, first.username);
  assert.equal(ask(59).credential, first.credential);
  assert.notEqual(ask(61).username, first.username);
  assert.equal(first.username, `${base / 1000 + 3 * 3600}:u`);
  // ttl is the real remaining life: at least ttlSeconds, under ttlSeconds + windowSeconds.
  assert.equal(first.ttl, 3 * 3600 - 60);
  assert.equal(ask(59).ttl, 3 * 3600 - 59 * 60);
});

test('buildIceServers leaves TURN out when the caller may not use it', () => {
  const result = buildIceServers({ stunServers: ['stun:a:1'], turn: { urls: ['turn:t'], secret: 'x', ttlSeconds: 60 }, userId: 'u', withTurn: false, nowMs: 0 });
  assert.deepEqual(result, { iceServers: [{ urls: ['stun:a:1'] }], ttl: null });
});

test('turnAllowed: the owner, or a member while the GM is connected; without a session, the setting', () => {
  const sessions = { s1: { id: 's1', owner_id: 'gm' } };
  const members = new Set(['s1:player']);
  const check = (userId, sessionId, { gmConnected = true, requireSession = false, mayHost = () => true } = {}) => turnAllowed({
    userId, sessionId, requireSession,
    getSession: (id) => sessions[id],
    isMember: (sid, uid) => members.has(`${sid}:${uid}`),
    isGmConnected: () => gmConnected,
    mayHost,
  });

  assert.equal(check('gm', 's1', { gmConnected: false }), true);
  assert.equal(check('player', 's1'), true);
  assert.equal(check('player', 's1', { gmConnected: false }), false);
  assert.equal(check('stranger', 's1'), false);
  assert.equal(check('gm', 'nope'), false);
  assert.equal(check('stranger', undefined), true);
  assert.equal(check('stranger', undefined, { requireSession: true }), false);

  // Only the GM has to be allowed to run games, not who plays in one.
  const onlyGm = { mayHost: (id) => id === 'gm' };
  assert.equal(check('player', 's1', onlyGm), true);
  assert.equal(check('player', undefined, onlyGm), false);
  const nobody = { mayHost: () => false };
  assert.equal(check('gm', 's1', nobody), false);
  assert.equal(check('player', 's1', nobody), false);
});

test('buildIceServers is STUN only when TURN is not configured', () => {
  for (const turn of [{ urls: [], secret: 'x', ttlSeconds: 60 }, { urls: ['turn:t'], secret: null, ttlSeconds: 60 }]) {
    const result = buildIceServers({ stunServers: ['stun:a:1'], turn, userId: 'u', nowMs: 0 });
    assert.deepEqual(result, { iceServers: [{ urls: ['stun:a:1'] }], ttl: null });
  }
});

test('buildIceServers omits the STUN entry when there are no STUN servers', () => {
  const result = buildIceServers({ stunServers: [], turn: { urls: [], secret: null, ttlSeconds: 60 }, userId: 'u', nowMs: 0 });
  assert.deepEqual(result.iceServers, []);
});

let server;
let baseUrl;

before(async () => {
  // Access tokens are checked against the database: the caller has to exist.
  runMigration();
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run('user-42', 'u', 'x');
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run('user-43', 'v', 'x');
  db.prepare('INSERT INTO game_sessions (id, name, owner_id) VALUES (?, ?, ?)').run('session-1', 'Game', 'user-42');
  const app = express();
  app.use(cookieParser());
  mountRoutes(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('GET /api/ice-servers requires authentication', async () => {
  const res = await fetch(`${baseUrl}/api/ice-servers`);
  assert.equal(res.status, 401);
});

test('GET /api/ice-servers returns credentials for the caller', async () => {
  const token = authService.generateAccessToken({ id: 'user-42', username: 'u', email: null, is_admin: 0 });
  const res = await fetch(`${baseUrl}/api/ice-servers`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const body = await res.json();
  // Rounded up to the window (an hour by default): between the ttl and the ttl plus a window.
  assert.ok(body.ttl >= 3600 && body.ttl <= 7200, `ttl ${body.ttl}`);
  assert.deepEqual(body.iceServers[0], { urls: ['stun:stun.example.com:19302'] });
  const turn = body.iceServers[1];
  assert.deepEqual(turn.urls, ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349?transport=tcp']);
  assert.match(turn.username, /^\d+:user-42$/);
  assert.equal(turn.credential, crypto.createHmac('sha1', 'test-turn-secret').update(turn.username).digest('base64'));
});

test('a Bearer token wins over a stale Authorization cookie', async () => {
  // localhost cookies are shared across ports, so a GM page can carry an expired player cookie.
  const token = authService.generateAccessToken({ id: 'user-42', username: 'u', email: null, is_admin: 0 });
  const res = await fetch(`${baseUrl}/api/ice-servers`, {
    headers: { Authorization: `Bearer ${token}`, Cookie: 'Authorization=expired.or.invalid' },
  });
  assert.equal(res.status, 200);
});

test('GET /api/meta never exposes TURN details', async () => {
  const res = await fetch(`${baseUrl}/api/meta`);
  const body = await res.json();
  assert.equal('turnServer' in body, false);
  assert.deepEqual(body.stunServers, ['stun:stun.example.com:19302']);
});

const tokenFor = (id, username) => authService.generateAccessToken({ id, username, email: null, is_admin: 0 });
const iceServersFor = async (token, query = '') => {
  const res = await fetch(`${baseUrl}/api/ice-servers${query}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
};
const hasTurn = (body) => body.iceServers.some((s) => s.username);

test('GET /api/ice-servers?sessionId= gives TURN to the owner of the session, STUN alone to others', async () => {
  const owner = await iceServersFor(tokenFor('user-42', 'u'), '?sessionId=session-1');
  assert.equal(owner.status, 200);
  assert.equal(hasTurn(owner.body), true);

  const stranger = await iceServersFor(tokenFor('user-43', 'v'), '?sessionId=session-1');
  assert.equal(stranger.status, 200);
  assert.equal(hasTurn(stranger.body), false);
  assert.equal(stranger.body.ttl, null);
});

test('GET /api/ice-servers?sessionId= gives TURN to a member while the GM is connected', async (t) => {
  db.prepare('INSERT INTO session_players (id, session_id, user_id) VALUES (?, ?, ?)').run('sp-1', 'session-1', 'user-43');
  t.after(() => db.prepare('DELETE FROM session_players WHERE user_id = ?').run('user-43'));
  const member = tokenFor('user-43', 'v');

  assert.equal(hasTurn((await iceServersFor(member, '?sessionId=session-1')).body), false);
  t.mock.method(signalingService, 'isGmAlreadyConnected', (id) => id === 'session-1');
  assert.equal(hasTurn((await iceServersFor(member, '?sessionId=session-1')).body), true);
});

test('GET /api/ice-servers without a session follows TURN_REQUIRE_SESSION; a repeated sessionId is a 400', async (t) => {
  const token = tokenFor('user-43', 'v');
  assert.equal(hasTurn((await iceServersFor(token)).body), true);
  config.turn.requireSession = true;
  t.after(() => { config.turn.requireSession = false; });
  assert.equal(hasTurn((await iceServersFor(token)).body), false);
  assert.equal((await iceServersFor(token, '?sessionId=a&sessionId=b')).status, 400);
});
