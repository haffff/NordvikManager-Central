'use strict';

const { createHash, randomBytes } = require('crypto');
const config = require('../config/config');
const db = require('../db/database');
const logger = require('../logger');
const mailer = require('./mailer');
const userService = require('./userService');

// An address someone types is only waiting (users.pending_email) until they open the link
// mailed to it: no password reset goes there before, and it isn't taken for others. Without
// a mail server (config.passwordRecoveryEnabled) there's nothing to confirm with, and
// addresses are saved straight away.

const TOKEN_TTL_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Mails a day to one address, so nobody can fill a stranger's inbox through this server.
const MAILS_PER_ADDRESS = 3;

const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');

const enabled = () => config.passwordRecoveryEnabled();

/**
 * Takes a place for one mail to `address` in the last 24 hours' count (mails_sent, which
 * holds only a hash of the address and outlives the account): its row id, or null when the
 * address has had its share or the server's whole share (CONFIRM_MAILS_DAILY_LIMIT) is used up.
 */
function takeMailPlace(address, now) {
  return db.transaction(() => {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const hash = sha256(address.toLowerCase());
    const toAddress = db.prepare('SELECT COUNT(*) AS n FROM mails_sent WHERE address_hash = ? AND sent_at > ?').get(hash, since).n;
    if (toAddress >= MAILS_PER_ADDRESS) {
      logger.info(`[mail] not sent: that address had its ${MAILS_PER_ADDRESS} mails in the last 24 hours`);
      return null;
    }
    const limit = config.confirmMailsDailyLimit;
    if (limit && db.prepare('SELECT COUNT(*) AS n FROM mails_sent WHERE sent_at > ?').get(since).n >= limit) {
      logger.warn(`[mail] the daily cap of ${limit} confirmation mails is reached (CONFIRM_MAILS_DAILY_LIMIT)`);
      return null;
    }
    return db.prepare('INSERT INTO mails_sent (address_hash, sent_at) VALUES (?, ?)').run(hash, now.toISOString()).lastInsertRowid;
  })();
}

/** Sends in the background; a mail the server didn't take gives its place back. */
function sendCounted(place, sending) {
  sending.then((sent) => {
    if (!sent) db.prepare('DELETE FROM mails_sent WHERE id = ?').run(place);
  });
}

/**
 * Makes `email` the user's waiting address and mails it a link; earlier links stop working.
 * The address in use until now keeps working. False when no mail may go out today (the
 * address still waits: it can be sent again later).
 */
function request(userId, email, now = new Date()) {
  const user = userService.findById(userId);
  userService.setPendingEmail(userId, email);
  const place = takeMailPlace(email, now);
  if (place === null) return false;

  const token = randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('DELETE FROM email_confirmations WHERE user_id = ?').run(userId);
    db.prepare('INSERT INTO email_confirmations (token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), userId, email, new Date(now.getTime() + TOKEN_TTL_MS).toISOString());
  })();
  sendCounted(place, mailer.sendEmailConfirmation({
    to: email,
    username: user.username,
    link: `${config.publicUrl}/profile/confirm#token=${encodeURIComponent(token)}`,
    validHours: TOKEN_TTL_MS / 3600000,
  }));
  return true;
}

/** Tells the address in use that a change to another was asked for. */
function notifyOldAddress(user, now = new Date()) {
  const place = takeMailPlace(user.email, now);
  if (place !== null) sendCounted(place, mailer.sendEmailChangeNotice({ to: user.email, username: user.username }));
}

/**
 * Uses a mailed link up: its address becomes the account's. Null if the link is unknown,
 * expired, or for an address the account no longer waits for. 409 (UserError) if another
 * account has confirmed the address meanwhile.
 */
function confirm(token, now = new Date()) {
  if (typeof token !== 'string' || !token) return null;
  return db.transaction(() => {
    const row = db
      .prepare('SELECT user_id, email FROM email_confirmations WHERE token_hash = ? AND expires_at > ?')
      .get(sha256(token), now.toISOString());
    if (!row) return null;
    if (userService.findById(row.user_id)?.pending_email !== row.email) return null;
    const user = userService.confirmEmail(row.user_id, row.email);
    db.prepare('DELETE FROM email_confirmations WHERE user_id = ?').run(row.user_id);
    return user;
  })();
}

/** Links and mail counts of no more use (services/cleanupService.js). */
function prune(now = new Date()) {
  const links = db.prepare('DELETE FROM email_confirmations WHERE expires_at < ?').run(now.toISOString()).changes;
  db.prepare('DELETE FROM mails_sent WHERE sent_at < ?').run(new Date(now.getTime() - DAY_MS).toISOString());
  return links;
}

module.exports = { enabled, request, notifyOldAddress, confirm, prune, MAILS_PER_ADDRESS, TOKEN_TTL_MS };
