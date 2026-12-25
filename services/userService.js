'use strict';

const { randomUUID } = require('crypto');
const db = require('../db/database');
const signaling = require('./signalingService');

// Every read and write of the users table the routes need. Routes check input and
// permissions; this keeps the rules that hold however a change comes in: names and emails
// stay unique, and the server always keeps at least one admin.

const PAGE_SIZE = 10;

/** An error a route answers with as it is (status and message). */
class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

const LAST_ADMIN = 'The server needs at least one admin: make someone else an admin first';

// Which unique column a failed INSERT or UPDATE on users ran into ('username' or 'email'), or null.
function takenColumn(err) {
  if (err?.code !== 'SQLITE_CONSTRAINT_UNIQUE') return null;
  return /users\.email/.test(err.message) ? 'email' : /users\.username/.test(err.message) ? 'username' : null;
}

const TAKEN_MESSAGE = { username: "This username is already taken. Please choose another.", email: "This email address is already used by another account." };

// Runs a write; a unique column it runs into becomes a 409 naming it.
function uniqueWrite(fn) {
  try {
    return fn();
  } catch (err) {
    const taken = takenColumn(err);
    if (taken) throw new UserError(409, TAKEN_MESSAGE[taken]);
    throw err;
  }
}

function findById(id) {
  if (typeof id !== 'string' || !id) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
}

function findByName(username) {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) ?? null;
}

function findByEmail(email) {
  if (!email) return null;
  return db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email) ?? null;
}

/** By username, or by email when it contains an @ (usernames can't). */
function findByLogin(login) {
  if (typeof login !== 'string' || !login.trim()) return null;
  const value = login.trim();
  return value.includes('@') ? findByEmail(value.toLowerCase()) : findByName(value);
}

/** Whether a username or email is already someone else's (cheap checks before a hash). */
function nameTaken(username, exceptId = null) {
  const user = findByName(username);
  return !!user && user.id !== exceptId;
}

/**
 * With `confirmedOnly` (the server confirms emails), an address an account never confirmed
 * isn't taken: whoever confirms it gets it (confirmEmail).
 */
function emailTaken(email, exceptId = null, { confirmedOnly = false } = {}) {
  const user = findByEmail(email);
  return !!user && user.id !== exceptId && (!confirmedOnly || !!user.email_confirmed_at);
}

/**
 * Adds an account with an already hashed password; `beforeInsert`, if given, runs in the
 * same transaction and may return a reason to stop (registration uses it for the invite).
 * Returns the new id, or { refused: reason }.
 */
function create({ username, email = null, emailConfirmed = false, passwordHash, isAdmin = false }, { beforeInsert } = {}) {
  const id = randomUUID();
  const refused = uniqueWrite(() =>
    db.transaction(() => {
      const reason = beforeInsert?.();
      if (reason) return reason;
      db.prepare('INSERT INTO users (id, username, email, email_confirmed_at, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, username, email || null, email && emailConfirmed ? new Date().toISOString() : null, passwordHash, isAdmin ? 1 : 0);
      return null;
    })()
  );
  return refused ? { refused } : { id };
}

/**
 * Changes a user's username, email and/or nickname; a field left undefined is kept, an
 * email or nickname given as null or '' is cleared. An email set here is in use at once
 * (`emailConfirmed`: an admin vouches for it) and replaces one waiting for confirmation.
 * Returns the updated row; 404/409 as UserError.
 */
function update(id, { username, email, emailConfirmed = false, nickname }) {
  const sets = [];
  const args = [];
  if (username !== undefined) { sets.push('username = ?'); args.push(username); }
  if (email !== undefined) {
    sets.push('email = ?', 'email_confirmed_at = ?', 'pending_email = NULL');
    args.push(email || null, email && emailConfirmed ? new Date().toISOString() : null);
  }
  if (nickname !== undefined) { sets.push('nickname = ?'); args.push(nickname || null); }
  const before = findById(id);
  if (!before) throw new UserError(404, 'User not found');
  if (sets.length) {
    uniqueWrite(() =>
      db.transaction(() => {
        db.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...args, id);
        if (email !== undefined && (email || null) !== before.email) voidResetLinks(id);
      })()
    );
  }
  return findById(id);
}

// Recovery links already mailed stop working when the password or the email changes: the
// mailbox they went to may no longer be the owner's.
function voidResetLinks(id) {
  db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(id);
}

/** Whether the user may run games: true, or false to refuse it (services/hosting.js). 404 if unknown. */
function setTrusted(id, trusted) {
  const { changes } = db.prepare("UPDATE users SET trusted = ?, updated_at = datetime('now') WHERE id = ?").run(trusted ? 1 : 0, id);
  if (!changes) throw new UserError(404, 'User not found');
}

/** The address the user wants to use, until they confirm it; null = none. */
function setPendingEmail(id, email) {
  db.prepare("UPDATE users SET pending_email = ?, updated_at = datetime('now') WHERE id = ?").run(email, id);
}

/**
 * `email` is proven to be the user's: it becomes the account's. An account that had it
 * without ever confirming it loses it; one that confirmed it keeps it (409).
 */
function confirmEmail(id, email) {
  db.prepare('UPDATE users SET email = NULL WHERE email = ? COLLATE NOCASE AND id <> ? AND email_confirmed_at IS NULL').run(email, id);
  return update(id, { email, emailConfirmed: true });
}

