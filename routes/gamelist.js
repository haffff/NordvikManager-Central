'use strict';

const express = require('express');
const { validate, bodyText, bodyId, queryId, queryText, boolField } = require('../middleware/validate');
const auth = require('../middleware/auth');
const { largeBody } = require('../middleware/requestLimits');
const authService = require('../services/authService');
const config = require('../config/config');
const sessionService = require('../services/gameSessionService');
const { hostingRefusal } = require('../services/hosting');
const signalingService = require('../services/signalingService');
const userService = require('../services/userService');
const { rateLimit } = require('express-rate-limit');
const logger = require('../logger');

const router = express.Router();

// gamelist/join is where a game's password is checked (signaling admits members only), so
// guessing it is slowed down: per user, and per address for someone using several accounts.
// Only failed tries count; a member coming back (409), a right password, or a server too
// busy to check it (503, services/passwords.js) never does.
const JOIN_WINDOW_MS = 15 * 60 * 1000;
const JOIN_FAILURES_PER_USER = 10;
const JOIN_FAILURES_PER_IP = 30;
const joinTryCounted = {
  windowMs: JOIN_WINDOW_MS,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode < 400 || res.statusCode === 409 || res.statusCode === 503,
  message: { error: 'Too many wrong passwords or failed attempts to join. Please wait 15 minutes and try again.' },
};
const joinLimiterPerIp = rateLimit({ ...joinTryCounted, limit: JOIN_FAILURES_PER_IP });
const joinLimiterPerUser = rateLimit({
  ...joinTryCounted,
  limit: JOIN_FAILURES_PER_USER,
  keyGenerator: (req) => `user:${req.user.id}`,
});

// New games one account may add a day. Counted apart from the games themselves, so deleting
// one doesn't make room for another.
const newGamesLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  limit: config.maxNewGamesPerDay,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !config.maxNewGamesPerDay || req.user.isAdmin,
  skipFailedRequests: true,
  keyGenerator: (req) => `user:${req.user.id}`,
  message: { error: `You can create ${config.maxNewGamesPerDay} games a day. Please try again tomorrow.`, code: 'too_many_new_games' },
});

// A bigger cover is left out instead of refusing the game: GM servers re-send a game's
// details on every start, and one made before this limit must still start.
const COVER_MAX_BYTES = 2 * 1024 * 1024;
const COVER_WARNING = 'The cover image is over 2 MB, so it was left out of the games list. Choose a smaller one.';
const coverTooBig = (image) => !!image && image.length > Math.ceil(COVER_MAX_BYTES / 3) * 4 + 100; // base64 and its prefix

// Creating a game, or making one public, takes an account that may run games.
function refuseHosting(req, res) {
  const refusal = hostingRefusal(req.user.id);
  if (refusal) res.status(403).json(refusal);
  return !!refusal;
}

// What a game's listing may hold (addgame, updategame). The cover image is a data URL; its
// size is bounded by the 10 MB body limit (middleware/requestLimits.js) and COVER_MAX_BYTES.
const gameFields = () => [
  bodyText('name', { label: "The game's name", max: 200 }),
  bodyText('summary', { label: 'The summary', optional: true, max: 500 }),
  bodyText('description', { label: 'The description', optional: true, max: 5000 }),
  bodyText('image', { label: 'The cover image', optional: true, trim: false }),
  bodyText('password', { label: "The game's password", optional: true, trim: false, max: 128 }),
  boolField('isPublic', { optional: true }),
];

// GET /api/gamelist/getgames
// Where an account sees and unlinks the games that fill its limit.
const accountPage = () => (config.publicUrl ? `${config.publicUrl}/profile` : 'your account page (/profile)');
const tooManyGamesText = () =>
  `An account can have ${config.maxGamesPerAccount} games. Delete one you no longer play in your GM app, or unlink old ones at ${accountPage()}.`;

// GET /api/gamelist/registered[?userId=]
// Every game an account has registered here (the account page; an admin may ask for any
// account's), also those whose GM server isn't running: /getgames lists only running ones,
// yet they all count toward the limit until they're unlinked. `limit` 0 = none.
router.get(
  '/registered',
  auth,
  [queryText('userId', { label: 'The user id (userId)', optional: true, max: 100 })],
  validate,
  (req, res) => {
    const userId = req.query.userId || req.user.id;
    if (userId !== req.user.id && !req.user.isAdmin) {
      return res.status(403).json({ error: "Only an administrator can see another account's games." });
    }
    const owner = userService.findById(userId);
    if (!owner) return res.status(404).json({ error: 'User not found' });
    const games = sessionService.getRegisteredSessions(userId).map((s) => ({
      id: s.id,
      name: s.name,
      isPublic: s.is_public === 1,
      passwordRequired: s.password_required === 1,
      players: s.players,
      createdAt: s.created_at,
      lastStartedAt: s.last_gm_seen_at,
      running: signalingService.isGameInUse(s.id),
    }));
    res.json({ games, limit: owner.is_admin === 1 ? 0 : config.maxGamesPerAccount });
  }
);

