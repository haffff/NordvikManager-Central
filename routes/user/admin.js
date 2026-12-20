'use strict';

const express = require('express');

const authService = require('../../services/authService');
const inviteService = require('../../services/inviteService');
const userService = require('../../services/userService');
const auth = require('../../middleware/auth');
const requireAdmin = require('../../middleware/requireAdmin');
const {
  validate,
  parsePage,
  emailField,
  usernameField,
  newPasswordField,
  bodyText,
  bodyId,
  queryText,
  queryId,
  queryInt,
  boolField,
  NICKNAME_MAX,
} = require('../../middleware/validate');

// Account and invite administration (the admin panel, static/client-admin/). Every route
// here needs an admin; the admin flag is read from the database on each request
// (middleware/auth.js), so taking it away counts at once.

const router = express.Router();
const adminOnly = [auth, requireAdmin];

// GET /api/user/users?page=&q=
router.get(
  '/users',
  adminOnly,
  [queryText('q', { label: 'The search text (q)', optional: true, max: 100 })],
  validate,
  (req, res) => {
    res.json(userService.list(parsePage(req), req.query.q || ''));
  }
);

// POST /api/user/createuser
router.post(
  '/createuser',
  adminOnly,
  [
    usernameField('userName'),
    emailField('email'),
    newPasswordField('password'),
    boolField('isAdmin', { label: 'isAdmin', optional: true }),
  ],
  validate,
  async (req, res) => {
    const { userName, email, password, isAdmin } = req.body;
    if (userService.nameTaken(userName)) return res.status(409).json({ error: "This username is already taken. Please choose another." });
    if (email && userService.emailTaken(email)) return res.status(409).json({ error: "This email address is already used by another account." });

    const passwordHash = await authService.hashPassword(password);
    const { id } = userService.create({ username: userName, email, emailConfirmed: true, passwordHash, isAdmin: !!isAdmin });
    userService.setTrusted(id, true);
    res.status(201).json({ id });
  }
);

// POST /api/user/updateuser { userID, userName?, email?, nickname? }
// A field left out is kept; email or nickname sent empty is cleared.
router.post(
  '/updateuser',
  adminOnly,
  [
    bodyId('userID', 'The user id (userID)'),
    usernameField('userName', { optional: true }),
    emailField('email'),
    bodyText('nickname', { label: 'Nickname', optional: true, max: NICKNAME_MAX }),
  ],
  validate,
  (req, res) => {
    const { userID, userName, email, nickname } = req.body;
    const user = userService.update(userID, {
      username: userName,
      email: email === undefined ? undefined : email || null,
      emailConfirmed: true,
      nickname: nickname === undefined ? undefined : nickname || null,
    });
    res.json(userService.toAdminListItem(user));
  }
);

// DELETE /api/user/deleteuser?userID=
router.delete(
  '/deleteuser',
  adminOnly,
  [queryId('userID', 'The user id (userID)')],
  validate,
  (req, res) => {
    if (req.query.userID === req.user.id) {
      return res.status(400).json({ error: "You can't delete your own account from the admin panel. Use your account page (/profile) instead." });
    }
    userService.deleteUser(req.query.userID);
    res.sendStatus(200);
  }
);

// POST /api/user/resetpassword { userID, newPassword }
// Every session of the user ends (refresh tokens, GM tickets, access tokens).
router.post(
  '/resetpassword',
  adminOnly,
  [bodyId('userID', 'The user id (userID)'), newPasswordField('newPassword')],
  validate,
  async (req, res) => {
    const { userID, newPassword } = req.body;
    if (!userService.findById(userID)) return res.status(404).json({ error: 'User not found' });
    const hash = await authService.hashPassword(newPassword);
    if (!userService.setPassword(userID, hash)) return res.status(404).json({ error: 'User not found' });
    authService.revokeRefreshTokensForUser(userID);
    res.sendStatus(200);
  }
);

// POST /api/user/toggleadmin { userID, isAdmin }
router.post(
  '/toggleadmin',
  adminOnly,
  [bodyId('userID', 'The user id (userID)'), boolField('isAdmin')],
  validate,
  (req, res) => {
    const { userID, isAdmin } = req.body;
    if (userID === req.user.id) {
      return res.status(400).json({ error: "You can't change your own admin role. Ask another administrator." });
    }
    userService.setAdmin(userID, isAdmin);
    res.sendStatus(200);
  }
);

// POST /api/user/settrusted { userID, trusted }
// Whether the user may create games and use TURN for them: true also without a confirmed
// email, false never (services/hosting.js).
router.post(
  '/settrusted',
  adminOnly,
  [bodyId('userID', 'The user id (userID)'), boolField('trusted')],
  validate,
  (req, res) => {
    userService.setTrusted(req.body.userID, req.body.trusted);
    res.sendStatus(200);
  }
);

// ── Invites ──────────────────────────────────────────────────────────────────

// GET /api/user/GenerateInvite?hours=&uses=
router.get(
  '/GenerateInvite',
  adminOnly,
  [
    queryInt('hours', { label: 'hours', min: 1, max: 720 }),
    // How many accounts the key can register; 0 = unlimited (one key for a whole group).
    queryInt('uses', { label: 'uses', min: 0, max: 10000 }),
  ],
  validate,
  (req, res) => {
    const hours = req.query.hours || 24;
    const uses = req.query.uses ?? 1;
    const key = inviteService.generateInvite(req.user.id, hours, uses === 0 ? null : uses);
    res.json({ key });
  }
);

// GET /api/user/invites?page=
router.get('/invites', adminOnly, (req, res) => {
  res.json(inviteService.listInvites(parsePage(req)));
});

// DELETE /api/user/deleteinvite?key=
router.delete(
  '/deleteinvite',
  adminOnly,
  [queryId('key', 'The invite key (key)')],
  validate,
  (req, res) => {
    const deleted = inviteService.deleteInvite(req.query.key);
    if (!deleted) return res.status(404).json({ error: 'That invite does not exist (it may already be deleted).' });
    res.sendStatus(200);
  }
);

module.exports = router;