/** The address in use is proven to be the user's (a mailed link was opened). */
function markEmailConfirmed(id) {
  db.prepare('UPDATE users SET email_confirmed_at = ? WHERE id = ? AND email IS NOT NULL AND email_confirmed_at IS NULL')
    .run(new Date().toISOString(), id);
}

/** Stores a new (hashed) password; mailed recovery links stop working. False if the user is gone. */
function setPassword(id, passwordHash) {
  return db.transaction(() => {
    const result = db
      .prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
      .run(passwordHash, id);
    voidResetLinks(id);
    return result.changes === 1;
  })();
}

/** Stores the user's keyboard bindings (checked by the route), as JSON. */
function setKeyBindings(id, bindings) {
  db.prepare("UPDATE users SET key_bindings = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(bindings), id);
}

const adminCount = () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get().n;

/** Grants or takes away admin. Never takes it from the last admin (409). */
function setAdmin(id, isAdmin) {
  db.transaction(() => {
    const user = findById(id);
    if (!user) throw new UserError(404, 'User not found');
    if (!isAdmin && user.is_admin === 1 && adminCount() <= 1) throw new UserError(409, LAST_ADMIN);
    db.prepare("UPDATE users SET is_admin = ?, updated_at = datetime('now') WHERE id = ?").run(isAdmin ? 1 : 0, id);
  })();
}

const KICKED = 'Your account was deleted';

/**
 * Deletes the account. Its game sessions, memberships, refresh tokens and recovery links
 * go with it (ON DELETE CASCADE); the invites it made stay, made by nobody. Anyone it had
 * connected to signaling, and everyone in the sessions it owned, is disconnected. Never
 * deletes the last admin (409).
 */
function deleteUser(id) {
  const ownedSessions = db.transaction(() => {
    const user = findById(id);
    if (!user) throw new UserError(404, 'User not found');
    if (user.is_admin === 1 && adminCount() <= 1) throw new UserError(409, LAST_ADMIN);
    const owned = db.prepare('SELECT id FROM game_sessions WHERE owner_id = ?').all(id).map((r) => r.id);
    // What an administrator hid can't come back from another account (contentService.remove).
    db.prepare("INSERT OR IGNORE INTO content_blocked (sha256) SELECT sha256 FROM content_items WHERE owner_id = ? AND status = 'hidden'").run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return new Set(owned);
  })();
  signaling.evictWhere((peer) => peer.userId === id || ownedSessions.has(peer.sessionId), { error: KICKED });
}

/** A page of users, newest first, optionally only those whose name or email contains `q`. */
function list(page = 1, q = '') {
  const offset = (page - 1) * PAGE_SIZE;
  const filter = q ? `WHERE username LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR pending_email LIKE ? ESCAPE '\\'` : '';
  const pattern = `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const filterArgs = q ? [pattern, pattern, pattern] : [];
  const total = db.prepare(`SELECT COUNT(*) AS count FROM users ${filter}`).get(...filterArgs).count;
  const rows = db
    .prepare(
      `SELECT id, username, email, email_confirmed_at, pending_email, is_admin, trusted, may_upload, nickname, avatar_url, created_at,
              (SELECT COUNT(*) FROM game_sessions gs WHERE gs.owner_id = users.id) AS games
       FROM users ${filter} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`
    )
    .all(...filterArgs, PAGE_SIZE, offset);
  const data = rows.map(toAdminListItem);
  const newToday = db.prepare("SELECT COUNT(*) AS count FROM users WHERE created_at >= datetime('now', '-1 day')").get().count;
  return { data, page, total, count: data.length, newToday };
}

/** The shape the admin panel's list uses. */
function toAdminListItem(u) {
  return {
    id: u.id,
    userName: u.username,
    email: u.email,
    emailConfirmed: !!u.email_confirmed_at,
    pendingEmail: u.pending_email ?? null,
    admin: u.is_admin === 1,
    trusted: u.trusted === null ? null : u.trusted === 1,
    mayUpload: u.may_upload == null ? null : u.may_upload === 1,
    nickname: u.nickname,
    avatarUrl: u.avatar_url,
    createdAt: u.created_at,
    games: u.games ?? 0,
  };
}

/** Most profiles one request may ask for (GET /api/user/profiles). */
const MAX_PROFILES_PER_REQUEST = 100;

/** The public profiles of the ids that are accounts, in the order asked; unknown ids are left out. */
function findPublicProfiles(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id))];
  if (!unique.length) return [];
  const rows = db
    .prepare(`SELECT * FROM users WHERE id IN (${unique.map(() => '?').join(',')})`)
    .all(...unique);
  const byId = new Map(rows.map((u) => [u.id, u]));
  return unique.filter((id) => byId.has(id)).map((id) => toPublicProfile(byId.get(id)));
}

/** What anyone may see of an account: no email, nothing about admin. */
function toPublicProfile(u) {
  return { id: u.id, userName: u.username, nickname: u.nickname ?? null, createdAt: u.created_at };
}

module.exports = {
  PAGE_SIZE,
  UserError,
  takenColumn,
  findById,
  findByName,
  findByEmail,
  findByLogin,
  nameTaken,
  emailTaken,
  create,
  update,
  setTrusted,
  setPendingEmail,
  confirmEmail,
  markEmailConfirmed,
  setPassword,
  setKeyBindings,
  setAdmin,
  deleteUser,
  list,
  toAdminListItem,
  toPublicProfile,
  findPublicProfiles,
  MAX_PROFILES_PER_REQUEST,
};
