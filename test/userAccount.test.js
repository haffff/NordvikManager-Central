'use strict';

require('./setupEnv');
// Password recovery is on only with SMTP and the public address set (config/config.js).
process.env.SMTP_HOST = 'smtp.test';
process.env.MAIL_FROM = 'noreply@test';
process.env.PUBLIC_URL = 'https://central.test/';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const authService = require('../services/authService');
const mailer = require('../services/mailer');
const { startApp, createUser, cookiePair } = require('./helpers/userApp');

// The signed-in user's own account (the profile page): nickname, email, password, deleting
// it; logging out; the public profile; and password recovery by email.

let app;
const sent = [];

before(async () => {
  app = await startApp();
  mailer.setTransport({ sendMail: async (message) => { sent.push(message); } });
});

after(() => app.server.close());

const post = (path, body, token) => app.call('POST', path, { body, token });
const waitForMail = async () => {
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 10));
};

test('the public profile shows the name and nickname, never the email', async () => {
  const u = await createUser('public_face', { email: 'hidden@example.com' });
  db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('Face', u.id);

  const res = await app.call('GET', `profile?userId=${u.id}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['createdAt', 'id', 'nickname', 'userName']);
  assert.equal(body.userName, 'public_face');
  assert.equal(body.nickname, 'Face');
  assert.equal((await app.call('GET', 'profile?userId=nope')).status, 404);
});

test('profiles: several at once, in the order asked, unknown ids left out, never the email', async () => {
  const a = await createUser('batch_a', { email: 'a@example.com' });
  const b = await createUser('batch_b');
  db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('Bee', b.id);

  const res = await app.call('GET', `profiles?ids=${b.id},nope,${a.id},${b.id}`);
  assert.equal(res.status, 200);
  const { profiles } = await res.json();
  assert.deepEqual(profiles.map((p) => p.userName), ['batch_b', 'batch_a']);
  assert.equal(profiles[0].nickname, 'Bee');
  assert.deepEqual(Object.keys(profiles[1]).sort(), ['createdAt', 'id', 'nickname', 'userName']);
});

test('profiles: no ids, or more than 100, is a 400', async () => {
  assert.equal((await app.call('GET', 'profiles')).status, 400);
  const many = Array.from({ length: 101 }, (_, i) => `id${i}`).join(',');
  assert.equal((await app.call('GET', `profiles?ids=${many}`)).status, 400);
  assert.deepEqual(await (await app.call('GET', 'profiles?ids=,,')).json(), { profiles: [] });
});

test('nickname: set, then cleared with an empty one; too long is a 400', async () => {
  const u = await createUser('nick_user');
  assert.deepEqual(await (await post('account/nickname', { nickname: '  Nicky ' }, u.token)).json(), { nickname: 'Nicky' });
  assert.deepEqual(await (await post('account/nickname', { nickname: '' }, u.token)).json(), { nickname: null });
  assert.equal((await post('account/nickname', { nickname: 'x'.repeat(51) }, u.token)).status, 400);
});

test('email: needs the current password, refuses one in use, can be removed', async () => {
  const u = await createUser('mail_changer');
  const holder = await createUser('mail_holder', { email: 'held@example.com' });
  db.prepare('UPDATE users SET email_confirmed_at = created_at WHERE id = ?').run(holder.id);

  assert.equal((await post('account/email', { email: 'new@example.com', currentPassword: 'wrong' }, u.token)).status, 401);
  assert.equal((await post('account/email', { email: 'held@example.com', currentPassword: 'secret-pw' }, u.token)).status, 409);
  const ok = await post('account/email', { email: 'New@Example.com', currentPassword: 'secret-pw' }, u.token);
  assert.deepEqual(await ok.json(), {
    email: null, emailConfirmed: false, pendingEmail: 'new@example.com', mailSent: true,
  });
  assert.deepEqual(await (await post('account/email', { email: '', currentPassword: 'secret-pw' }, u.token)).json(), {
    email: null, emailConfirmed: false, pendingEmail: null,
  });
});

test('password change: old sessions end, this client gets new tokens, the new password works', async () => {
  const u = await createUser('pw_changer');
  const otherDevice = await (await post('login', { UserName: 'pw_changer', password: 'secret-pw' })).json();

  assert.equal((await post('account/password', { currentPassword: 'nope', newPassword: 'brand-new' }, u.token)).status, 401);
  const res = await post('account/password', { currentPassword: 'secret-pw', newPassword: 'brand-new', refreshMode: 'cookie' }, u.token);
  assert.equal(res.status, 200);
  const { accessToken } = await res.json();

  assert.equal((await app.call('GET', 'checklogin', { token: u.token })).status, 401);
  assert.equal((await app.call('GET', 'checklogin', { token: otherDevice.accessToken })).status, 401);
  assert.equal((await post('refresh', { refreshToken: otherDevice.refreshToken })).status, 401);
  assert.equal((await app.call('GET', 'checklogin', { token: accessToken })).status, 200);
  assert.equal((await post('login', { UserName: 'pw_changer', password: 'brand-new' })).status, 200);
});

test('deleting your own account needs the password and signs you out', async () => {
  const u = await createUser('leaving');
  assert.equal((await post('account/delete', { currentPassword: 'wrong' }, u.token)).status, 401);
  const res = await post('account/delete', { currentPassword: 'secret-pw' }, u.token);
  assert.equal(res.status, 200);
  assert.match(cookiePair(res, 'nm_refresh'), /^nm_refresh=$/);
  assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(u.id), undefined);
});

test('the only admin cannot delete their own account', async () => {
  db.prepare('UPDATE users SET is_admin = 0').run();
  const only = await createUser('only_admin', { isAdmin: true });
  assert.equal((await post('account/delete', { currentPassword: 'secret-pw' }, only.token)).status, 409);
});

test('logout with only the refresh cookie left still signs the user out', async () => {
  await createUser('expired_access');
  const loginRes = await post('login', { UserName: 'expired_access', password: 'secret-pw', refreshMode: 'cookie' });
  const refresh = cookiePair(loginRes, 'nm_refresh');

  // No access token at all (it ran out): before, this was a 401 that kept the cookie.
  const res = await app.call('GET', 'logout', { cookie: refresh });
  assert.equal(res.status, 200);
  assert.match(cookiePair(res, 'nm_refresh'), /^nm_refresh=$/);
  assert.equal((await app.call('POST', 'refresh', { body: { refreshMode: 'cookie' }, cookie: refresh })).status, 401);
});

test('logout also ends the access tokens already handed out', async () => {
  const u = await createUser('logs_out');
  assert.equal((await app.call('GET', 'checklogin', { token: u.token })).status, 200);
  assert.equal((await app.call('POST', 'logout', { token: u.token })).status, 200);
  assert.equal((await app.call('GET', 'checklogin', { token: u.token })).status, 401);
});

test('meta says password recovery is available', async () => {
  const meta = await (await fetch(`${app.baseUrl}/api/meta`)).json();
  assert.equal(meta.passwordRecovery, true);
});

test('forgot password answers the same for unknown, mail-less and real accounts; only the last gets mail', async () => {
  await createUser('no_mail');
  await createUser('has_mail', { email: 'has.mail@example.com' });
  sent.length = 0;

  const answers = [];
  for (const login of ['nobody_at_all', 'no_mail', 'HAS_MAIL']) {
    const res = await post('forgotpassword', { login });
    answers.push([res.status, await res.json()]);
  }
  assert.deepEqual(answers[0], answers[1]);
  assert.deepEqual(answers[1], answers[2]);

  await waitForMail();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'has.mail@example.com');
  assert.match(sent[0].text, /https:\/\/central\.test\/profile\/reset#token=/);
});

test('a reset link sets the password once, ends every session, and an older link stops working', async () => {
  const u = await createUser('forgetful', { email: 'forgetful@example.com' });
  sent.length = 0;
  await post('forgotpassword', { login: 'forgetful@example.com' });
  await waitForMail();
  const first = decodeURIComponent(sent[0].text.match(/#token=(\S+)/)[1]);
  const second = authService.createPasswordResetToken(u.id);

  assert.equal((await post('resetpasswordtoken', { token: first, newPassword: 'recovered' })).status, 400);
  assert.equal((await post('resetpasswordtoken', { token: second, newPassword: 'recovered' })).status, 200);
  assert.equal((await post('resetpasswordtoken', { token: second, newPassword: 'again-again' })).status, 400);

  assert.equal((await app.call('GET', 'checklogin', { token: u.token })).status, 401);
  assert.equal((await post('login', { UserName: 'forgetful', password: 'recovered' })).status, 200);
});

test('an expired reset link is refused', async () => {
  const u = await createUser('too_late', { email: 'late@example.com' });
  const token = authService.createPasswordResetToken(u.id, new Date(Date.now() - 2 * authService.RESET_TOKEN_TTL_MS));
  assert.equal((await post('resetpasswordtoken', { token, newPassword: 'whatever1' })).status, 400);
});
