'use strict';

require('./setupEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../db/database');
const runMigration = require('../db/migrations/001_initial');
const authService = require('../services/authService');
const sessionService = require('../services/gameSessionService');
const signaling = require('../services/signalingService');
const userService = require('../services/userService');
const config = require('../config/config');
const mountRoutes = require('../routes/index');

// GET /api/gamelist/registered and POST /api/gamelist/unlink: the account page and the
// admin panel list every game an account registered (what fills its limit) and take old
// ones off the server.

function createUser(name, { admin = false } = {}) {
  const id = randomUUID();
  db.prepare('INSERT INTO users (id, username, password_hash, is_admin) VALUES (?, ?, ?, ?)').run(id, name, 'x', admin ? 1 : 0);
  return id;
}

const tokenFor = (id) => authService.generateAccessToken({ id, username: id, email: null, is_admin: 0 });

let server;
let baseUrl;

before(async () => {
  runMigration();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  mountRoutes(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const call = (method, path, userId, body) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokenFor(userId)}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

let gmSocket = 0;
function startGm(sessionId, userId) {
  const socketId = `gm-${++gmSocket}`;
  signaling.addPeer(socketId, { userId, username: 'gm', sessionId, role: 'gm' });
  signaling.registerGm(sessionId, socketId, 2);
  return () => signaling.removePeer(socketId);
}

test('lists every game the account registered, running or not, with the limit', async () => {
  const owner = createUser('reg-owner');
  const player = createUser('reg-player');
  const old = await sessionService.createSession(owner, { name: 'Old test', isPublic: true });
  const live = await sessionService.createSession(owner, { name: 'Weekly', passwordRequired: true, password: 'pw' });
  db.prepare('UPDATE game_sessions SET last_gm_seen_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', old.id);
  db.prepare('UPDATE game_sessions SET last_gm_seen_at = ? WHERE id = ?').run(new Date().toISOString(), live.id);
  await sessionService.joinSession(player, live.id, 'pw');
  const stop = startGm(live.id, owner);

  try {
    const res = await call('GET', '/api/gamelist/registered', owner);
    assert.equal(res.status, 200);
    const { games, limit } = await res.json();
    assert.equal(limit, config.maxGamesPerAccount);
    assert.deepEqual(games.map((g) => g.name), ['Weekly', 'Old test'], 'most recently started first');
    assert.deepEqual(
      { running: games[0].running, players: games[0].players, passwordRequired: games[0].passwordRequired, isPublic: games[0].isPublic },
      { running: true, players: 1, passwordRequired: true, isPublic: false },
    );
    assert.deepEqual(
      { running: games[1].running, players: games[1].players, isPublic: games[1].isPublic, lastStartedAt: games[1].lastStartedAt },
      { running: false, players: 0, isPublic: true, lastStartedAt: '2026-01-01T00:00:00.000Z' },
    );
    assert.ok(!('password_hash' in games[0]) && !('passwordHash' in games[0]));
  } finally {
    stop();
  }
});

test("someone else's games: 403 for a user, the list for an admin (whose own limit is none)", async () => {
  const owner = createUser('reg-owner-2');
  const stranger = createUser('reg-stranger');
  const admin = createUser('reg-admin', { admin: true });
  await sessionService.createSession(owner, { name: 'Private' });

  assert.equal((await call('GET', `/api/gamelist/registered?userId=${owner}`, stranger)).status, 403);

  const res = await call('GET', `/api/gamelist/registered?userId=${owner}`, admin);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).games.map((g) => g.name), ['Private']);

  const own = await (await call('GET', '/api/gamelist/registered', admin)).json();
  assert.equal(own.limit, 0);
  assert.equal((await call('GET', `/api/gamelist/registered?userId=${randomUUID()}`, admin)).status, 404);
});

test('unlinking takes the game and its joined players off the server, and out of the count', async () => {
  const owner = createUser('unlink-owner');
  const player = createUser('unlink-player');
  const game = await sessionService.createSession(owner, { name: 'Gone' });
  await sessionService.joinSession(player, game.id);

  const res = await call('POST', '/api/gamelist/unlink', owner, { gameId: game.id });

  assert.equal(res.status, 200);
  assert.equal(sessionService.getSessionById(game.id), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session_players WHERE session_id = ?').get(game.id).n, 0);
  const list = await (await call('GET', '/api/gamelist/registered', owner)).json();
  assert.equal(list.games.length, 0);
});

test("a running game can't be unlinked: its GM server still serves it", async () => {
  const owner = createUser('unlink-running');
  const game = await sessionService.createSession(owner, { name: 'Live' });
  const stop = startGm(game.id, owner);
  try {
    const res = await call('POST', '/api/gamelist/unlink', owner, { gameId: game.id });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, 'game_running');
    assert.ok(sessionService.getSessionById(game.id));
  } finally {
    stop();
  }
});

test('a GM server that dropped a moment ago still holds its game: unlink waits a few minutes', async () => {
  const owner = createUser('unlink-blip');
  const game = await sessionService.createSession(owner, { name: 'Blip' });
  startGm(game.id, owner)(); // connected, then gone

  const res = await call('POST', '/api/gamelist/unlink', owner, { gameId: game.id });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'game_running');
  const listed = (await (await call('GET', '/api/gamelist/registered', owner)).json()).games[0];
  assert.equal(listed.running, true, 'shown as in use, so its Unlink is off');

  // Five minutes on: no longer in use (and the mark is dropped), so it unlinks.
  assert.equal(signaling.isGameInUse(game.id, Date.now() + 5 * 60 * 1000 + 1), false);
  assert.equal((await call('POST', '/api/gamelist/unlink', owner, { gameId: game.id })).status, 200);
});

test("only the owner or an admin unlinks; an unknown game is a 404", async () => {
  const owner = createUser('unlink-owner-3');
  const stranger = createUser('unlink-stranger');
  const admin = createUser('unlink-admin', { admin: true });
  const game = await sessionService.createSession(owner, { name: 'Theirs' });

  assert.equal((await call('POST', '/api/gamelist/unlink', stranger, { gameId: game.id })).status, 403);
  assert.ok(sessionService.getSessionById(game.id));
  assert.equal((await call('POST', '/api/gamelist/unlink', admin, { gameId: game.id })).status, 200);
  assert.equal((await call('POST', '/api/gamelist/unlink', admin, { gameId: game.id })).status, 404);
});

test('the admin user list counts each account\'s games', async () => {
  const owner = createUser('count-owner');
  await sessionService.createSession(owner, { name: 'One' });
  await sessionService.createSession(owner, { name: 'Two' });
  const row = userService.list(1, 'count-owner').data.find((u) => u.id === owner);
  assert.equal(row.games, 2);
});
