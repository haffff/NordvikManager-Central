'use strict';

const { randomUUID } = require('crypto');
const passwords = require('./passwords');
const db = require('../db/database');

// A game's password is hashed like an account's (services/passwords.js), with fewer rounds.
const GAME_PASSWORD_ROUNDS = 10;

/** The new session, or null when the owner already has `maxGames` (0 = no limit). */
async function createSession(ownerId, { name, summary, description, imageData, passwordRequired, password, isPublic }, { maxGames = 0 } = {}) {
  const full = () => maxGames > 0 && db.prepare('SELECT COUNT(*) AS count FROM game_sessions WHERE owner_id = ?').get(ownerId).count >= maxGames;
  if (full()) return null;
  const id = randomUUID();
  const passwordHash = passwordRequired && password
    ? await passwords.hash(password, GAME_PASSWORD_ROUNDS)
    : null;
  if (full()) return null; // others may have been made during the hash

  db.prepare(
    `INSERT INTO game_sessions (id, name, summary, description, image_data, password_hash, password_required, is_public, owner_id, last_gm_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, name, summary || null, description || null, imageData || null, passwordHash, passwordRequired ? 1 : 0, isPublic ? 1 : 0, ownerId, new Date().toISOString());

  return getSessionById(id);
}

// The session's GM backend just connected: session expiry counts from now.
function touchSession(sessionId, now = new Date()) {
  db.prepare('UPDATE game_sessions SET last_gm_seen_at = ? WHERE id = ?').run(now.toISOString(), sessionId);
}

function getSessionById(id) {
  return db.prepare('SELECT * FROM game_sessions WHERE id = ?').get(id);
}

function getSessionsForUser(userId) {
  return db
    .prepare(
      `SELECT gs.* FROM game_sessions gs
       WHERE gs.owner_id = ?
       UNION
       SELECT gs.* FROM game_sessions gs
       JOIN session_players sp ON sp.session_id = gs.id
       WHERE sp.user_id = ?
       ORDER BY gs.created_at DESC`
    )
    .all(userId, userId);
}

/**
 * Every game the user has registered here, whether its GM server runs or not (they all
 * count toward MAX_GAMES_PER_ACCOUNT), the most recently started first, with how many
 * players have joined each.
 */
function getRegisteredSessions(ownerId) {
  return db
    .prepare(
      `SELECT gs.id, gs.name, gs.is_public, gs.password_required, gs.created_at, gs.last_gm_seen_at,
              (SELECT COUNT(*) FROM session_players sp WHERE sp.session_id = gs.id) AS players
       FROM game_sessions gs
       WHERE gs.owner_id = ?
       ORDER BY gs.last_gm_seen_at IS NULL, gs.last_gm_seen_at DESC, gs.created_at DESC`
    )
    .all(ownerId);
}

async function joinSession(userId, sessionId, password) {
  const session = db.prepare('SELECT * FROM game_sessions WHERE id = ?').get(sessionId);
  if (!session) return { error: 'Session not found', status: 404 };

  // The owner may open their own game from the player client (e.g. away from the GM
  // server). No password and no member row: the GM backend maps them to its Game Master
  // player by Central user id, and getgames already lists the session through owner_id.
  if (session.owner_id === userId) return { ok: true, sessionId };

  // Members already passed the password check when they first joined. Checking membership
  // first lets them back in without it — e.g. after the player client switches to the
  // build matching the GM's protocol version and re-joins via ?game=.
  const existing = db
    .prepare('SELECT id FROM session_players WHERE session_id = ? AND user_id = ?')
    .get(sessionId, userId);
  if (existing) return { error: 'Already joined', status: 409, sessionId };

  if (session.password_required) {
    // Made by a GM backend that didn't send the password; it sends it with its next start.
    if (!session.password_hash) {
      return { error: "This game's password isn't set up yet. Ask the GM to start the game again.", status: 503 };
    }
    if (!password) return { error: 'This game is password-protected. Enter its password to join.', status: 400 };
    if (!(await passwords.compare(password, session.password_hash))) {
      return { error: "The game's password is incorrect.", status: 401 };
    }
  }

  // Two joins of one player can overlap while the password is checked: the second finds
  // the first one's row.
  try {
    db.prepare(
      'INSERT INTO session_players (id, session_id, user_id) VALUES (?, ?, ?)'
    ).run(randomUUID(), sessionId, userId);
  } catch (err) {
    if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') return { error: 'Already joined', status: 409, sessionId };
    throw err;
  }

  return { ok: true, sessionId };
}

/** True for the session's owner and for anyone who joined it (and so passed its password). */
function isMember(sessionId, userId) {
  const session = db.prepare('SELECT owner_id FROM game_sessions WHERE id = ?').get(sessionId);
  if (!session) return false;
  if (session.owner_id === userId) return true;
  return !!db
    .prepare('SELECT id FROM session_players WHERE session_id = ? AND user_id = ?')
    .get(sessionId, userId);
}

function deleteSession(sessionId, requestingUserId, isAdmin) {
  const session = db.prepare('SELECT * FROM game_sessions WHERE id = ?').get(sessionId);
  if (!session) return { error: 'Session not found', status: 404 };
  if (!isAdmin && session.owner_id !== requestingUserId) {
    return { error: "Only the game's owner or an administrator can change or delete this game.", status: 403 };
  }
  db.prepare('DELETE FROM game_sessions WHERE id = ?').run(sessionId);
  return { ok: true };
}

// The listed details of a session, sent again by the GM backend when it starts the
// session so the list stays current; a value left out is cleared. The password is the
// exception: given, it replaces the stored one (and makes the game password-protected);
// left out — an older backend never sends it — the stored one is kept. So is the image
// with `keepImage`.
async function updateSession(sessionId, requestingUserId, isAdmin, { name, summary, description, imageData, keepImage = false, isPublic, password }) {
  const session = db.prepare('SELECT * FROM game_sessions WHERE id = ?').get(sessionId);
  if (!session) return { error: 'Session not found', status: 404 };
  if (!isAdmin && session.owner_id !== requestingUserId) {
    return { error: "Only the game's owner or an administrator can change or delete this game.", status: 403 };
  }
  // Hashed before the transaction: better-sqlite3 transactions can't wait for anything.
  const passwordHash = password ? await passwords.hash(password, GAME_PASSWORD_ROUNDS) : null;
  db.transaction(() => {
    db.prepare(
      `UPDATE game_sessions SET name = ?, summary = ?, description = ?, image_data = ?, is_public = ?
       WHERE id = ?`
    ).run(name, summary || null, description || null, keepImage ? session.image_data : imageData || null, isPublic ? 1 : 0, sessionId);
    if (passwordHash) {
      db.prepare('UPDATE game_sessions SET password_hash = ?, password_required = 1 WHERE id = ?')
        .run(passwordHash, sessionId);
    }
  })();
  return { ok: true, session: getSessionById(sessionId) };
}

function getPlayersInSession(sessionId) {
  return db
    .prepare(
      `SELECT u.id, u.username, u.nickname, u.avatar_url, sp.joined_at
       FROM session_players sp
       JOIN users u ON u.id = sp.user_id
       WHERE sp.session_id = ?`
    )
    .all(sessionId);
}

function getPublicSessions() {
  return db.prepare('SELECT * FROM game_sessions WHERE is_public = 1 ORDER BY created_at DESC').all();
}

module.exports = {
  createSession,
  touchSession,
  getSessionById,
  getSessionsForUser,
  getRegisteredSessions,
  getPublicSessions,
  joinSession,
  isMember,
  deleteSession,
  updateSession,
  getPlayersInSession,
};
