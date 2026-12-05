'use strict';

require('./setupEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const inviteService = require('../services/inviteService');
const sessionService = require('../services/gameSessionService');
const signaling = require('../services/signalingService');
const { startApp, createUser } = require('./helpers/userApp');

// The admin's account management (/api/user/users, createuser, updateuser, deleteuser,
// resetpassword, toggleadmin): what an access token allows follows the database, the
// server keeps an admin, and deleting an account leaves its invites and drops its sockets.

let app;
let admin;

before(async () => {
  app = await startApp();
  admin = await createUser('boss', { isAdmin: true });
});

after(() => app.server.close());

const get = (path, token) => app.call('GET', path, { token });
const post = (path, body, token) => app.call('POST', path, { body, token });

test('userinfo carries the id, so a client can recognise its own row', async () => {
  const body = await (await get('userinfo', admin.token)).json();
  assert.equal(body.id, admin.id);
  assert.equal(body.userName, 'boss');
  assert.equal(body.admin, true);
});

test('a page number that is not one is page 1, not a server error', async () => {
  const res = await get('users?page=abc', admin.token);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).page, 1);
  assert.equal((await get('invites?page=-3', admin.token)).status, 200);
});

test('users can be searched by name or email; % and _ are taken literally', async () => {
  await createUser('findme_one', { email: 'findme@example.com' });
  await createUser('other');
  const hit = await (await get('users?q=findme', admin.token)).json();
  assert.deepEqual(hit.data.map((u) => u.userName), ['findme_one']);
  const literal = await (await get(`users?q=${encodeURIComponent('%')}`, admin.token)).json();
  assert.equal(literal.total, 0);
});

test('taking admin away counts at once, not when the token runs out', async () => {
  const second = await createUser('deputy', { isAdmin: true });
  assert.equal((await get('users', second.token)).status, 200);

  assert.equal((await post('toggleadmin', { userID: second.id, isAdmin: false }, admin.token)).status, 200);

  assert.equal((await get('users', second.token)).status, 403);
});

test("a deleted user's token stops working at once", async () => {
  const gone = await createUser('gone_soon');
  assert.equal((await get('checklogin', gone.token)).status, 200);

  assert.equal((await app.call('DELETE', `deleteuser?userID=${gone.id}`, { token: admin.token })).status, 200);

  assert.equal((await get('checklogin', gone.token)).status, 401);
});

test('the last admin can be neither demoted nor deleted', async () => {
  // Two admins, each demoting the other: the second demotion is refused.
  const other = await createUser('co_admin', { isAdmin: true });
  db.prepare('UPDATE users SET is_admin = 0 WHERE is_admin = 1 AND id NOT IN (?, ?)').run(admin.id, other.id);

  assert.equal((await post('toggleadmin', { userID: other.id, isAdmin: false }, admin.token)).status, 200);
  const res = await post('toggleadmin', { userID: admin.id, isAdmin: false }, other.token);
  assert.equal(res.status, 403); // other is no admin any more

  // And deleting the only admin, as an admin that is about to lose it, is a 409 in the service.
  const userService = require('../services/userService');
  assert.throws(() => userService.deleteUser(admin.id), (err) => err.status === 409);
  assert.throws(() => userService.setAdmin(admin.id, false), (err) => err.status === 409);
});

test("deleting a user keeps the invites they made, made by nobody", async () => {
  const maker = await createUser('inviter', { isAdmin: true });
  const key = inviteService.generateInvite(maker.id, 24, 1);

  assert.equal((await app.call('DELETE', `deleteuser?userID=${maker.id}`, { token: admin.token })).status, 200);

  assert.equal(inviteService.validateInvite(key), true);
  const listed = (await (await get('invites', admin.token)).json()).data.find((i) => i.key === key);
  assert.equal(listed.created_by, null);
  assert.equal(listed.createdByName, null);
});

test("deleting a user disconnects their sockets and everyone in the games they owned", async () => {
  const gm = await createUser('gm_owner');
  const player = await createUser('gm_player');
  const bystander = await createUser('bystander');
  const session = await sessionService.createSession(gm.id, { name: 'Doomed' });
  const elsewhere = await sessionService.createSession(bystander.id, { name: 'Other game' });

  const disconnected = [];
  const fakeSocket = (id) => ({ emit() {}, disconnect: () => disconnected.push(id) });
  const sockets = new Map([['s-gm', fakeSocket('s-gm')], ['s-player', fakeSocket('s-player')], ['s-other', fakeSocket('s-other')]]);
  signaling.setIo({ sockets: { sockets }, to: () => ({ emit() {} }) });
  signaling.addPeer('s-gm', { userId: gm.id, username: 'gm_owner', sessionId: session.id, role: 'gm' });
  signaling.registerGm(session.id, 's-gm', 1);
  signaling.addPeer('s-player', { userId: player.id, username: 'gm_player', sessionId: session.id, role: 'player' });
  signaling.addPeer('s-other', { userId: bystander.id, username: 'bystander', sessionId: elsewhere.id, role: 'gm' });

  assert.equal((await app.call('DELETE', `deleteuser?userID=${gm.id}`, { token: admin.token })).status, 200);

  assert.deepEqual(disconnected.sort(), ['s-gm', 's-player']);
  assert.equal(signaling.isGmAlreadyConnected(session.id), false);
  assert.equal(sessionService.getSessionById(session.id), undefined);
  assert.ok(signaling.getPeer('s-other'));
  signaling.setIo(null);
});

test('updateuser renames, changes the email and nickname; taken names are a 409', async () => {
  const u = await createUser('rename_me');
  await createUser('taken_name');

  const res = await post('updateuser', { userID: u.id, userName: 'renamed', email: 'New@Example.com', nickname: 'Rene' }, admin.token);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.userName, 'renamed');
  assert.equal(body.email, 'new@example.com');
  assert.equal(body.nickname, 'Rene');

  assert.equal((await post('updateuser', { userID: u.id, userName: 'TAKEN_NAME' }, admin.token)).status, 409);
  assert.equal((await post('updateuser', { userID: u.id, email: '' }, admin.token)).status, 200);
  assert.equal(db.prepare('SELECT email FROM users WHERE id = ?').get(u.id).email, null);
  assert.equal((await post('updateuser', { userID: 'no-such-user', nickname: 'x' }, admin.token)).status, 404);
});

test('resetpassword for an unknown user is a 404 without hashing', async () => {
  assert.equal((await post('resetpassword', { userID: 'nobody', newPassword: 'whatever1' }, admin.token)).status, 404);
});

test('createuser refuses a taken email with 409 before hashing', async () => {
  await createUser('mail_owner', { email: 'mine@example.com' });
  const res = await post('createuser', { userName: 'mail_thief', email: 'mine@example.com', password: 'secret-pw' }, admin.token);
  assert.equal(res.status, 409);
});
