'use strict';

const { randomUUID } = require('crypto');
const db = require('../db/database');

const PAGE_SIZE = 10;

// maxUses: how many accounts the key can register; null = unlimited (one key for a group).
function generateInvite(createdBy, hoursValid = 24, maxUses = 1) {
  const key = randomUUID();
  const expiresAt = new Date(Date.now() + hoursValid * 3600000).toISOString();
  db.prepare(
    'INSERT INTO invites (key, created_by, expires_at, max_uses) VALUES (?, ?, ?, ?)'
  ).run(key, createdBy, expiresAt, maxUses);
  return key;
}

function isUsedUp(invite) {
  return invite.max_uses !== null && invite.use_count >= invite.max_uses;
}

function validateInvite(key) {
  const invite = db.prepare('SELECT * FROM invites WHERE key = ?').get(key);
  if (!invite) return false;
  if (isUsedUp(invite)) return false;
  if (new Date(invite.expires_at) < new Date()) return false;
  return true;
}

function consumeInvite(key) {
  db.prepare(
    `UPDATE invites SET use_count = use_count + 1,
       used = CASE WHEN max_uses IS NOT NULL AND use_count + 1 >= max_uses THEN 1 ELSE used END
     WHERE key = ?`
  ).run(key);
}

/**
 * Uses one of the invite's places if it is still valid, in one statement: true if it did.
 * Registration checks the code first and hashes the password in between, so two
 * registrations can reach this together; only the places left are given out.
 */
function tryConsumeInvite(key) {
  const result = db.prepare(
    `UPDATE invites SET use_count = use_count + 1,
       used = CASE WHEN max_uses IS NOT NULL AND use_count + 1 >= max_uses THEN 1 ELSE used END
     WHERE key = ? AND (max_uses IS NULL OR use_count < max_uses) AND expires_at > ?`
  ).run(key, new Date().toISOString());
  return result.changes === 1;
}

function listInvites(page = 1) {
  const offset = (page - 1) * PAGE_SIZE;
  const total = db.prepare('SELECT COUNT(*) as count FROM invites').get().count;
  // createdByName: the creator's username, or null once their account is deleted (the
  // invite stays usable; created_by is set to NULL).
  const data = db
    .prepare(
      `SELECT i.key, i.created_by, u.username AS createdByName, i.expires_at, i.used, i.max_uses, i.use_count
       FROM invites i LEFT JOIN users u ON u.id = i.created_by
       ORDER BY i.rowid DESC LIMIT ? OFFSET ?`
    )
    .all(PAGE_SIZE, offset);

  return { data, page, total, count: data.length };
}

function deleteInvite(key) {
  const result = db.prepare('DELETE FROM invites WHERE key = ?').run(key);
  return result.changes > 0;
}

module.exports = { generateInvite, validateInvite, consumeInvite, tryConsumeInvite, listInvites, deleteInvite };
