'use strict';

require('./setupEnv');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db/database');

// A database from before invites outlived their creator: created_by NOT NULL with
// ON DELETE CASCADE. The migration rebuilds the table once, keeping every invite.

test('the migration turns invites.created_by into ON DELETE SET NULL and keeps the rows', () => {
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
      nickname TEXT, avatar_url TEXT, key_bindings TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE invites (key TEXT PRIMARY KEY, created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
    INSERT INTO users (id, username, password_hash) VALUES ('old-admin', 'old_admin', 'x');
    INSERT INTO invites VALUES ('k-open', 'old-admin', '2099-01-01T00:00:00.000Z', 0), ('k-used', 'old-admin', '2099-01-01T00:00:00.000Z', 1);
  `);

  const runMigration = require('../db/migrations/001_initial');
  runMigration();
  runMigration(); // and again on the next start: nothing left to do

  const fk = db.prepare('PRAGMA foreign_key_list(invites)').all().find((f) => f.from === 'created_by');
  assert.equal(fk.on_delete, 'SET NULL');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

  const rows = db.prepare('SELECT key, created_by, use_count, max_uses FROM invites ORDER BY key').all();
  assert.deepEqual(rows, [
    { key: 'k-open', created_by: 'old-admin', use_count: 0, max_uses: 1 },
    { key: 'k-used', created_by: 'old-admin', use_count: 1, max_uses: 1 },
  ]);

  db.prepare("DELETE FROM users WHERE id = 'old-admin'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites WHERE created_by IS NULL').get().n, 2);
});
