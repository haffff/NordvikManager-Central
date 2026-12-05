'use strict';

function requireAdmin(req, res, next) {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ error: 'Only an administrator can do this.' });
  }
  next();
}

module.exports = requireAdmin;
