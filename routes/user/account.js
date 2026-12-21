'use strict';

const express = require('express');
const { body } = require('express-validator');
const { rateLimit } = require('express-rate-limit');

const config = require('../../config/config');
const authService = require('../../services/authService');
const emailConfirmation = require('../../services/emailConfirmation');
const userService = require('../../services/userService');
const mailer = require('../../services/mailer');
const logger = require('../../logger');
const auth = require('../../middleware/auth');
const {
  validate,
  EMAIL_NORMALIZATION,
  emailField,
  newPasswordField,
  passwordField,
  bodyText,
  queryId,
  queryText,
  NICKNAME_MAX,
} = require('../../middleware/validate');
const { forgetFailedLogins } = require('./limits');
const { clearAuthCookies, signIn } = require('./tokens');

// The signed-in user's own account (the profile page, static/profile/), public profiles,
// password recovery by email, and per-user settings (keyboard bindings).

const router = express.Router();

// Answers 401 unless `currentPassword` is the user's password. Used by every change that
// could lock the owner out (email, password, deleting the account), so a session left
// open somewhere isn't enough for them.
async function checkCurrentPassword(req, res) {
  const user = userService.findById(req.user.id);
  if (!user) {
    res.status(401).json({ error: 'You need to sign in to do this.' });
    return null;
  }
  if (!(await authService.comparePassword(req.body.currentPassword, user.password_hash))) {
    res.status(401).json({ error: 'Your current password is incorrect.' });
    return null;
  }
  return user;
}

// For the routes that take a mailed link or send one, without a sign-in.
const recoveryLimiter = (limit) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts from your address. Please wait an hour and try again.' },
  });

const currentPasswordField = () => passwordField('currentPassword', 'Your current password');

// GET /api/user/userinfo
// `admin`, `userName` and `email` are what the clients read; `id` and `nickname` came later.
router.get('/userinfo', auth, (req, res) => {
  const user = userService.findById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({
    id: user.id,
    admin: user.is_admin === 1,
    userName: user.username,
    email: user.email,
    emailConfirmed: !!user.email_confirmed_at,
    pendingEmail: user.pending_email ?? null,
    emailConfirmation: emailConfirmation.enabled(),
    nickname: user.nickname ?? null,
    createdAt: user.created_at,
  });
});

// GET /api/user/profile?userId=
// Public: what anyone may see of an account (name, nickname, since when). The GM's player
// list shows it, and the profile page's public view (/profile?userId=).
router.get(
  '/profile',
  [queryId('userId', 'The user id (userId)')],
  validate,
  (req, res) => {
    const user = userService.findById(req.query.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(userService.toPublicProfile(user));
  }
);

// GET /api/user/profiles?ids=a,b,c
// Public, as /profile: several accounts at once (at most MAX_PROFILES_PER_REQUEST), for the GM's
// player list, which a GM backend asks on the GM app's behalf (the GM app's page is not one of
// CORS_ORIGIN). Ids that aren't accounts are left out.
router.get(
  '/profiles',
  [queryText('ids', { label: 'The user ids (ids)', max: userService.MAX_PROFILES_PER_REQUEST * 101 })],
  validate,
  (req, res) => {
    const ids = req.query.ids.split(',').map((id) => id.trim()).filter(Boolean);
    if (ids.length > userService.MAX_PROFILES_PER_REQUEST)
      return res.status(400).json({ error: `At most ${userService.MAX_PROFILES_PER_REQUEST} ids at once.` });
    if (ids.some((id) => id.length > 100)) return res.status(400).json({ error: 'An id is at most 100 characters.' });
    res.json({ profiles: userService.findPublicProfiles(ids) });
  }
);

// GET /api/user/GetUserNameById
router.get(
  '/GetUserNameById',
  auth,
  [queryId('id', 'The user id (id)')],
  validate,
  (req, res) => {
    const user = userService.findById(req.query.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ userName: user.username });
  }
);

// POST /api/user/account/nickname { nickname }  (empty clears it)
router.post(
  '/account/nickname',
  auth,
  [bodyText('nickname', { label: 'Nickname', optional: true, max: NICKNAME_MAX })],
  validate,
  (req, res) => {
    const user = userService.update(req.user.id, { nickname: req.body.nickname || null });
    res.json({ nickname: user.nickname ?? null });
  }
);

