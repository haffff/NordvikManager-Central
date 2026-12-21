'use strict';

const config = require('../config/config');
const logger = require('../logger');

// Outgoing mail (password recovery). The SMTP transport is made on first use, from the
// SMTP_* settings; tests swap in their own with setTransport.

let transport = null;

function getTransport() {
  if (!transport) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,
      auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass ?? '' } : undefined,
      // The defaults wait minutes for a server that never answers (a blocked port, say).
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }
  return transport;
}

/** For tests: anything with sendMail(message) → Promise. null goes back to SMTP. */
function setTransport(t) {
  transport = t;
}

/** The settings mail can't do without that aren't set. */
function missingSettings() {
  const needed = { SMTP_HOST: config.mail.host, MAIL_FROM: config.mail.from, PUBLIC_URL: config.publicUrl };
  return Object.keys(needed).filter((name) => !needed[name]);
}

/**
 * What's wrong with MAIL_FROM, or null. It is "address" or "Name <address>"; a name with
 * no <…> ("NordvikManager noreply@example.com") is taken whole as the address, which the
 * mail server may still accept, and the receiving one (Gmail: 553 5.1.7) then refuses.
 */
function fromAddressProblem(from) {
  const value = String(from ?? '').trim();
  const bracketed = /<([^<>]*)>\s*$/.exec(value);
  const address = bracketed ? bracketed[1].trim() : value;
  if (/^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/.test(address)) return null;
  return bracketed || !/\s/.test(value)
    ? `"${address}" is not an email address`
    : 'a name needs the address in <…>, as in: MAIL_FROM="NordvikManager <noreply@example.com>"';
}

/**
 * Connects and signs in to the mail server without sending anything, at startup: a wrong
 * setting shows in the log then, not when someone waits for a reset mail. With mail off, says which settings
 * it misses. Never throws.
 */
async function check() {
  const { host, port, user, from } = config.mail;
  const missing = missingSettings();
  if (missing.length) {
    // Some are set: mail is wanted, so it's a mistake rather than a choice.
    logger[host || user || from ? 'warn' : 'info'](`[mail] off: ${missing.join(', ')} not set, so no password reset or email confirmation`);
    return false;
  }
  const fromProblem = fromAddressProblem(from);
  if (fromProblem) {
    logger.error(`[mail] MAIL_FROM is wrong, so mail servers will refuse what Central sends: ${fromProblem}.`);
  }
  try {
    await getTransport().verify();
    logger.info(`[mail] password recovery is on: ${host}:${port} accepts mail`);
    return true;
  } catch (err) {
    logger.error(`[mail] password recovery is on, but ${host}:${port} can't be used, so no reset mail will arrive: ${err.message}. Check the SMTP_* settings.`);
    return false;
  }
}

/** "someone@example.com" → "…@example.com": enough to tell mail providers apart in the log. */
const domainOf = (address) => `…@${String(address).split('@').pop()}`;

/**
 * Sends a mail. Never throws: a failure is logged, since the caller (forgot password)
 * answers the same way whether or not a mail went out. A mail the server took is logged
 * too, with its answer: one that never arrives was then lost after it (spam, a refused
 * sender address), not here.
 */
async function send({ to, subject, text }) {
  try {
    const info = await getTransport().sendMail({ from: config.mail.from, to, subject, text });
    if (info?.rejected?.length) {
      logger.error(`[mail] ${config.mail.host} refused "${subject}" to ${domainOf(to)}: ${info.response ?? 'no answer'}`);
      return false;
    }
    logger.info(`[mail] "${subject}" to ${domainOf(to)} taken by ${config.mail.host}: ${info?.response ?? 'ok'}`);
    return true;
  } catch (err) {
    logger.error(`[mail] sending "${subject}" to ${domainOf(to)} failed: ${err.message}`);
    return false;
  }
}

function sendPasswordReset({ to, username, link, validMinutes }) {
  return send({
    to,
    subject: 'Reset your NordvikManager password',
    text:
      `Hello ${username},\n\n` +
      'Someone (hopefully you) asked to reset the password of your NordvikManager account.\n' +
      `To choose a new password, open this link within ${validMinutes} minutes:\n\n${link}\n\n` +
      'If you asked more than once, only the link in the newest mail works.\n' +
      'If you did not ask for this, ignore this mail: your password stays as it is.\n',
  });
}

function sendEmailConfirmation({ to, username, link, validHours }) {
  return send({
    to,
    subject: 'Confirm your email for NordvikManager',
    text:
      `Hello ${username},\n\n` +
      'This address was entered for this NordvikManager account. If you did that, open\n' +
      `this link within ${validHours} hours and press Confirm:\n\n${link}\n\n` +
      'It is used only to reset a forgotten password and for messages about your account.\n\n' +
      'If it is not your account, ignore this mail and do not confirm: the address will not be used.\n',
  });
}

function sendEmailChangeNotice({ to, username }) {
  return send({
    to,
    subject: 'The email of your NordvikManager account is being changed',
    text:
      `Hello ${username},\n\n` +
      'Someone signed in to your account asked to use another email address for it. This one\n' +
      'stays in use until the new one is confirmed.\n\n' +
      `If that was not you, change your password now: ${config.publicUrl}/profile\n`,
  });
}

module.exports = { check, fromAddressProblem, send, sendPasswordReset, sendEmailConfirmation, sendEmailChangeNotice, setTransport };
