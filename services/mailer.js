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
    });
  }
  return transport;
}

/** For tests: anything with sendMail(message) → Promise. null goes back to SMTP. */
function setTransport(t) {
  transport = t;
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
      'If you did not ask for this, ignore this mail: your password stays as it is.\n',
  });
}

module.exports = { send, sendPasswordReset, setTransport };
