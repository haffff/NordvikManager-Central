'use strict';

const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// The per-address limits of the sign-in and register routes. People behind one router (a
// group at one table) share an address, so a limit must leave room for several of them.

const HOUR_MS = 60 * 60 * 1000;

// Only failed logins count: someone who logs in and out a lot isn't guessing.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many failed sign-in attempts from your address. Please wait 15 minutes and try again.' },
});

/** Forgets the failed logins from this request's address (after a password reset). */
function forgetFailedLogins(req) {
  if (req.ip) loginLimiter.resetKey(ipKeyGenerator(req.ip));
}

/**
 * Registering: the accounts an address makes in an hour are capped, and, much higher, its
 * tries. A try that fails (a taken name, a short password, a typo) makes no account, so it
 * doesn't use up a place.
 */
function createRegisterLimiters({ accounts = 10, tries = 60 } = {}) {
  const error = 'Too many registrations from your address. Please wait an hour and try again.';
  const options = { windowMs: HOUR_MS, legacyHeaders: false, message: { error } };
  return [
    rateLimit({ ...options, limit: tries, standardHeaders: false }),
    rateLimit({ ...options, limit: accounts, standardHeaders: true, skipFailedRequests: true }),
  ];
}

module.exports = { loginLimiter, forgetFailedLogins, createRegisterLimiters };