// POST /api/gamelist/unlink { gameId }
// Takes a game off this server (its owner, or an admin): it leaves the list and the limit,
// and who had joined it is forgotten. The game itself lives on its GM server and stays as
// it is; started again, that server registers it anew (a 404 on updategame), and returning
// players get their old player back, as the GM server knows them by account. That counts as
// a new game, also toward MAX_NEW_GAMES_PER_DAY. A game in use is refused (isGameInUse).
router.post(
  '/unlink',
  auth,
  [bodyId('gameId', 'The game id (gameId)')],
  validate,
  (req, res) => {
    const session = sessionService.getSessionById(req.body.gameId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.owner_id !== req.user.id && !req.user.isAdmin) {
      return res.status(403).json({ error: "Only the game's owner or an administrator can unlink this game." });
    }
    // Also a GM server that dropped a moment ago: it reconnects to a game that's gone.
    if (signalingService.isGameInUse(session.id)) {
      return res.status(409).json({
        error: 'This game is running on its GM server, or was until a few minutes ago. Stop it there first, or delete it in the GM app, which unlinks it too.',
        code: 'game_running',
      });
    }
    sessionService.deleteSession(session.id, req.user.id, req.user.isAdmin);
    logger.info(`[gamelist] unlinked sessionId=${session.id} ownerId=${session.owner_id} by userId=${req.user.id}`);
    res.sendStatus(200);
  }
);

router.get('/getgames', auth, (req, res) => {
  const sessions = sessionService.getSessionsForUser(req.user.id)
    .filter((s) => signalingService.isGmAlreadyConnected(s.id));
  const mapped = sessions.map((s) => ({
    id: s.id,
    name: s.name,
    summary: s.summary,
    description: s.description,
    imageData: s.image_data,
    passwordRequired: s.password_required === 1,
    isPublic: s.is_public === 1,
    ownerId: s.owner_id,
    createdAt: s.created_at,
  }));
  res.json(mapped);
});

// GET /api/gamelist/publicgames
// No auth required — public games are public information.
router.get('/publicgames', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const count = Math.max(1, Math.min(100, parseInt(req.query.count) || 20));

  const candidates = sessionService.getPublicSessions()
    .filter((s) => signalingService.isGmAlreadyConnected(s.id));

  // Ping each GM to confirm the channel is still live (filters out stale/timed-out entries)
  const aliveResults = await Promise.all(
    candidates.map(async (s) => {
      const alive = await signalingService.pingGmSocket(s.id);
      return alive ? s : null;
    })
  );
  const live = aliveResults.filter(Boolean);

  const total = live.length;
  const offset = (page - 1) * count;
  const data = live.slice(offset, offset + count).map((s) => ({
    id: s.id,
    name: s.name,
    summary: s.summary,
    description: s.description,
    imageData: s.image_data,
    passwordRequired: s.password_required === 1,
    isPublic: true,
    ownerId: s.owner_id,
    createdAt: s.created_at,
  }));

  res.json({ data, page, total, count: data.length });
});

// POST /api/gamelist/addgame
router.post(
  '/addgame',
  auth,
  // Before reading a body of up to 10 MB.
  (req, res, next) => { if (!refuseHosting(req, res)) next(); },
  newGamesLimiter,
  // The cover image: read only for a logged-in user (middleware/requestLimits.js).
  largeBody,
  [
    ...gameFields(),
    boolField('passwordRequired', { optional: true }),
  ],
  validate,
  async (req, res) => {
    const { name, summary, description, image, passwordRequired, password, isPublic } = req.body;

    if (isPublic && !config.allowPublicGames) {
      return res.status(403).json({ error: 'This server does not allow public games. Make the game private instead.' });
    }

    const tooBig = coverTooBig(image);
    const session = await sessionService.createSession(req.user.id, {
      name,
      summary,
      description,
      imageData: tooBig ? null : image || null,
      passwordRequired: !!passwordRequired,
      password,
      isPublic: !!isPublic,
    }, { maxGames: req.user.isAdmin ? 0 : config.maxGamesPerAccount });
    if (!session) {
      return res.status(409).json({ error: tooManyGamesText(), code: 'too_many_games' });
    }
    res.status(201).json({
      id: session.id,
      name: session.name,
      summary: session.summary,
      description: session.description,
      imageData: session.image_data,
      passwordRequired: session.password_required === 1,
      isPublic: session.is_public === 1,
      ownerId: session.owner_id,
      createdAt: session.created_at,
      ...(tooBig ? { warning: COVER_WARNING } : {}),
    });
  }
);

