'use strict';

require('./setupEnv');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');
const runMigration = require('../db/migrations/001_initial');

test('accounts from before the update are trusted and keep their email, unconfirmed; new ones are undecided', () => {
  runMigration();
  for (const column of ['trusted', 'pending_email', 'email_confirmed_at']) db.prepare(`ALTER TABLE users DROP COLUMN ${column}`).run();
  const add = (id) => db.prepare("INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, 'x')").run(id, id, `${id}@example.com`);
  const row = (id) => db.prepare('SELECT trusted, email, email_confirmed_at, pending_email FROM users WHERE id = ?').get(id);
  add('old');

  runMigration();
  add('new');
  runMigration();

  assert.deepEqual(row('old'), { trusted: 1, email: 'old@example.com', email_confirmed_at: null, pending_email: null });
  assert.equal(row('new').trusted, null);
});
