'use strict';

const express = require('express');

// /api/user: one router made of three, by who uses them. The paths are the clients'
// (React frontend, GM backend, Central's own pages) and stay as they are.
//   session.js  login, logout, refresh, register, signup puzzle, invite check
//   account.js  the user's own account and profile, public profiles, password recovery,
//               keyboard bindings
//   admin.js    accounts and invites, admins only
const router = express.Router();
router.use(require('./session'));
router.use(require('./account'));
router.use(require('./admin'));

module.exports = router;
