'use strict';

const jwt = require('jsonwebtoken');
const { randomUUID, randomBytes, createHash, createHmac } = require('crypto');
const config = require('../config/config');
const db = require('../db/database');
const passwords = require('./passwords');

const SALT_ROUNDS = 12;

/** Resolves to the hash; rejects with passwords.PasswordBusyError while too many run. */
function hashPassword(plaintext) {
  return passwords.hash(plaintext, SALT_ROUNDS);
}

/** Resolves to true or false; rejects with passwords.PasswordBusyError while too many run. */
function comparePassword(plaintext, hash) {
  return passwords.compare(plaintext, hash);
}

// The user's ticket_generation goes into every access token as `gen`: logging out, changing
// the password or having it reset moves the user on, and older access tokens stop working
// along with the refresh tokens and GM tickets (authenticateAccessToken).
function generateAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      email: user.email,
      isAdmin: user.is_admin === 1,
      gen: user.ticket_generation ?? 0,
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

/** The token's claims as they were signed, or null. Says nothing about the user today. */
function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, config.jwt.secret);
    return {
      id: payload.sub,
      username: payload.username,
      email: payload.email,
      isAdmin: payload.isAdmin,
      gen: payload.gen ?? 0,
    };
  } catch {
    return null;
  }
}

/**
 * The user an access token belongs to, as the database has them now, or null: the token
 * must verify, its user still exist, and its generation be the user's current one. The
 * admin flag comes from the database, so taking it away (or deleting the account) counts
 * at once, not when the token runs out.
 */
function authenticateAccessToken(token) {
  const claims = verifyAccessToken(token);
  if (!claims) return null;
  const user = db
    .prepare('SELECT id, username, email, is_admin, ticket_generation FROM users WHERE id = ?')
    .get(claims.id);
  if (!user) return null;
  if (claims.gen !== (user.ticket_generation ?? 0)) return null;
  return { id: user.id, username: user.username, email: user.email, isAdmin: user.is_admin === 1 };
}

// GM signaling ticket: lets a GM backend (re)connect to signaling as GM of one session
// long after its 15-minute access token expired (its socket drops and comes back on its
// own, with no browser around to refresh). Signed with a key derived from JWT_SECRET, so
// it never passes as an access token, and it names the one session it is good for.
const TICKET_TYPE = 'gm-signaling';
const ticketSecret = () => createHmac('sha256', config.jwt.secret).update(TICKET_TYPE).digest();

function generateSignalingTicket(userId, sessionId) {
  const user = db.prepare('SELECT ticket_generation FROM users WHERE id = ?').get(userId);
  return jwt.sign(
    { sub: userId, sid: sessionId, typ: TICKET_TYPE, gen: user?.ticket_generation ?? 0 },
    ticketSecret(),
    { expiresIn: config.refreshToken.expiresIn }
  );
}

/** The ticket's user, read from the database (it may be gone), or null. */
function verifySignalingTicket(token, sessionId) {
  let payload;
  try {
    payload = jwt.verify(token, ticketSecret());
  } catch {
    return null;
  }
  if (payload.typ !== TICKET_TYPE || payload.sid !== sessionId) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!user) return null;
  // Logging out (or an admin resetting the password) ends the user's tickets along with
  // their refresh tokens: it moves the user on to a new ticket generation.
  if ((payload.gen ?? 0) !== (user.ticket_generation ?? 0)) return null;
  return { id: user.id, username: user.username, email: user.email, isAdmin: user.is_admin === 1 };
}

/** The user a refresh token was issued to, if it is still usable, or null (logout uses it). */
function refreshTokenOwner(token) {
  if (typeof token !== 'string' || !token) return null;
  const record = db
    .prepare('SELECT user_id, expires_at FROM refresh_tokens WHERE token = ? AND revoked = 0')
    .get(token);
  if (!record || new Date(record.expires_at) < new Date()) return null;
  return record.user_id;
}

function generateRefreshToken(userId) {
  const token = randomUUID();
  const now = new Date();
  const expiresMs = parseExpiry(config.refreshToken.expiresIn);
  const expiresAt = new Date(now.getTime() + expiresMs).toISOString();

  db.prepare(
    'INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES (?, ?, ?)'
  ).run(token, userId, expiresAt);

  return token;
}

function rotateRefreshToken(oldToken) {
  const record = db
    .prepare(
      'SELECT * FROM refresh_tokens WHERE token = ? AND revoked = 0'
    )
    .get(oldToken);

  if (!record) return null;
  if (new Date(record.expires_at) < new Date()) return null;

  // Revoke old token
  db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE token = ?').run(oldToken);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(record.user_id);
  if (!user) return null;

  const newRefreshToken = generateRefreshToken(user.id);
  const accessToken = generateAccessToken(user);
  return { accessToken, refreshToken: newRefreshToken, user };
}

// Logout and admin password reset: every refresh token and GM signaling ticket the user
// holds stops working (tickets issued up to now, see verifySignalingTicket).
function revokeRefreshTokensForUser(userId) {
  db.transaction(() => {
    db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?').run(userId);
    db.prepare('UPDATE users SET ticket_generation = ticket_generation + 1 WHERE id = ?').run(userId);
  })();
}

function parseExpiry(expiry) {
  const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  const match = String(expiry).match(/^(\d+)([smhd])$/);
  if (!match) return 7 * 86400000; // default 7d
  return parseInt(match[1], 10) * units[match[2]];
}

/** How long a refresh token lives, in ms (REFRESH_TOKEN_EXPIRES_IN). */
function refreshTokenMaxAgeMs() {
  return parseExpiry(config.refreshToken.expiresIn);
}

/** How long an access token lives, in ms (JWT_EXPIRES_IN); its cookie lasts as long. */
function accessTokenMaxAgeMs() {
  return parseExpiry(config.jwt.expiresIn);
}

// ── Password recovery tokens ─────────────────────────────────────────────────
// The mailed token is random; only its sha256 is stored, so the table alone can't be used
// to reset anyone's password. One hour, one use, and only the newest one per user works.

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const hashResetToken = (token) => createHash('sha256').update(String(token)).digest('hex');

function createPasswordResetToken(userId, now = new Date()) {
  const token = randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
    db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashResetToken(token), userId, new Date(now.getTime() + RESET_TOKEN_TTL_MS).toISOString());
  })();
  return token;
}

/** The token's user if it is unused and unexpired, or null. Doesn't use it up. */
function peekPasswordResetToken(token, now = new Date()) {
  if (typeof token !== 'string' || !token) return null;
  const row = db
    .prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND used = 0 AND expires_at > ?')
    .get(hashResetToken(token), now.toISOString());
  return row?.user_id ?? null;
}

/** Uses the token up if it is still good: its user's id, or null. Only one caller wins. */
function consumePasswordResetToken(token, now = new Date()) {
  const userId = peekPasswordResetToken(token, now);
  if (!userId) return null;
  const result = db
    .prepare('UPDATE password_resets SET used = 1 WHERE token_hash = ? AND used = 0')
    .run(hashResetToken(token));
  return result.changes === 1 ? userId : null;
}

module.exports = {
  hashPassword,
  refreshTokenMaxAgeMs,
  accessTokenMaxAgeMs,
  authenticateAccessToken,
  refreshTokenOwner,
  createPasswordResetToken,
  peekPasswordResetToken,
  consumePasswordResetToken,
  RESET_TOKEN_TTL_MS,
  comparePassword,
  generateAccessToken,
  verifyAccessToken,
  generateSignalingTicket,
  verifySignalingTicket,
  generateRefreshToken,
  rotateRefreshToken,
  revokeRefreshTokensForUser,
};