// POST /api/user/account/email { email, currentPassword }  (empty email removes it)
// Where emails are confirmed, the new one waits for that, and the old one stays in use and is
// told; the answer's `mailSent` says whether a mail could go out.
router.post(
  '/account/email',
  auth,
  [emailField('email'), currentPasswordField()],
  validate,
  async (req, res) => {
    const email = req.body.email || null;
    const confirming = emailConfirmation.enabled();
    if (email && userService.emailTaken(email, req.user.id, { confirmedOnly: confirming })) {
      return res.status(409).json({ error: "This email address is already used by another account." });
    }
    const before = await checkCurrentPassword(req, res);
    if (!before) return;
    if (!email || !confirming) {
      return res.json(emailState(userService.update(before.id, { email })));
    }
    if (email === before.email && before.email_confirmed_at) {
      userService.setPendingEmail(before.id, null); // back to the one in use
      return res.json(emailState(userService.findById(before.id)));
    }
    const mailSent = emailConfirmation.request(before.id, email);
    if (before.email && before.email !== email) emailConfirmation.notifyOldAddress(before);
    res.json({ ...emailState(userService.findById(before.id)), mailSent });
  }
);

const emailState = (user) => ({
  email: user.email ?? null,
  emailConfirmed: !!user.email_confirmed_at,
  pendingEmail: user.pending_email ?? null,
});

// POST /api/user/account/email/resend
// Mails the link again: for the address waiting, or the one in use if it was never confirmed.
router.post('/account/email/resend', auth, (req, res) => {
  const user = userService.findById(req.user.id);
  const email = user.pending_email ?? (user.email_confirmed_at ? null : user.email);
  if (!email) return res.status(409).json({ error: 'There is no email address to confirm.' });
  if (!emailConfirmation.enabled()) return res.status(404).json({ error: 'This server does not send mail, so addresses need no confirming.' });
  if (!emailConfirmation.request(user.id, email)) {
    return res.status(429).json({ error: 'No more confirmation mails can be sent today. Look in your spam folder, or try again tomorrow.' });
  }
  res.json(emailState(userService.findById(user.id)));
});

// POST /api/user/confirmemail { token }
// The mailed link's page posts it when the person presses Confirm (mail scanners open links
// by themselves, so opening the page alone must not use it up). Needs no sign-in.
router.post(
  '/confirmemail',
  recoveryLimiter(20),
  [bodyText('token', { label: 'The confirmation token', max: 200 })],
  validate,
  (req, res) => {
    const user = emailConfirmation.confirm(req.body.token);
    if (!user) return res.status(400).json({ error: 'This link is invalid, already used or expired. Links last 48 hours, and only the newest one works. You can ask for a new one on your account page.' });
    res.json({ userName: user.username, email: user.email });
  }
);

// POST /api/user/account/password { currentPassword, newPassword, refreshMode? }
// Every other session ends (refresh tokens, GM tickets, access tokens); this client is
// signed in again with new tokens, the way login hands them out.
router.post(
  '/account/password',
  auth,
  [currentPasswordField(), newPasswordField('newPassword')],
  validate,
  async (req, res) => {
    const user = await checkCurrentPassword(req, res);
    if (!user) return;
    const hash = await authService.hashPassword(req.body.newPassword);
    if (!userService.setPassword(user.id, hash)) return res.status(404).json({ error: 'User not found' });
    authService.revokeRefreshTokensForUser(user.id);
    signIn(req, res, 200, userService.findById(user.id));
  }
);

// POST /api/user/account/delete { currentPassword }
// Deletes the signed-in account, as an admin deleting it would (services/userService.js):
// its games go with it, the last admin can't leave.
router.post(
  '/account/delete',
  auth,
  [currentPasswordField()],
  validate,
  async (req, res) => {
    const user = await checkCurrentPassword(req, res);
    if (!user) return;
    userService.deleteUser(user.id);
    clearAuthCookies(res);
    res.sendStatus(200);
  }
);

// ── Password recovery ────────────────────────────────────────────────────────

const FORGOT_ANSWER = {
  message: 'If that account exists and has an email address, a link to reset its password is on its way.',
};

// POST /api/user/forgotpassword { login }  (a username or an email)
// The same answer whether or not the account exists or has an email, and the mail goes out
// after it, so neither the answer nor its timing tells which.
router.post(
  '/forgotpassword',
  recoveryLimiter(5),
  [
    bodyText('login', { label: 'Username or email', max: 254 }),
    // An email is normalized the way it was when stored (middleware/validate.js), but also
    // looked up as typed: the first admin's (ADMIN_EMAIL, db/seed.js) was stored as it is.
    (req, _res, next) => { req.loginAsTyped = req.body?.login; next(); },
    body('login').if(body('login').contains('@')).normalizeEmail(EMAIL_NORMALIZATION),
  ],
  validate,
  (req, res) => {
    if (!config.passwordRecoveryEnabled()) {
      return res.status(404).json({ error: 'Password recovery by email is not set up on this server. Ask an administrator to reset your password.' });
    }
    res.json(FORGOT_ANSWER);

    const user = userService.findByLogin(req.loginAsTyped) ?? userService.findByLogin(req.body.login);
    if (!user?.email) {
      // A waiting (unconfirmed) address gets no reset link: services/emailConfirmation.js.
      logger.info(user
        ? `[recovery] no mail sent: userId=${user.id} has no confirmed email${user.pending_email ? ' (one waits for confirmation)' : ''}`
        : '[recovery] no mail sent: no account has that username or email');
      return;
    }
    const token = authService.createPasswordResetToken(user.id);
    const link = `${config.publicUrl}/profile/reset#token=${encodeURIComponent(token)}`;
    logger.info(`[recovery] reset link created for userId=${user.id}`);
    mailer.sendPasswordReset({
      to: user.email,
      username: user.username,
      link,
      validMinutes: Math.round(authService.RESET_TOKEN_TTL_MS / 60000),
    });
  }
);

