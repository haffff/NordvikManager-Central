'use strict';

const { body, validationResult } = require('express-validator');

/** Answers 400 with express-validator's errors, if the checks before it found any. */
function validate(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
}

/** The `page` query parameter as a whole number ≥ 1; anything else is page 1. */
function parsePage(req) {
  const page = parseInt(req.query.page, 10);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * An optional email field: empty means none. Normalized the validator's default way on
 * purpose: Gmail's dots and any provider's +tags reach the same inbox, so they count as
 * one address (one inbox can't make many accounts), and mail to the normalized address
 * still arrives.
 */
function emailField(name = 'email') {
  return body(name).optional({ checkFalsy: true }).trim().isEmail().isLength({ max: 254 }).normalizeEmail();
}

const USERNAME_PATTERN = /^[a-zA-Z0-9_]+$/;
const PASSWORD_MIN = 6;
const PASSWORD_MAX = 128;
const NICKNAME_MAX = 50;

/** A username field: letters, digits and underscores, at most 100. */
function usernameField(name) {
  return body(name).trim().notEmpty().isLength({ max: 100 }).matches(USERNAME_PATTERN);
}

/** A new password field (6 to 128 characters). */
function newPasswordField(name) {
  return body(name).isString().isLength({ min: PASSWORD_MIN, max: PASSWORD_MAX });
}

module.exports = {
  validate,
  parsePage,
  emailField,
  usernameField,
  newPasswordField,
  NICKNAME_MAX,
  PASSWORD_MIN,
  PASSWORD_MAX,
};
