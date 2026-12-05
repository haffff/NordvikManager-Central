'use strict';

/**
 * Unknown paths under /api and /webrtc get a JSON 404 that names what was asked for,
 * not Express's HTML "Cannot GET". Mounted after every API router.
 */
function mountApiNotFound(app) {
  app.use(['/api', '/webrtc'], (req, res) => {
    res.status(404).json({ error: `There is no ${req.method} ${req.originalUrl.split('?')[0]} on this server` });
  });
}

module.exports = { mountApiNotFound };
