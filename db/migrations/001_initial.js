'use strict';

const fs = require('fs');
const path = require('path');
const db = require('../database');

function runMigration() {
  const schemaPath = path.join(__dirname, '..', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const runAll = db.transaction(() => {
    for (const statement of statements) {
      db.prepare(statement).run();
    }
  });

  runAll();

  // Add is_public column to game_sessions if it was created before this field existed
  const columns = db.prepare('PRAGMA table_info(game_sessions)').all();
  if (!columns.some((c) => c.name === 'is_public')) {
    db.prepare('ALTER TABLE game_sessions ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0').run();
    console.log('[migration] added is_public column to game_sessions');
  }

  // Reusable invites: max_uses (NULL = unlimited) and use_count. An invite already used
  // under the old one-shot rule counts as one use of one.
  const inviteColumns = db.prepare('PRAGMA table_info(invites)').all();
  if (!inviteColumns.some((c) => c.name === 'max_uses')) {
    db.prepare('ALTER TABLE invites ADD COLUMN max_uses INTEGER DEFAULT 1').run();
    db.prepare('ALTER TABLE invites ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0').run();
    db.prepare('UPDATE invites SET use_count = used').run();
    console.log('[migration] added max_uses/use_count columns to invites');
  }

  // When the session's GM backend last connected (session expiry). Existing sessions start
  // counting from now instead of being expired straight away.
  if (!columns.some((c) => c.name === 'last_gm_seen_at')) {
    db.prepare('ALTER TABLE game_sessions ADD COLUMN last_gm_seen_at TEXT').run();
    db.prepare('UPDATE game_sessions SET last_gm_seen_at = ?').run(new Date().toISOString());
    console.log('[migration] added last_gm_seen_at column to game_sessions');
  }

  // Bumped when the user logs out or has the password reset: GM signaling tickets carry the
  // generation they were issued in, and older ones are refused (services/authService.js).
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((c) => c.name === 'ticket_generation')) {
    db.prepare('ALTER TABLE users ADD COLUMN ticket_generation INTEGER NOT NULL DEFAULT 0').run();
    console.log('[migration] added ticket_generation column to users');
  }

  // Accounts from before trust existed keep running their games.
  if (!userColumns.some((c) => c.name === 'trusted')) {
    db.prepare('ALTER TABLE users ADD COLUMN trusted INTEGER').run();
    db.prepare('UPDATE users SET trusted = 1').run();
    console.log('[migration] added trusted column to users, existing accounts are trusted');
  }

  // Email confirmation. Addresses saved before it stay in use, as not confirmed.
  if (!userColumns.some((c) => c.name === 'pending_email')) {
    db.prepare('ALTER TABLE users ADD COLUMN email_confirmed_at TEXT').run();
    db.prepare('ALTER TABLE users ADD COLUMN pending_email TEXT COLLATE NOCASE').run();
    console.log('[migration] added email_confirmed_at/pending_email columns to users');
  }

  if (!userColumns.some((c) => c.name === 'may_upload')) {
    db.prepare('ALTER TABLE users ADD COLUMN may_upload INTEGER').run();
    console.log('[migration] added may_upload column to users');
  }

  // Invites outlive the account that made them: deleting a user used to delete every invite
  // they'd handed out (ON DELETE CASCADE). SQLite can't change a foreign key in place, so
  // the table is rebuilt once, with created_by nullable and set to NULL instead.
  const inviteFk = db.prepare('PRAGMA foreign_key_list(invites)').all().find((fk) => fk.from === 'created_by');
  if (inviteFk && inviteFk.on_delete !== 'SET NULL') {
    rebuildInvites();
    console.log('[migration] invites.created_by now ON DELETE SET NULL');
  }

  console.log('[migration] 001_initial applied');
}

// Copies invites into a table with the new created_by rule. foreign_keys has to be off for
// the swap (it can't change inside a transaction), and is turned back on whatever happens.
function rebuildInvites() {
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.prepare(`CREATE TABLE invites_new (
        key         TEXT PRIMARY KEY,
        created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
        expires_at  TEXT NOT NULL,
        used        INTEGER NOT NULL DEFAULT 0,
        max_uses    INTEGER DEFAULT 1,
        use_count   INTEGER NOT NULL DEFAULT 0
      )`).run();
      db.prepare(`INSERT INTO invites_new (key, created_by, expires_at, used, max_uses, use_count)
        SELECT key, created_by, expires_at, used, max_uses, use_count FROM invites`).run();
      // A creator already gone (foreign keys were off at some point) becomes "deleted user".
      db.prepare('UPDATE invites_new SET created_by = NULL WHERE created_by NOT IN (SELECT id FROM users)').run();
      db.prepare('DROP TABLE invites').run();
      db.prepare('ALTER TABLE invites_new RENAME TO invites').run();
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

module.exports = runMigration;
