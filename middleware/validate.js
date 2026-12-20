'use strict';

const { body, query, validationResult } = require('express-validator');

// Input checks for the API routes, each with a message a person can act on, and the 400
// that reports them. Every field is checked for its type first: a JSON body can carry a
// number, array or object where text belongs, and a repeated query parameter (?id=a&id=b)
// arrives as an array. Without that, such a value would reach the database and fail there
// (a 500) instead of being refused here.

/**
 * Answers 400 if the checks before it found anything:
 *   { error: "<every problem, in one sentence each>", errors: [{ path, msg, ... }] }
 * `error` is what clients show; `errors` (express-validator's list, one entry per problem)
 * is kept for the clients that list the messages themselves (the player register form).
 */
function validate(req, res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();
  // One problem per field: the first check a field fails says the most.
  // The submitted value is left out: it may be a password, and the client has it anyway.
  const errors = result.array({ onlyFirstError: true }).map(({ value: _value, ...e }) => ({ ...e, msg: readable(e) }));
  const error = [...new Set(errors.map((e) => e.msg))].join(' ');
  return res.status(400).json({ error, errors });
}

// A check written without its own message still names the field.
function readable(e) {
  if (e.msg && e.msg !== 'Invalid value') return e.msg;
  if (!e.path) return 'The request body is missing or not valid.';
  const where = e.location === 'query' ? 'query parameter' : 'field';
  return `The ${where} "${e.path}" is missing or not valid.`;
}

/** The `page` query parameter as a whole number ≥ 1; anything else is page 1. */
function parsePage(req) {
  const page = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : NaN;
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 128;
const NICKNAME_MAX = 50;
const USERNAME_MAX = 100;

/**
 * A text field in the body (`from` = body) or the query string (`from` = query).
 *   label     how the message names it ("Username")
 *   optional  may be left out, null or empty
 *   trim      trims it first (default true; never for passwords)
 *   min, max  length limits
 *   pattern   a RegExp it must match, with `patternMessage`
 */
function textField(from, name, { label = name, optional = false, trim = true, min, max, pattern, patternMessage } = {}) {
  let chain = from(name);
  if (optional) chain = chain.optional({ values: 'falsy' });
  // In a query string the only way not to be text is to be repeated (?id=a&id=b).
  const typeMessage = from === query ? `${label} must be given once.` : `${label} must be text.`;
  chain = chain.isString().withMessage(typeMessage).bail();
  if (trim) chain = chain.trim();
  if (!optional) chain = chain.notEmpty().withMessage(`${label} is required.`).bail();
  if (min !== undefined || max !== undefined) {
    const range =
      min !== undefined && max !== undefined ? `between ${min} and ${max} characters`
        : min !== undefined ? `at least ${min} characters` : `at most ${max} characters`;
    chain = chain.isLength({ min: min ?? 0, max }).withMessage(`${label} must be ${range}.`).bail();
  }
  if (pattern) chain = chain.matches(pattern).withMessage(patternMessage ?? `${label} is not valid.`);
  return chain;
}

const bodyText = (name, options) => textField(body, name, options);
const queryText = (name, options) => textField(query, name, options);

/** An id (user, game, invite key…) in the body or query: required text, at most 100. */
const bodyId = (name, label = name) => bodyText(name, { label, max: 100 });
const queryId = (name, label = name) => queryText(name, { label, max: 100 });

/** true/false (also "true"/"false"), converted to a boolean. */
function boolField(name, { label = name, optional = false } = {}) {
  let chain = body(name);
  if (optional) chain = chain.optional({ values: 'null' });
  return chain.isBoolean().withMessage(`${label} must be true or false.`).bail().toBoolean();
}

/** A whole number in the query string, within [min, max], converted to a number. */
function queryInt(name, { label = name, min, max } = {}) {
  return query(name)
    .optional()
    .isString().withMessage(`${label} must be given once.`).bail()
    .isInt({ min, max }).withMessage(`${label} must be a whole number from ${min} to ${max}.`).bail()
    .toInt();
}

/**
 * How an email is normalized, when stored and when looked up. Gmail's dots and the +tags of
 * the providers that have them reach the same inbox, so they count as one address (one
 * inbox can't make many accounts), and mail to the normalized address still arrives. Not so
 * for Yahoo: in name-tag@yahoo.com (a disposable address) "name" is no mailbox of its
 * owner's, and may be someone else's, who would get the password reset mail.
 */
const EMAIL_NORMALIZATION = { yahoo_remove_subaddress: false };

/** An optional email field: empty means none. Normalized (EMAIL_NORMALIZATION). */
function emailField(name = 'email') {
  return body(name)
    .optional({ values: 'falsy' })
    .isString().withMessage('Email must be text.').bail()
    .trim()
    .isLength({ max: 254 }).withMessage('Email must be at most 254 characters.').bail()
    .isEmail().withMessage('Email is not a valid email address.').bail()
    .normalizeEmail(EMAIL_NORMALIZATION);
}

/** A username: letters, digits and underscores, at most 100. */
function usernameField(name, { optional = false } = {}) {
  return bodyText(name, {
    label: 'Username',
    optional,
    max: USERNAME_MAX,
    pattern: /^[a-zA-Z0-9_]+$/,
    patternMessage: 'Username may contain only letters, digits and underscores.',
  });
}

/** A new password (6 to 128 characters, kept exactly as typed). */
function newPasswordField(name, label = 'The new password') {
  return bodyText(name, { label, trim: false, min: PASSWORD_MIN, max: PASSWORD_MAX });
}

/** A password being checked (login, current password): any text up to 128. */
function passwordField(name, label = 'Password') {
  return bodyText(name, { label, trim: false, max: PASSWORD_MAX });
}

module.exports = {
  validate,
  parsePage,
  bodyText,
  queryText,
  bodyId,
  queryId,
  boolField,
  queryInt,
  EMAIL_NORMALIZATION,
  emailField,
  usernameField,
  newPasswordField,
  passwordField,
  NICKNAME_MAX,
  PASSWORD_MIN,
  PASSWORD_MAX,
};
