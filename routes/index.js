'use strict';

const userRouter = require('./user');
const gamelistRouter = require('./gamelist');
const webrtcRouter = require('./webrtc');
const { createAddonsRouter } = require('./addons');
const { createReleasesRouter } = require('./releases');
const { createContentRouter } = require('./content');
const { createLocalStorage } = require('../services/content/localStorage');
const config = require('../config/config');
const auth = require('../middleware/auth');
const { buildIceServers, turnAllowed } = require('../services/iceServers');
const { userMayHost } = require('../services/hosting');
const gameSessionService = require('../services/gameSessionService');
const signalingService = require('../services/signalingService');

function mountRoutes(app) {
  app.use('/api/user', userRouter);
  app.use('/api/gamelist', gamelistRouter);
  app.use('/webrtc', webrtcRouter);
  // Public: the addon registry and readmes for the /addons page (fetched here and cached).
  app.use('/api/addons', createAddonsRouter({ registryUrl: config.addonRegistryUrl }));
  // Public: the newest GM server release for the landing page's Download section (cached).
  app.use('/api/releases', createReleasesRouter({ repo: config.releasesRepo, token: config.githubToken }));
  // Shared images, for signed-in and trusted accounts (CONTENT_UPLOADS says who adds them).
  app.use('/api/content', createContentRouter({ settings: config.content, storage: createLocalStorage(config.content.dir) }));

  app.get('/api/meta', (req, res) => {
    const isInvitationRequired = config.inviteRequired();

    const stunServers = config.stunServers;

    const minBackendVersion = process.env.MIN_GM_BACKEND_VERSION || '1.0.0';

    const publicGamesAllowed = process.env.ALLOW_PUBLIC_GAMES === 'true';

    // Whether registering needs the signup puzzle (GET /api/user/signupchallenge).
    const signupChallenge = config.signupChallenge;

    // Whether "forgot password" can mail a reset link (SMTP configured).
    const passwordRecovery = config.passwordRecoveryEnabled();

    // Who may upload shared content: "off", "permitted" or "public" (no field: a Central without it).
    const contentUploads = config.content.uploads;

    res.json({ isInvitationRequired, stunServers, minBackendVersion, publicGamesAllowed, signupChallenge, passwordRecovery, contentUploads, operator: config.operator });
  });

  // Full ICE config incl. short-lived TURN credentials. Authenticated, unlike /api/meta,
  // so the relay is only usable by logged-in users, and only for a game they are in
  // (?sessionId=, see turnAllowed); others get STUN alone, still a 200.
  app.get('/api/ice-servers', auth, (req, res) => {
    const sessionId = req.query.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length > 100))
      return res.status(400).json({ error: 'sessionId must be given once, at most 100 characters.' });

    const withTurn = turnAllowed({
      userId: req.user.id,
      sessionId,
      requireSession: config.turn.requireSession,
      getSession: gameSessionService.getSessionById,
      isMember: gameSessionService.isMember,
      isGmConnected: signalingService.isGmAlreadyConnected,
      mayHost: userMayHost,
    });
    const result = buildIceServers({ stunServers: config.stunServers, turn: config.turn, userId: req.user.id, withTurn });
    res.set('Cache-Control', 'no-store');
    res.json(result);
  });

  if (!config.isProduction) {
    const swaggerUi = require('swagger-ui-express');
    const spec = require('../swagger/spec');
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(spec, {
      customSiteTitle: 'NordvikManager API',
      swaggerOptions: { persistAuthorization: true },
    }));
    console.log('[swagger] UI available at /api-docs');
  }
}

module.exports = mountRoutes;
