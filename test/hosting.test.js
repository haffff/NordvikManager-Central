'use strict';

require('./setupEnv');
process.env.SMTP_HOST = 'smtp.test';
process.env.MAIL_FROM = 'noreply@test';
process.env.PUBLIC_URL = 'https://central.test/';
process.env.NO_INVITATION = 'true';
process.env.ALLOW_PUBLIC_GAMES = 'true';
process.env.REQUIRE_TRUSTED_GM = 'true';
process.env.MAX_GAMES_PER_ACCOUNT = '3';
process.env.MAX_NEW_GAMES_PER_DAY = '5';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const mailer = require('../services/mailer');
const inviteService = require('../services/inviteService');
const sessionService = require('../services/gameSessionService');
const userService = require('../services/userService');
const { mayHost, userMayHost } = require('../services/hosting');
const { startApp, createUser } = require('./helpers/userApp');

// Who may create games (and so get TURN for them), and how many: an account alone, which a
// script can make, gives neither when REQUIRE_TRUSTED_GM is on.

let app;

before(async () => {
  app = await startApp();
  mailer.setTransport({ sendMail: async () => {} });
});
after(() => app.server.close());

const post = async (path, body, token) => {
  const res = await app.call('POST', path, { body, token });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const addGame = (token, extra = {}) => post('../gamelist/addgame', { name: 'Game', ...extra }, token);
const updateGame = (token, body) => post('../gamelist/updategame', { name: 'Game', ...body }, token);
const register = async (UserName, extra = {}) => {
  const res = await post('register', { UserName, password: 'secret-pw', confirmPassword: 'secret-pw', ...extra });
  assert.equal(res.status, 201);
  return { token: res.body.accessToken, id: userService.findByName(UserName).id };
};

test('a new account is told to confirm its email, and may create games once it has', async () => {
  const bare = await addGame((await register('no_mail')).token);
  assert.equal(bare.status, 403);
  assert.equal(bare.body.code, 'confirm_email');
  assert.match(bare.body.error, /add an email .*https:\/\/central\.test\/profile/);

  const u = await register('with_mail', { email: 'gm@example.com' });
  const waiting = await addGame(u.token);
  assert.equal(waiting.status, 403);
  assert.match(waiting.body.error, /link mailed to gm@example\.com/);

  userService.confirmEmail(u.id, 'gm@example.com');
  assert.equal((await addGame(u.token)).status, 201);
});

test('an invite used at registration, also on an open server, makes the account trusted', async () => {
  const admin = await createUser('inviter', { isAdmin: true });
  const key = inviteService.generateInvite(admin.id);

  assert.equal((await addGame((await register('invited', { inviteCode: key })).token)).status, 201);
  // Used up: registering still works, but vouches for nobody.
  assert.equal((await addGame((await register('late', { inviteCode: key })).token)).status, 403);
});

test('an admin can trust an account, or refuse it whatever its email or the setting', async () => {
  const admin = await createUser('decider', { isAdmin: true });
  const u = await register('judged');
  const decide = (trusted, token = admin.token, userID = u.id) => post('settrusted', { userID, trusted }, token);

  assert.equal((await decide(true, u.token)).status, 403);
  assert.equal((await decide(true, admin.token, 'nope')).status, 404);
  assert.equal((await decide(true)).status, 200);
  assert.equal((await addGame(u.token)).status, 201);

  userService.confirmEmail(u.id, 'judged@example.com');
  assert.equal((await decide(false)).status, 200);
  const refused = await addGame(u.token);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'hosting_blocked');
  const settingOff = { trustRequired: false };
  assert.equal(mayHost(userService.findById(u.id), settingOff), false);
  assert.equal(mayHost(userService.findById((await register('setting_off')).id), settingOff), true);

  const list = await (await app.call('GET', 'users?q=judged', { token: admin.token })).json();
  assert.equal(list.data[0].trusted, false);
  assert.ok(list.newToday >= 2);

  await post('createuser', { userName: 'made_by_admin', password: 'secret-pw' }, admin.token);
  assert.equal(userMayHost(userService.findByName('made_by_admin').id), true);
});

test('making a game public needs trust; one already public is still updated', async () => {
  const u = await register('publisher');
  const game = await sessionService.createSession(u.id, { name: 'Game' });

  assert.equal((await updateGame(u.token, { sessionId: game.id, isPublic: true })).status, 403);
  assert.equal((await updateGame(u.token, { sessionId: game.id, name: 'Renamed' })).status, 200);
  db.prepare('UPDATE game_sessions SET is_public = 1 WHERE id = ?').run(game.id);
  assert.equal((await updateGame(u.token, { sessionId: game.id, isPublic: true })).status, 200);
});

test('an account has room for MAX_GAMES_PER_ACCOUNT games, and a day for MAX_NEW_GAMES_PER_DAY', async () => {
  const u = await createUser('collector');
  userService.setTrusted(u.id, true);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await addGame(u.token)).body.id);

  const full = await addGame(u.token);
  assert.equal(full.status, 409);
  assert.equal(full.body.code, 'too_many_games');

  // Deleting makes room, but not for more than the day's number; the refusal above didn't count.
  for (const id of ids) sessionService.deleteSession(id, u.id, false);
  assert.equal((await addGame(u.token)).status, 201);
  assert.equal((await addGame(u.token)).status, 201);
  const today = await addGame(u.token);
  assert.equal(today.status, 429);
  assert.equal(today.body.code, 'too_many_new_games');

  const admin = await createUser('unlimited', { isAdmin: true });
  for (let i = 0; i < 6; i++) assert.equal((await addGame(admin.token)).status, 201);
});

test('games made at the same moment do not get past the limit', async () => {
  const u = await createUser('racer');
  const made = await Promise.all([1, 2, 3].map(() =>
    sessionService.createSession(u.id, { name: 'G', passwordRequired: true, password: 'pw' }, { maxGames: 2 })));
  assert.equal(made.filter(Boolean).length, 2);
});

test('a cover over 2 MB is left out with a warning, and an update keeps the old one', async () => {
  const u = await createUser('painter');
  userService.setTrusted(u.id, true);
  const image = (bytes) => `data:image/png;base64,${Buffer.alloc(bytes).toString('base64')}`;

  const ok = await addGame(u.token, { image: image(2 * 1024 * 1024) });
  assert.equal(ok.status, 201);
  assert.ok(ok.body.imageData);
  assert.equal(ok.body.warning, undefined);

  const big = await addGame(u.token, { image: image(2.2 * 1024 * 1024) });
  assert.equal(big.status, 201);
  assert.equal(big.body.imageData, null);
  assert.match(big.body.warning, /2 MB/);

  const update = await updateGame(u.token, { sessionId: ok.body.id, name: 'New', image: image(2.2 * 1024 * 1024) });
  assert.equal(update.body.name, 'New');
  assert.equal(update.body.imageData, ok.body.imageData);
  assert.match(update.body.warning, /2 MB/);
});
