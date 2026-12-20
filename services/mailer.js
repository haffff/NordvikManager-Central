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

/**
 * Connects and signs in to the mail server without sending anything, at startup: a wrong
 * setting shows in the log then, not when someone waits for a reset mail. Never throws.
 */
async function check() {
  const { host, port } = config.mail;
  try {
    await getTransport().verify();
    logger.info(`[mail] password recovery is on: ${host}:${port} accepts mail`);
    return true;
  } catch (err) {
    logger.error(`[mail] password recovery is on, but ${host}:${port} can't be used, so no reset mail will arrive: ${err.message}. Check the SMTP_* settings.`);
    return false;
  }
}

/**
 * Sends a mail. Never throws: a failure is logged, since the caller (forgot password)
 * answers the same way whether or not a mail went out.
 */
async function send({ to, subject, text }) {
  try {
    await getTransport().sendMail({ from: config.mail.from, to, subject, text });
    return true;
  } catch (err) {
    logger.error(`[mail] sending "${subject}" failed: ${err.message}`);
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

module.exports = { check, send, sendPasswordReset, setTransport };