// POST /api/gamelist/updategame
// The GM backend re-sends a game's listed details whenever it starts the session, so
// what players see before connecting (the cover image above all) stays current.
router.post(
  '/updategame',
  auth,
  largeBody,
  [
    bodyId('sessionId', 'The game session id (sessionId)'),
    ...gameFields(),
  ],
  validate,
  async (req, res) => {
    const { sessionId, name, summary, description, image, isPublic, password } = req.body;

    if (isPublic && !config.allowPublicGames) {
      return res.status(403).json({ error: 'This server does not allow public games. Make the game private instead.' });
    }

    // One already public stays: its GM server sends this with every start.
    if (isPublic && sessionService.getSessionById(sessionId)?.is_public === 0 && refuseHosting(req, res)) return;

    const tooBig = coverTooBig(image);
    const result = await sessionService.updateSession(sessionId, req.user.id, req.user.isAdmin, {
      name,
      summary,
      description,
      imageData: image || null,
      keepImage: tooBig,
      isPublic: !!isPublic,
      password: password || null,
    });
    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    const session = result.session;
    res.json({
      id: session.id,
      name: session.name,
      summary: session.summary,
      description: session.description,
      imageData: session.image_data,
      passwordRequired: session.password_required === 1,
      isPublic: session.is_public === 1,
      ownerId: session.owner_id,
      createdAt: session.created_at,
      ...(tooBig ? { warning: COVER_WARNING } : {}),
    });
  }
);

// POST /api/gamelist/signalingticket
// The GM backend trades its short-lived access token for a ticket that only lets it
// connect to signaling as GM of this session (see authService.generateSignalingTicket),
// so its socket can reconnect on its own long after the access token expired.
router.post(
  '/signalingticket',
  auth,
  [bodyId('sessionId', 'The game session id (sessionId)')],
  validate,
  (req, res) => {
    const session = sessionService.getSessionById(req.body.sessionId);
    if (!session) return res.status(404).json({ error: 'Game session not found' });
    if (session.owner_id !== req.user.id) {
      return res.status(403).json({ error: "Only the game's owner can run it as GM." });
    }
    res.set('Cache-Control', 'no-store');
    res.json({ ticket: authService.generateSignalingTicket(req.user.id, session.id) });
  }
);

// POST /api/gamelist/join
router.post(
  '/join',
  auth,
  joinLimiterPerIp,
  joinLimiterPerUser,
  [bodyId('gameID', 'The game id (gameID)'), bodyText('password', { label: "The game's password", optional: true, trim: false, max: 128 })],
  validate,
  async (req, res) => {
    const { gameID, password } = req.body;
    const result = await sessionService.joinSession(req.user.id, gameID, password);
    if (result.error && result.status !== 409) {
      return res.status(result.status).json({ error: result.error });
    }
    // 409 = already a member — still allow entry, return centralSessionId so client can connect
    const status = result.status === 409 ? 409 : 200;
    res.status(status).json({ centralSessionId: result.sessionId });
  }
);

// DELETE /api/gamelist/DeleteGame
router.delete(
  '/DeleteGame',
  auth,
  [queryId('gameId', 'The game id (gameId)')],
  validate,
  (req, res) => {
    const result = sessionService.deleteSession(req.query.gameId, req.user.id, req.user.isAdmin);
    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    res.sendStatus(200);
  }
);

// GET /api/gamelist/GetFeaturedAddons
// The featured addons list from ADDON_REPO. (GM backends today read their own registry;
// this stays for older ones.) Not configured is a 503, the repository failing a 502: both
// are the server's setup or a third party, not the client's request.
router.get('/GetFeaturedAddons', auth, async (_req, res) => {
  const addonsUrl = process.env.ADDON_REPO;
  if (!addonsUrl) {
    return res.status(503).json({ error: 'Featured addons are not set up on this server (ADDON_REPO is not configured).' });
  }
  try {
    const response = await fetch(addonsUrl, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`it answered ${response.status} ${response.statusText}`.trim());
    res.json(await response.json());
  } catch (error) {
    logger.warn(`[gamelist] featured addons from ${addonsUrl} failed: ${error.message}`);
    res.status(502).json({ error: `The featured addons list couldn't be read from the addon repository (${error.message}).` });
  }
});

// GET /api/gamelist/versioninfo
router.get('/versioninfo', auth, (_req, res) => {
  res.json({ isUpdateAvailable: false, currentVersion: '1.0.0', latestVersion: '1.0.0' });
});

module.exports = router;
module.exports.JOIN_FAILURES_PER_USER = JOIN_FAILURES_PER_USER;
