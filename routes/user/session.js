'use strict';

const express = require('express');
const { body } = require('express-validator');

const config = require('../../config/config');
const authService = require('../../services/authService');
const emailConfirmation = require('../../services/emailConfirmation');
const inviteService = require('../../services/inviteService');
const signupGuard = require('../../services/signupGuard');
const userService = require('../../services/userService');
const {
  validate,
  emailField,
  usernameField,
  newPasswordField,
  passwordField,
  bodyText,
  queryText,
} = require('../../middleware/validate');
const { loginLimiter, createRegisterLimiters } = require('./limits');
const { REFRESH_COOKIE, clearAuthCookies, sendTokens, signIn } = require('./tokens');

// Signing in and out, refreshing, and registering.

const router = express.Router();

// POST /api/user/login
router.post(
  '/login',
  loginLimiter,
  [
    bodyText('UserName', { label: 'Username', max: 100 }),
    passwordField('password'),
  ],
  validate,
  async (req, res) => {
    const { UserName, password } = req.body;
    const user = userService.findByName(UserName);

    // An unknown name costs no hash (register already tells which names exist).
    if (!user || !(await authService.comparePassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    signIn(req, res, 200, user);
  }
);

// GET /api/user/checklogin
router.get('/checklogin', require('../../middleware/auth'), (_req, res) => {
  res.sendStatus(200);
});

// GET or POST /api/user/logout
// Works without a valid access token too: with only the refresh cookie left (the access
// token ran out), the cookie's owner is signed out, rather than the 401 leaving the cookie
// to sign them straight back in. Every session of the user ends (refresh tokens, GM
// tickets and access tokens alike), and both cookies are cleared. Always 200.
function logout(req, res) {
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : null;
  const userId =
    authService.authenticateAccessToken(bearer || req.cookies?.Authorization)?.id ??
    authService.refreshTokenOwner(req.cookies?.[REFRESH_COOKIE]);
  if (userId) authService.revokeRefreshTokensForUser(userId);
  clearAuthCookies(res);
  res.sendStatus(200);
}
router.get('/logout', logout);
router.post('/logout', logout);

// POST /api/user/refresh
// The token comes from the body or, for the player client, the nm_refresh cookie.
// A token from the cookie is always answered with a cookie: answering in the body
// would leave the revoked token in the cookie and break the next refresh — which any
// site could otherwise trigger with a cross-site POST that carries no refreshMode.
router.post('/refresh', (req, res) => {
  const fromBody = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  const token = fromBody || req.cookies?.[REFRESH_COOKIE];
  const result = token ? authService.rotateRefreshToken(token) : null;
  if (!result) {
    return res.status(401).json({ error: 'Your sign-in has expired or was ended. Please sign in again.' });
  }
  const cookieMode = !fromBody || req.body?.refreshMode === 'cookie';
  sendTokens(req, res, 200, result.accessToken, result.refreshToken, { cookieMode });
});

// POST /api/user/register
router.post(
  '/register',
  createRegisterLimiters(),
  [
    usernameField('UserName'),
    newPasswordField('password'),
    passwordField('confirmPassword', 'The repeated password'),
    emailField('email'),
    body('inviteCode')
      .if(() => config.inviteRequired())
      .isString().withMessage('The invite code must be text.').bail()
      .trim()
      .notEmpty().withMessage('An invite code is required to register on this server.'),
  ],
  validate,
  async (req, res) => {
    const { UserName, password, confirmPassword, email, inviteCode } = req.body;
    const inviteRequired = config.inviteRequired();

    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match: type the same password twice.' });
    }

    // The cheap checks first, none costs a password hash: the signup guard (hidden field,
    // puzzle; services/signupGuard.js), the daily cap on open registration, the invite and
    // the name.
    const refused = await signupGuard.checkSignup(req.body);
    if (refused) return res.status(refused.status).json({ error: refused.error });
    if (!inviteRequired && signupGuard.dailyCapReached()) {
      return res.status(signupGuard.DAILY_CAP_ERROR.status).json({ error: signupGuard.DAILY_CAP_ERROR.error });
    }
    if (inviteRequired && !inviteService.validateInvite(inviteCode)) {
      return res.status(400).json({ error: "This invite code is not valid: it may be mistyped, used up or expired. Ask for a new one." });
    }
    if (userService.nameTaken(UserName)) {
      return res.status(409).json({ error: "This username is already taken. Please choose another." });
    }
    const confirming = !!email && emailConfirmation.enabled();
    if (email && userService.emailTaken(email, null, { confirmedOnly: confirming })) {
      return res.status(409).json({ error: "This email address is already used by another account." });
    }

    const passwordHash = await authService.hashPassword(password);

    // Another registration may have run meanwhile: the invite's place and the account are
    // taken together, or neither is.
    const created = userService.create(
      { username: UserName, email: confirming ? null : email, passwordHash },
      {
        beforeInsert: () => {
          if (!inviteRequired && signupGuard.dailyCapReached()) return 'cap';
          if (inviteRequired && !inviteService.tryConsumeInvite(inviteCode)) return 'invite';
          return null;
        },
      }
    );
    if (created.refused === 'invite') {
      return res.status(400).json({ error: "This invite code is not valid: it may be mistyped, used up or expired. Ask for a new one." });
    }
    if (created.refused === 'cap') {
      return res.status(signupGuard.DAILY_CAP_ERROR.status).json({ error: signupGuard.DAILY_CAP_ERROR.error });
    }

    // Someone with an invite is known to an administrator, so they may run games. On an open
    // server the code isn't needed, but one that still has a place counts.
    const invited = inviteRequired || (typeof inviteCode === 'string' && inviteService.tryConsumeInvite(inviteCode.trim()));
    if (invited) userService.setTrusted(created.id, true);

    // The address waits until its owner opens the link mailed to it.
    const extra = confirming ? { pendingEmail: email, mailSent: emailConfirmation.request(created.id, email) } : {};
    signIn(req, res, 201, userService.findById(created.id), { extra });
  }
);

// GET /api/user/signupchallenge
// The proof-of-work puzzle the register form solves while the user fills it in
// (services/signupGuard.js). 404 while SIGNUP_CHALLENGE is off.
router.get('/signupchallenge', async (_req, res) => {
  const challenge = await signupGuard.newChallenge();
  if (!challenge) return res.status(404).json({ error: 'This server does not use a registration check (SIGNUP_CHALLENGE is off), so there is no puzzle to fetch.' });
  res.set('Cache-Control', 'no-store');
  res.json(challenge);
});

// GET /api/user/CheckRegistrationKey
router.get(
  '/CheckRegistrationKey',
  [queryText('key', { label: 'The invite code (key)', max: 100 })],
  validate,
  (req, res) => {
    const valid = inviteService.validateInvite(req.query.key);
    if (!valid) return res.status(400).json({ error: "This invite code is not valid: it may be mistyped, used up or expired. Ask for a new one." });
    // JSON, not plain "OK": the player page reads an unparsable body as an invalid invite.
    res.json({ result: 'ok' });
  }
);

module.exports = router;
