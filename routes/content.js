'use strict';

const { pipeline } = require('stream/promises');
const express = require('express');
const { body } = require('express-validator');
const { rateLimit } = require('express-rate-limit');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { validate, parsePage, bodyText, queryText, bodyId, boolField } = require('../middleware/validate');
const userService = require('../services/userService');
const content = require('../services/content/contentService');
const { prepareImage, imagesProblem } = require('../services/content/images');
const { ImageFileError } = require('../services/content/imageFile');
const logger = require('../logger');

// /api/content: images users share, for GMs to add to their games. Uploading is two steps:
// POST the file's bytes (a draft comes back), then its details to /:id/update.

const { ContentError, TYPES, LICENCES, REPORT_REASONS } = content;
const MB = 1024 * 1024;
const DAY_MS = 86400000;
const UPLOADS_AT_ONCE = 4; // each holds its file in memory
const STATUSES = ['draft', 'pending', 'published', 'hidden', 'all'];
const REPORTS_A_DAY = 20;

/** settings: config.content; storage: services/content/localStorage.js. */
function createContentRouter({ settings, storage }) {
  const router = express.Router();

  // The account's row, read now, for the rights the token doesn't carry.
  function browser(req, res, next) {
    const user = userService.findById(req.user.id);
    if (!content.mayBrowse(user)) {
      return res.status(403).json({
        error: "Shared content is for trusted accounts: confirm your email on your account page, or ask this server's administrator.",
        code: 'not_trusted',
      });
    }
    req.account = user;
    next();
  }
  router.use(auth);
  router.post('/setmayupload', requireAdmin,
    [bodyId('userID', 'The user id (userID)'), boolField('mayUpload')], validate,
    (req, res) => {
      content.setMayUpload(req.body.userID, req.body.mayUpload);
      res.sendStatus(200);
    });
  router.use(browser);

  // ── reading ───────────────────────────────────────────────────────────────

  router.get('/',
    [
      queryText('type', { optional: true, max: 20 }).isIn(TYPES).withMessage(`type is one of ${TYPES.join(', ')}.`),
      queryText('status', { optional: true, max: 20 }).isIn(STATUSES).withMessage(`status is one of ${STATUSES.join(', ')}.`),
      queryText('q', { label: 'The search text (q)', optional: true, max: 100 }),
      queryText('tag', { optional: true, max: 30 }),
      queryText('mine', { optional: true, max: 5 }),
    ],
    validate,
    (req, res) => {
      const { type, q, tag, mine, status } = req.query;
      res.json(content.list(req.account, { type, q, tag, status, mine: mine === 'true', page: parsePage(req) }));
    });

  // Items with open reports, whatever their state, each with its reports.
  router.get('/reports', requireAdmin, (req, res) => {
    res.json(content.list(req.account, { reported: true, page: parsePage(req) }));
  });

  /** What the pages need: whether this account may upload, its space, the choices; for admins what waits for them. */
  router.get('/options', (req, res) => {
    const refusal = content.uploadRefusal(req.account, settings.uploads);
    res.json({
      mayUpload: !refusal,
      reason: refusal?.message ?? null,
      usedBytes: content.usedBy(req.account.id),
      quotaBytes: settings.userMb * MB || null,
      maxFileBytes: settings.maxFileMb * MB,
      types: TYPES,
      licences: LICENCES,
      reportReasons: REPORT_REASONS,
      ...(req.account.is_admin === 1 ? { uploads: settings.uploads, waiting: content.waiting() } : {}),
    });
  });

  router.get('/:id', (req, res) => {
    res.json(content.toDto(content.getVisible(req.params.id, req.account), req.account));
  });

  // Always asked again (no-cache), so a hidden item is gone at once; unchanged is a 304.
  async function send(req, res, key, type, etag) {
    res.set('Cache-Control', 'private, no-cache');
    res.set('ETag', `"${etag}"`);
    if (req.fresh) return res.status(304).end();
    const file = await storage.read(key);
    if (!file) {
      res.removeHeader('ETag');
      throw new ContentError(404, 'The file of this content is missing on the server. Tell its administrator.');
    }
    res.set('Content-Type', type);
    res.set('Content-Length', String(file.size));
    res.set('Content-Disposition', 'inline');
    try {
      await pipeline(file.stream, res);
    } catch (error) {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') logger.warn(`[content] ${key} was cut off: ${error.message}`);
      res.destroy();
    }
  }
  router.get('/:id/file', async (req, res) => {
    const item = content.getVisible(req.params.id, req.account);
    await send(req, res, content.fileKey(item), `image/${item.format}`, item.sha256);
  });
  router.get('/:id/thumbnail', async (req, res) => {
    const item = content.getVisible(req.params.id, req.account);
    await send(req, res, content.thumbnailKey(item), 'image/webp', `t-${item.sha256}`);
  });

  // ── uploading ─────────────────────────────────────────────────────────────

  const uploading = new Set(); // ids of the accounts whose upload is running
  const maxBytes = settings.maxFileMb * MB;
  const tooBig = () => new ContentError(413, `The file is too big: at most ${settings.maxFileMb} MB can be uploaded.`, 'too_big');

  // Everything that can be refused before reading the file.
  function mayStart(req, _res, next) {
    const refusal = content.uploadRefusal(req.account, settings.uploads);
    if (refusal) throw refusal;
    const announced = Number(req.headers['content-length']) || 0;
    if (announced > maxBytes) throw tooBig();
    content.ensureRoom(req.account.id, announced, settings);
    refuseBusy(req.account); // before the daily limit, so trying again doesn't use it up
    next();
  }

  // Per account; administrators have no limit, and 0 is none for anyone.
  const perDay = (limit, error) => (limit
    ? rateLimit({
      windowMs: DAY_MS,
      limit,
      keyGenerator: (req) => `user:${req.account.id}`,
      skip: (req) => req.account.is_admin === 1,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error },
    })
    : (_req, _res, next) => next());
  const dailyLimit = perDay(settings.dailyUploads, `You can upload ${settings.dailyUploads} files a day. Please try again tomorrow.`);

  function refuseBusy({ id }) {
    const busy = uploading.has(id) ? 'Another upload of yours is still running. Wait for it to finish.'
      : uploading.size >= UPLOADS_AT_ONCE ? 'Several uploads are running. Please try again in a moment.' : null;
    if (busy) {
      const error = new ContentError(503, busy, 'busy');
      error.retryAfter = 5;
      throw error;
    }
  }
  const readFile = express.raw({ type: ['image/*', 'application/octet-stream'], limit: maxBytes, inflate: false });

  router.post('/', mayStart, dailyLimit, async (req, res) => {
    refuseBusy(req.account);
    uploading.add(req.account.id);
    try {
      await new Promise((resolve, reject) => readFile(req, res, (error) => (error ? reject(error) : resolve())));
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        throw new ContentError(415, 'Send the image itself as the request body, with its Content-Type (e.g. image/webp).');
      }
      const problem = await imagesProblem();
      if (problem) {
        logger.error(`[content] an upload was refused, images can't be processed here: ${problem}`);
        throw new ContentError(503, "This server can't process images right now. Tell its administrator.", 'no_images');
      }
      const image = await prepareImage(req.body);
      res.status(201).json(await content.addImage(req.account, image, { storage, limits: settings }));
    } catch (error) {
      if (error instanceof ImageFileError) throw new ContentError(400, error.message, 'bad_image');
      if (error.type === 'entity.too.large') throw tooBig();
      throw error;
    } finally {
      uploading.delete(req.account.id);
    }
  });

  const isHttps = (text) => { try { return new URL(text).protocol === 'https:'; } catch { return false; } };
  router.post('/:id/update',
    [
      bodyText('title', { label: 'The title', max: 100 }),
      bodyText('type', { label: 'The type', max: 20 }).isIn(TYPES).withMessage(`The type is one of ${TYPES.join(', ')}.`),
      bodyText('licence', { label: 'The licence', max: 30 }).isIn(LICENCES.map((l) => l.key)).withMessage('Choose one of the listed licences.'),
      bodyText('description', { label: 'The description', optional: true, max: 2000 }),
      bodyText('author', { label: 'The author', optional: true, max: 100 }),
      bodyText('sourceUrl', { label: 'The source link', optional: true, max: 500 }).custom((v) => !v || isHttps(v)).withMessage('The source link must be an https:// address.'),
      body('tags').optional({ values: 'null' }).isArray({ max: 10 }).withMessage('At most 10 tags.').bail()
        .custom((tags) => tags.every((t) => typeof t === 'string' && t.trim() && t.trim().length <= 30)).withMessage('A tag is a text of at most 30 characters.'),
      boolField('mayShare', { optional: true }),
    ],
    validate,
    (req, res) => {
      const { title, type, licence, description, author, sourceUrl, tags, mayShare } = req.body;
      res.json(content.update(req.params.id, req.account, { title, type, licence, description, author, sourceUrl, tags, mayShare }, settings));
    });

  // ── moderating ────────────────────────────────────────────────────────────

  router.post('/:id/report',
    perDay(REPORTS_A_DAY, `You can report ${REPORTS_A_DAY} things a day. Please try again tomorrow, or tell this server's administrator.`),
    [
      bodyText('reason', { label: 'The reason', max: 20 }).isIn(REPORT_REASONS.map((r) => r.key)).withMessage('Choose one of the listed reasons.'),
      bodyText('text', { label: 'The explanation', optional: true, max: 1000 }),
    ],
    validate,
    (req, res) => {
      const { reason, text } = req.body;
      const { hidden } = content.report(req.params.id, req.account, { reason, text }, settings);
      logger.info(`[content] ${req.account.username} reported ${req.params.id} (${reason})${hidden ? ': hidden until an administrator decides' : ''}`);
      res.sendStatus(200);
    });

  router.post('/:id/status', requireAdmin,
    [
      bodyText('status', { max: 20 }).isIn(['published', 'hidden']).withMessage('status is published or hidden.'),
      bodyText('reason', { label: 'The reason', optional: true, max: 500 }),
    ],
    validate,
    (req, res) => {
      const item = content.setStatus(req.params.id, req.account, req.body.status, req.body.reason);
      logger.info(`[content] ${req.account.username} set ${item.id} to ${item.status}`);
      res.json(item);
    });

  router.delete('/:id', [queryText('block', { optional: true, max: 5 })], validate, async (req, res) => {
    await content.remove(req.params.id, req.account, { storage, block: req.query.block === 'true' });
    res.sendStatus(200);
  });

  // ContentError carries a code for the pages; anything else goes to the app's handler.
  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (!(error instanceof ContentError)) return next(error);
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
  });

  return router;
}

module.exports = { createContentRouter };
