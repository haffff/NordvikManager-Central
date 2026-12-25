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
const { readPack, looksLikePack, PackError } = require('../services/content/propertyPack');
const { createFileFetcher, parseAddress, RemoteFileError } = require('../services/content/remoteFile');
const { compare } = require('../services/content/links');
const logger = require('../logger');

// /api/content: images and property packs users share, for GMs to add to their games.
// Sharing is two steps: POST the file's bytes, or a link to it at /link (a draft comes
// back), then its details to /:id/update.

const { StorageError } = require('../services/content/s3Storage');
const { ContentError, TYPES, LICENCES, REPORT_REASONS } = content;
const MB = 1024 * 1024;
const DAY_MS = 86400000;
const AT_ONCE = 4; // uploads, and linked files passed on: each holds its file in memory
const STATUSES = ['draft', 'pending', 'published', 'hidden', 'all'];
const REPORTS_A_DAY = 20;
const PASSED_ON_A_DAY = 100; // linked files, which cost this server their traffic twice

/** Too much at once here: the client may try again soon. */
function busy(message) {
  const error = new ContentError(503, message, 'busy');
  error.retryAfter = 5;
  return error;
}

/** settings: config.content; storage: services/content/storage.js; the rest is for tests. */
function createContentRouter({ settings, storage, fetchFile = createFileFetcher(), readAddress = parseAddress }) {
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
      links: content.linksOf(req.account.id),
      maxLinks: settings.userLinks || null,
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

  // Per account; administrators have no limit, and 0 is none for anyone.
  const perDay = (limit, error, skip = () => false) => (limit
    ? rateLimit({
      windowMs: DAY_MS,
      limit,
      keyGenerator: (req) => `user:${req.account.id}`,
      skip: (req) => req.account.is_admin === 1 || skip(req),
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error },
    })
    : (_req, _res, next) => next());

  /**
   * A linked file, downloaded and compared, for someone who couldn't get it from its host
   * themselves: a browser-hosted game (most hosts don't allow it), or a GM server that got
   * something else. What's wrong with it is noted on the way.
   */
  let passing = 0;
  async function passOn(req, res, item) {
    res.set('Cache-Control', 'private, no-cache');
    if (passing >= AT_ONCE) throw busy('Several files are being fetched. Please try again in a moment.');
    passing++;
    try {
      const { state, data } = await compare(item, fetchFile);
      if (state === 'changed') throw new ContentError(410, "The file behind this link isn't the one that was shared any more.", 'link_changed');
      if (state !== 'ok') throw new ContentError(502, "The file behind this link can't be reached right now.", 'link_unreachable');
      res.set('Content-Type', `image/${item.format}`);
      res.set('Content-Disposition', 'inline');
      res.end(data);
    } finally {
      passing--;
    }
  }

  // With direct links (CONTENT_S3_LINKS). A script in a page couldn't read an answer from the bucket unless the bucket allowed its
  // address, so it gets the file from here. GM servers and opened pictures go there.
  const mayRedirect = (req) => req.method === 'GET' && !req.headers.origin && !['cors', 'same-origin'].includes(req.headers['sec-fetch-mode']);

  // Always asked again (no-cache), so a hidden item is gone at once; unchanged is a 304.
  async function send(req, res, key, type, etag, { direct = false } = {}) {
    res.set('Cache-Control', 'private, no-cache');
    res.set('ETag', `"${etag}"`);
    if (req.fresh) return res.status(304).end();
    const link = direct && mayRedirect(req) ? await storage.link?.(key) : null;
    if (link) {
      res.removeHeader('ETag');
      res.set('Cache-Control', 'no-store'); // the link stops working
      return res.redirect(302, link);
    }
    const file = await storage.read(key);
    if (!file) {
      res.removeHeader('ETag');
      throw new ContentError(404, 'The file of this content is missing on the server. Tell its administrator.');
    }
    res.set('Content-Type', type);
    if (file.size !== null) res.set('Content-Length', String(file.size));
    res.set('Content-Disposition', 'inline');
    try {
      await pipeline(file.stream, res);
    } catch (error) {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') logger.warn(`[content] ${key} was cut off: ${error.message}`);
      res.destroy();
    }
  }
  router.get('/:id/file', (req, _res, next) => {
    req.item = content.getVisible(req.params.id, req.account);
    next();
  }, perDay(PASSED_ON_A_DAY, `You can open ${PASSED_ON_A_DAY} linked files a day through this server. Please try again tomorrow.`, (req) => !req.item.external_url), async (req, res) => {
    const { item } = req;
    if (item.external_url) return passOn(req, res, item);
    await send(req, res, content.fileKey(item), content.isPack(item) ? 'application/json' : `image/${item.format}`, item.sha256, { direct: true });
  });
  router.get('/:id/thumbnail', async (req, res) => {
    const item = content.getVisible(req.params.id, req.account);
    if (!item.thumbnail_size) throw new ContentError(404, 'This has no picture.');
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

  const dailyLimit = perDay(settings.dailyUploads, `You can upload ${settings.dailyUploads} files a day. Please try again tomorrow.`);

  function refuseBusy({ id }) {
    if (uploading.has(id)) throw busy('Another upload of yours is still running. Wait for it to finish.');
    if (uploading.size >= AT_ONCE) throw busy('Several uploads are running. Please try again in a moment.');
  }
  const readFile = express.raw({ type: ['image/*', 'application/octet-stream'], limit: maxBytes, inflate: false });

  /** Runs an upload: one per account, a few in all; what's wrong with the file becomes the answer. */
  async function uploadingFor(account, work) {
    refuseBusy(account);
    uploading.add(account.id);
    try {
      return await work();
    } catch (error) {
      if (error instanceof ImageFileError) throw new ContentError(400, error.message, 'bad_image');
      if (error instanceof PackError) throw new ContentError(400, error.message, 'bad_pack');
      if (error.type === 'entity.too.large' || error.code === 'too_big') throw tooBig();
      if (error instanceof RemoteFileError) throw new ContentError(400, error.message, error.code === 'unreachable' ? 'link_unreachable' : 'bad_link');
      throw error;
    } finally {
      uploading.delete(account.id);
    }
  }

  async function prepare(data, options) {
    const problem = await imagesProblem();
    if (problem) {
      logger.error(`[content] an upload was refused, images can't be processed here: ${problem}`);
      throw new ContentError(503, "This server can't process images right now. Tell its administrator.", 'no_images');
    }
    return prepareImage(data, options);
  }

  // An image, or a property pack (its JSON file, sent as application/octet-stream).
  router.post('/', mayStart, dailyLimit, async (req, res) => {
    res.status(201).json(await uploadingFor(req.account, async () => {
      await new Promise((resolve, reject) => readFile(req, res, (error) => (error ? reject(error) : resolve())));
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        throw new ContentError(415, 'Send the file itself as the request body, with its Content-Type (e.g. image/webp, or application/octet-stream for a property pack).');
      }
      const file = looksLikePack(req.body) ? { type: 'json', ...readPack(req.body) } : await prepare(req.body);
      return content.addFile(req.account, file, { storage, limits: settings });
    }));
  });

  // ── links to files elsewhere ──────────────────────────────────────────────

  /** The image behind an address, checked like an uploaded one, for addFile and replaceLinked. */
  async function linkedImage(address) {
    const url = readAddress(address);
    const { data, tag, type } = await fetchFile(url, { maxBytes });
    if (/^text\/html/i.test(type)) {
      throw new ContentError(400, 'This link opens a page, not the picture itself. Use the direct address of the file: it usually ends in .png, .jpg or .webp.', 'bad_link');
    }
    return { ...await prepare(data, { linked: true }), link: { url, tag } };
  }
  const linkField = (options) => bodyText('url', { label: 'The link', max: 1000, ...options });

  router.post('/link', mayStart, [linkField()], validate, (req, _res, next) => {
    content.ensureLinkAllowed(req.account.id, settings);
    next();
  }, dailyLimit, async (req, res) => {
    res.status(201).json(await uploadingFor(req.account, async () =>
      content.addFile(req.account, await linkedImage(req.body.url), { storage, limits: settings })));
  });

  // Looks at a link again now, or at a new address for it, and takes the file that's there.
  router.post('/:id/relink', mayStart, [linkField({ optional: true })], validate, (req, _res, next) => {
    if (!content.getManaged(req.params.id, req.account).external_url) throw new ContentError(400, "This isn't a link.");
    next();
  }, dailyLimit, async (req, res) => {
    res.json(await uploadingFor(req.account, async () => {
      const item = content.getManaged(req.params.id, req.account);
      return content.replaceLinked(item.id, req.account, await linkedImage(req.body.url || item.external_url), { storage, review: settings.review, limits: settings });
    }));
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
      bodyText('sha256', { optional: true, max: 64 }),
      bodyText('updatedAt', { optional: true, max: 30 }),
    ],
    validate,
    (req, res) => {
      const { status, reason, sha256, updatedAt } = req.body;
      const item = content.setStatus(req.params.id, req.account, status, reason, { sha256, updatedAt });
      logger.info(`[content] ${req.account.username} set ${item.id} to ${item.status}`);
      res.json(item);
    });

  router.delete('/:id', [queryText('block', { optional: true, max: 5 })], validate, async (req, res) => {
    await content.remove(req.params.id, req.account, { storage, block: req.query.block === 'true' });
    res.sendStatus(200);
  });

  // These carry a code for the pages; anything else goes to the app's handler.
  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (!(error instanceof ContentError || error instanceof StorageError)) return next(error);
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
  });

  return router;
}

module.exports = { createContentRouter };
