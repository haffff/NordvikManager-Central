'use strict';

require('./setupEnv');
process.env.SMTP_HOST = 'smtp.test';
process.env.MAIL_FROM = 'noreply@test';
process.env.PUBLIC_URL = 'https://central.test/';
process.env.NO_INVITATION = 'true';
process.env.CONFIRM_MAILS_DAILY_LIMIT = '40';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const mailer = require('../services/mailer');
const emailConfirmation = require('../services/emailConfirmation');
const userService = require('../services/userService');
const { startApp, createUser } = require('./helpers/userApp');

// An address is used only once its owner opens the link mailed to it: no reset mail goes to
// a typo, and nobody can occupy someone else's address.

let app;
let sent = [];

before(async () => { app = await startApp(); });
after(() => app.server.close());
beforeEach(() => {
  sent = [];
  db.prepare('DELETE FROM mails_sent').run();
  mailer.setTransport({ sendMail: async (message) => { sent.push(message); } });
});

const post = async (path, body, token) => {
  const res = await app.call('POST', path, { body, token });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const register = (UserName, email) => post('register', { UserName, password: 'secret-pw', confirmPassword: 'secret-pw', email });
const info = async (token) => (await app.call('GET', 'userinfo', { token })).json();
const settle = () => new Promise((r) => setTimeout(r, 30));
const tokenIn = (mail) => decodeURIComponent(mail.text.match(/#token=(\S+)/)[1]);
const confirm = (mail) => post('confirmemail', { token: tokenIn(mail) });
const changeEmail = (token, email) => post('account/email', { email, currentPassword: 'secret-pw' }, token);

test('registering: the address waits, gets no reset mail, and counts once confirmed', async () => {
  const reg = await register('newbie', 'newbie@example.com');
  assert.equal(reg.status, 201);
  assert.equal(reg.body.pendingEmail, 'newbie@example.com');
  assert.equal(reg.body.mailSent, true);
  await settle();
  const [mail] = sent;
  assert.equal(mail.to, 'newbie@example.com');
  assert.match(mail.text, /https:\/\/central\.test\/profile\/confirm#token=/);

  sent = [];
  await post('forgotpassword', { login: 'newbie' });
  await post('forgotpassword', { login: 'newbie@example.com' });
  await settle();
  assert.equal(sent.length, 0);

  assert.deepEqual((await confirm(mail)).body, { userName: 'newbie', email: 'newbie@example.com' });
  const me = await info(reg.body.accessToken);
  assert.equal(me.email, 'newbie@example.com');
  assert.equal(me.emailConfirmed, true);
  assert.equal(me.pendingEmail, null);

  await post('forgotpassword', { login: 'newbie' });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal((await confirm(mail)).status, 400); // used up
});

test('a waiting address is not taken: the first to confirm gets it, the other is told', async () => {
  const squatter = await register('squatter', 'owner@example.com');
  const owner = await register('owner', 'owner@example.com');
  assert.deepEqual([squatter.status, owner.status], [201, 201]);
  await settle();

  assert.equal((await confirm(sent[1])).status, 200);
  const late = await confirm(sent[0]);
  assert.equal(late.status, 409);
  assert.match(late.body.error, /already used/);
  assert.equal((await register('third', 'owner@example.com')).status, 409);
});

test('an address saved before this existed stays in use, but goes to whoever confirms it', async () => {
  const old = await createUser('from_before', { email: 'legacy@example.com' });
  await post('forgotpassword', { login: 'from_before' });
  await settle();
  assert.equal(sent.length, 1);

  sent = [];
  assert.equal((await register('real_owner', 'legacy@example.com')).status, 201);
  await settle();
  assert.equal((await confirm(sent[0])).status, 200);
  assert.equal(userService.findById(old.id).email, null);
});

test('an old address can be confirmed by asking for the mail, or by resetting the password', async () => {
  const a = await createUser('old_a', { email: 'old_a@example.com' });
  assert.equal((await post('account/email/resend', undefined, a.token)).status, 200);
  await settle();
  assert.equal((await confirm(sent[0])).status, 200);
  assert.ok(userService.findById(a.id).email_confirmed_at);
  assert.equal((await post('account/email/resend', undefined, a.token)).status, 409);

  sent = [];
  const b = await createUser('old_b', { email: 'old_b@example.com' });
  await post('forgotpassword', { login: 'old_b' });
  await settle();
  assert.equal((await post('resetpasswordtoken', { token: tokenIn(sent[0]), newPassword: 'another-pw' })).status, 200);
  assert.ok(userService.findById(b.id).email_confirmed_at);
});

test('changing the email: the old one stays in use and is told; only the newest link works', async () => {
  const u = await createUser('changes', { email: 'first@example.com' });
  const typo = await changeEmail(u.token, 'typo@example.com');
  assert.equal(typo.body.email, 'first@example.com');
  assert.equal(typo.body.pendingEmail, 'typo@example.com');
  assert.equal(typo.body.mailSent, true);
  await changeEmail(u.token, 'second@example.com');
  await settle();
  const to = (address) => sent.find((m) => m.to === address);
  assert.match(to('first@example.com').text, /change your password/);

  assert.equal((await confirm(to('typo@example.com'))).status, 400);
  assert.equal((await confirm(to('second@example.com'))).status, 200);
  assert.equal(userService.findById(u.id).email, 'second@example.com');

  // Back to the one in use: nothing is waiting any more.
  await changeEmail(u.token, 'third@example.com');
  assert.equal((await changeEmail(u.token, 'second@example.com')).body.pendingEmail, null);
  // Removing it removes one that waits, too.
  await changeEmail(u.token, 'third@example.com');
  assert.deepEqual((await changeEmail(u.token, '')).body, { email: null, emailConfirmed: false, pendingEmail: null });
});

test('an expired link is refused', async () => {
  const u = await createUser('slow');
  emailConfirmation.request(u.id, 'slow@example.com', new Date(Date.now() - emailConfirmation.TOKEN_TTL_MS - 1000));
  await settle();
  assert.equal((await confirm(sent[0])).status, 400);
});

test('one address gets 3 mails a day, whoever asks, also after an account is deleted', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await register(`flood_${i}`, 'victim@example.com')).body.mailSent, true);
  userService.deleteUser(userService.findByName('flood_0').id);

  const fourth = await register('flood_3', 'victim@example.com');
  assert.equal(fourth.status, 201);
  assert.equal(fourth.body.mailSent, false);
  assert.equal((await post('account/email/resend', undefined, fourth.body.accessToken)).status, 429);
  await settle();
  assert.equal(sent.length, 3);
});

test('all accounts together stop at the daily cap; a mail that failed does not count', async () => {
  const u = await createUser('many');
  mailer.setTransport({ sendMail: async () => { throw new Error('refused'); } });
  for (let i = 0; i < 4; i++) assert.equal(emailConfirmation.request(u.id, `bounce${i}@example.com`), true);
  await settle();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mails_sent').get().n, 0);

  mailer.setTransport({ sendMail: async () => {} });
  for (let i = 0; i < 40; i++) assert.equal(emailConfirmation.request(u.id, `n${i}@example.com`), true);
  assert.equal(emailConfirmation.request(u.id, 'one-more@example.com'), false);
  // A day later there is room again.
  assert.equal(emailConfirmation.request(u.id, 'one-more@example.com', new Date(Date.now() + 25 * 3600000)), true);
});

test("an admin's entry counts as confirmed and replaces one waiting", async () => {
  const admin = await createUser('boss', { isAdmin: true });
  const reg = await register('helped', 'wrong@example.com');
  const id = userService.findByName('helped').id;

  const res = await post('updateuser', { userID: id, email: 'right@example.com' }, admin.token);
  assert.equal(res.body.emailConfirmed, true);
  assert.equal(res.body.pendingEmail, null);
  assert.equal((await info(reg.body.accessToken)).email, 'right@example.com');
});
