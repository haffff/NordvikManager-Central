'use strict';

const { setClientCacheHeaders } = require('./config/clientCache');
const http = require('http');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');

const config = require('./config/config');
const securityHeaders = require('./config/securityHeaders');
const runMigration = require('./db/migrations/001_initial');
const mountRoutes = require('./routes/index');
const mountDocs = require('./routes/docs');
const { attachSignalingServer } = require('./signaling/signalingServer');
const errorHandler = require('./middleware/errorHandler');
const { mountApiNotFound } = require('./middleware/notFound');
const { applyRequestLimits } = require('./middleware/requestLimits');
const { startCleanup } = require('./services/cleanupService');
const logger = require('./logger');
const mailer = require('./services/mailer');
const { imagesProblem } = require('./services/content/images');

// Run DB migrations before anything else
runMigration();

const app = express();

// Client addresses from the reverse proxy's X-Forwarded-For (rate limits, logs)
app.set('trust proxy', config.trustProxy);

// Security headers
app.use(securityHeaders());

// CORS
app.use(
  cors({
    origin: config.corsOrigins,
    credentials: true,
  })
);

// The per-address request limit on /api and /webrtc (API_RATE_LIMIT), then small-body
// parsing; a game's cover image is read inside its route (middleware/requestLimits.js).
applyRequestLimits(app, { apiRateLimit: config.apiRateLimit });
app.use(cookieParser());

// HTTP request logging
app.use(
  morgan('combined', {
    stream: { write: (msg) => logger.http(msg.trim()) },
  })
);

// Static files
// Hashed build assets cached for a year, pages revalidated (config/clientCache.js).
app.use('/client', express.static('static/client', { setHeaders: setClientCacheHeaders }));
app.use('/client-admin', express.static('static/client-admin'));
// The landing page at /; its CSS, JS and images live under /landing (/img belongs to the docs).
app.use('/landing', express.static('static/landing'));
app.get('/', (_req, res) => {
  res.sendFile('static/landing/index.html', { root: __dirname });
});
// The account page (own account, public profiles, password reset and email links); its CSS and JS
// live under /profile-assets.
app.use('/profile-assets', express.static('static/profile'));
app.get(['/profile', '/profile/', '/profile/reset', '/profile/confirm'], (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.set('Referrer-Policy', 'no-referrer');
  res.sendFile('static/profile/index.html', { root: __dirname });
});
// The shared content page (browse, upload); its data comes from /api/content.
app.use('/content-assets', express.static('static/content'));
app.get('/content', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile('static/content/index.html', { root: __dirname });
});
// The rules for shared content, and who runs this server (OPERATOR_NAME, OPERATOR_CONTACT).
app.use('/terms-assets', express.static('static/terms'));
app.get('/terms', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile('static/terms/index.html', { root: __dirname });
});
if (mountDocs(app, config.docsDir)) {
  logger.info(`Docs site served from ${config.docsDir}`);
} else {
  logger.warn(`Docs site not found at ${config.docsDir} (set DOCS_DIR); /quickstart, /user-guide etc. won't be served`);
}

// API routes, then a JSON 404 for any other /api or /webrtc path
mountRoutes(app);
mountApiNotFound(app);

// Global error handler (must be last)
app.use(errorHandler);

// Create HTTP server and attach Socket.io
const server = http.createServer(app);
attachSignalingServer(server, { trust: app.get('trust proxy fn') });

server.listen(config.port, () => {
  logger.info(`NordvikManager Central Server listening on port ${config.port} [${config.nodeEnv}]`);
  // Prunes used refresh tokens, old invites and expired game sessions, now and hourly.
  startCleanup();
  if (config.content.uploads !== 'off' && !config.operator.contact) {
    logger.warn('Shared content uploads are on, but OPERATOR_CONTACT is not set: /terms can\'t say where to complain about a file');
  }
  // Says in the log whether mail can be sent, or what it misses.
  mailer.check();
  // Shared content needs image processing, which not every host can run.
  if (config.content.uploads !== 'off') {
    imagesProblem().then((problem) => {
      if (problem) logger.error(`[content] uploads won't work, images can't be processed here: ${problem}`);
      else logger.info(`[content] uploads: ${config.content.uploads}, review: ${config.content.review}, files in ${config.content.storage === 's3' ? `the bucket ${config.content.s3.bucket}` : config.content.dir}`);
    });
  }
});

module.exports = { app, server };
