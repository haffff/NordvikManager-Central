'use strict';

require('./setupEnv');
process.env.SMTP_HOST = 'smtp.test';
process.env.SMTP_PORT = '465';
process.env.MAIL_FROM = 'noreply@test';
process.env.PUBLIC_URL = 'https://central.test/';
process.env.NO_INVITATION = 'true';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const config = require('../config/config');
const mailer = require('../services/mailer');
const { startApp, createUser } = require('./helpers/userApp');

// What gets in the way of real people registering and recovering a password: which mailbox
// the mail goes to, which links still work, and the per-address limits.

let app;
const sent = [];
const toSent = { sendMail: async (message) => { sent.push(message); } };

before(async () => { app = await startApp(); });
after(() => app.server.close());
beforeEach(() => {
  sent.length = 0;
  mailer.setTransport(toSent);
});

const post = (path, body, { token, sameIp } = {}) => app.call('POST', path, { body, token, sameIp });
const register = (UserName, extra = {}, options) =>
  post('register', { UserName, password: 'secret-pw', confirmPassword: 'secret-pw', ...extra }, options);

/** Presses Confirm for an address just registered or changed to. */
async function confirmEmail(address) {
  const find = () => sent.find((m) => m.to === address && m.text.includes('/profile/confirm#token='));
  for (let i = 0; i < 50 && !find(); i++) await new Promise((r) => setTimeout(r, 10));
  const token = decodeURIComponent(find().text.match(/#token=(\S+)/)[1]);
  assert.equal((await post('confirmemail', { token })).status, 200);
}

async function resetMail(login) {
  sent.length = 0;
  assert.equal((await post('forgotpassword', { login })).status, 200);
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1, `a mail for ${login}`);
  return { to: sent[0].to, text: sent[0].text, token: decodeURIComponent(sent[0].text.match(/#token=(\S+)/)[1]) };
}

test('a Yahoo address with a dash is kept as it is: without the tag it is another mailbox', async () => {
  assert.equal((await register('yahoo_a', { email: 'name-dnd@yahoo.com' })).status, 201);
  assert.equal((await register('yahoo_b', { email: 'name-other@yahoo.com' })).status, 201);
  await confirmEmail('name-dnd@yahoo.com');
  await confirmEmail('name-other@yahoo.com');

  assert.equal((await resetMail('yahoo_a')).to, 'name-dnd@yahoo.com');
  assert.equal((await resetMail('name-other@yahoo.com')).to, 'name-other@yahoo.com');
});

test('an email stored as it was typed (the first admin\'s) is found by email too', async () => {
  await createUser('seeded', { email: 'John.Doe@gmail.com' });

  assert.equal((await resetMail('John.Doe@gmail.com')).to, 'John.Doe@gmail.com');
  assert.equal((await resetMail('john.doe@gmail.com')).to, 'John.Doe@gmail.com');
});

test('changing the email voids a link mailed to the old address; saving the same one does not', async () => {
  const u = await createUser('mover', { email: 'old@example.com' });
  const { token } = await resetMail('mover');
  const save = (email) => post('account/email', { email, currentPassword: 'secret-pw' }, { token: u.token });
  const live = () => db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND used = 0').get(u.id).n;

  assert.equal((await save('old@example.com')).status, 200);
  assert.equal(live(), 1);
  assert.equal((await save('new@example.com')).status, 200);
  assert.equal(live(), 1); // the old address is in use until the new one is confirmed
  await confirmEmail('new@example.com');
  assert.equal((await post('resetpasswordtoken', { token, newPassword: 'someone-else' })).status, 400);
});

test('changing the password voids a link already mailed', async () => {
  const u = await createUser('changer', { email: 'changer@example.com' });
  const { token } = await resetMail('changer');

  const changed = await post('account/password', { currentPassword: 'secret-pw', newPassword: 'changed-pw' }, { token: u.token });
  assert.equal(changed.status, 200);
  assert.equal((await post('resetpasswordtoken', { token, newPassword: 'someone-else' })).status, 400);
});

test('after too many failed logins, a reset password works at once', async () => {
  await createUser('locked_out', { email: 'locked@example.com' });
  const here = { sameIp: '10.200.0.1' };
  const login = (password) => post('login', { UserName: 'locked_out', password }, here);
  // One at a time: the password workers refuse (503) what they have no room for.
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong-pw')).status, 401);
  assert.equal((await login('secret-pw')).status, 429);

  const { token, text } = await resetMail('locked_out');
  assert.match(text, /only the link in the newest mail works/);
  assert.equal((await post('resetpasswordtoken', { token, newPassword: 'brand-new' }, here)).status, 200);
  assert.equal((await login('brand-new')).status, 200);
});

test('failed registrations do not use up the address\'s places; accounts made do', async () => {
  const here = { sameIp: '10.200.0.2' };
  for (let i = 0; i < 12; i++) assert.equal((await register('bad name', {}, here)).status, 400);

  for (let i = 0; i < 10; i++) assert.equal((await register(`friend_${i}`, {}, here)).status, 201);
  assert.equal((await register('friend_too_many', {}, here)).status, 429);
});

test('endless failed registrations are stopped too', async () => {
  const here = { sameIp: '10.200.0.3' };
  for (let i = 0; i < 60; i++) assert.equal((await register('bad name', {}, here)).status, 400);
  assert.equal((await register('bad name', {}, here)).status, 429);
});

test('the mail settings are checked without throwing; port 465 means TLS', async () => {
  assert.equal(config.mail.secure, true);
  mailer.setTransport({ verify: async () => true });
  assert.equal(await mailer.check(), true);
  for (const good of ['noreply@example.com', 'NordvikManager <noreply@example.com>', '"Nordvik, GM" <a.b+c@mail.example.org>']) {
    assert.equal(mailer.fromAddressProblem(good), null, good);
  }
  assert.match(mailer.fromAddressProblem('NordvikManager noreply@example.com'), /<…>/);
  assert.match(mailer.fromAddressProblem('NordvikManager <noreply>'), /not an email address/);
  assert.match(mailer.fromAddressProblem(''), /not an email address/);
  mailer.setTransport({ verify: async () => { throw new Error('535 authentication failed'); } });
  assert.equal(await mailer.check(), false);
});
