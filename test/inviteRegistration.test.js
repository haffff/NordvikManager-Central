'use strict';

require('./setupEnv');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../db/database');
const runMigration = require('../db/migrations/001_initial');
const inviteService = require('../services/inviteService');
const mountRoutes = require('../routes/index');

let server;
let baseUrl;
let inviteCode;
let requests = 0;

before(async () => {
  runMigration();
  const adminId = randomUUID();
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(adminId, 'register-admin', 'x');
  inviteCode = inviteService.generateInvite(adminId, 24, null);

  const app = express();
  app.set('trust proxy', 1); // each request gets its own address: registering is limited per IP
  app.use(express.json());
  app.use(cookieParser());
  mountRoutes(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const register = (UserName, email) =>
  fetch(`${baseUrl}/api/user/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.0.${++requests}` },
    body: JSON.stringify({ UserName, email, password: 'secret-pw', confirmPassword: 'secret-pw', inviteCode }),
  });

test('several accounts can register without an email', async () => {
  assert.equal((await register('no_mail_1', '')).status, 201);
  assert.equal((await register('no_mail_2', '')).status, 201);
});

test('an email already in use answers 409 with a reason, not 500', async () => {
  assert.equal((await register('mail_1', 'same@example.com')).status, 201);
  const res = await register('mail_2', 'SAME@example.com');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "This email address is already used by another account." });
});

test('Gmail spellings of the same address count as one email', async () => {
  assert.equal((await register('gmail_1', 'me.too@gmail.com')).status, 201);
  const res = await register('gmail_2', 'metoo+second@gmail.com');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "This email address is already used by another account." });
});

test('a taken username answers 409', async () => {
  assert.equal((await register('same_name')).status, 201);
  const res = await register('SAME_NAME');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "This username is already taken. Please choose another." });
});

test('a refused email does not use up the invite or create the account', async () => {
  const uses = () => db.prepare('SELECT use_count FROM invites WHERE key = ?').get(inviteCode).use_count;
  assert.equal((await register('invite_1', 'invite@example.com')).status, 201);
  const before = uses();
  assert.equal((await register('invite_2', 'invite@example.com')).status, 409);
  assert.equal(uses(), before);
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get('invite_2'), undefined);
});

test('checking a valid invite answers JSON: the player page treats any other body as an invalid invite', async () => {
  const res = await fetch(`${baseUrl}/api/user/CheckRegistrationKey?key=${inviteCode}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { result: 'ok' });
});

test('checking an unknown invite answers 400', async () => {
  const res = await fetch(`${baseUrl}/api/user/CheckRegistrationKey?key=nope`);
  assert.equal(res.status, 400);
});