// POST /api/user/resetpasswordtoken { token, newPassword }
// Sets the password the mailed link allows; the link is used up and every session of the
// account ends. The client signs in afterwards with the new password.
router.post(
  '/resetpasswordtoken',
  recoveryLimiter(20),
  [bodyText('token', { label: 'The reset token', max: 200 }), newPasswordField('newPassword')],
  validate,
  async (req, res) => {
    const invalid = () => res.status(400).json({ error: 'This reset link is invalid, already used or expired. Links last one hour, and only the newest one works. Ask for a new one.' });
    // Checked before the hash, used up after it: a wrong link costs no hash, and a hash the
    // server is too busy for (503) leaves the link usable.
    if (!authService.peekPasswordResetToken(req.body.token)) return invalid();
    const hash = await authService.hashPassword(req.body.newPassword);
    const userId = authService.consumePasswordResetToken(req.body.token);
    if (!userId || !userService.setPassword(userId, hash)) return invalid();
    userService.markEmailConfirmed(userId); // only its owner could open the link
    authService.revokeRefreshTokensForUser(userId);
    // Whoever forgot the password has likely just failed to sign in too often.
    forgetFailedLogins(req);
    res.sendStatus(200);
  }
);

// ── Keyboard bindings ────────────────────────────────────────────────────────

// Key-combo format, e.g. "Ctrl+Shift+G" or "DELETE". Order must match the
// frontend's CreateActionName emission order (Ctrl, Shift, Alt).
const KEYBOARD_BINDING_KEY_REGEX = /^(Ctrl\+)?(Shift\+)?(Alt\+)?(.|HOME|DELETE|INSERT|PAGEUP|END|PAGEDOWN|BACKSPACE)$/;

// "panel.command" optionally followed by whitespace and an argument tail
// (e.g. "Playlist.PlaySound --resourceId=abc-123") — a ClientMediator command
// reference the frontend parses and dispatches. An empty string is a valid
// tombstone value (unbinds a built-in default's key client-side). Must stay in
// sync with COMMAND_REGEX (frontend KeyBoardEventsManager.js) and
// KeyboardBindingCommandRegex (Backend UserController.cs).
const KEYBOARD_BINDING_COMMAND_REGEX = /^[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*(\s+\S.*)?$/;
const MAX_KEYBOARD_BINDINGS = 200;

// Room for a command plus a GUID-valued argument or two.
const MAX_KEYBOARD_BINDING_STRING_LENGTH = 256;

// GET /api/user/KeyboardBindings
router.get('/KeyboardBindings', auth, (req, res) => {
  const user = userService.findById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  try {
    res.json(JSON.parse(user.key_bindings || '{}'));
  } catch {
    res.json({});
  }
});

// POST /api/user/KeyboardBindings
router.post(
  '/KeyboardBindings',
  auth,
  [
    body().isObject().withMessage('The body must be a JSON object mapping key combinations to commands.'),
    body().custom((bindings) => {
      if (Array.isArray(bindings)) {
        throw new Error('The body must be a JSON object mapping key combinations to commands, not an array.');
      }

      const entries = Object.entries(bindings);
      if (entries.length > MAX_KEYBOARD_BINDINGS) {
        throw new Error(`Too many key bindings: at most ${MAX_KEYBOARD_BINDINGS}.`);
      }

      for (const [key, value] of entries) {
        if (
          typeof key !== 'string' ||
          key.length > MAX_KEYBOARD_BINDING_STRING_LENGTH ||
          !KEYBOARD_BINDING_KEY_REGEX.test(key)
        ) {
          throw new Error(`Invalid key combination: ${key}`);
        }
        if (typeof value !== 'string' || value.length > MAX_KEYBOARD_BINDING_STRING_LENGTH) {
          throw new Error(`Invalid binding value for ${key}`);
        }
        if (value !== '' && !KEYBOARD_BINDING_COMMAND_REGEX.test(value)) {
          throw new Error(`Invalid command format for ${key}: ${value}`);
        }
      }

      return true;
    }),
  ],
  validate,
  (req, res) => {
    userService.setKeyBindings(req.user.id, req.body);
    res.sendStatus(200);
  }
);

module.exports = router;
