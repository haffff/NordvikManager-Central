'use strict';

const { createHash, randomUUID } = require('crypto');
const db = require('../../db/database');
const { mayHost } = require('../hosting');
const userService = require('../userService');

// Shared content (images, property packs): who may see and upload it, its rows, and its files
// in a storage (storage.js: a folder or an S3 bucket), or elsewhere behind a link (links.js). A file is stored before its row and removed after it, so a failure in
// between leaves only a file, which sweep() removes.

const PACK = 'property_pack';
const TYPES = ['map', 'portrait', 'token', PACK];
const LICENCES = [
  { key: 'cc0', name: 'CC0 (public domain)', needsAuthor: false },
  { key: 'cc-by-4.0', name: 'CC BY 4.0', needsAuthor: true },
  { key: 'cc-by-sa-4.0', name: 'CC BY-SA 4.0', needsAuthor: true },
  { key: 'cc-by-nc-4.0', name: 'CC BY-NC 4.0', needsAuthor: true },
  { key: 'own-free-use', name: 'My own work, free to use in games here', needsAuthor: false },
];
const REPORT_REASONS = [
  { key: 'copyright', name: "It's someone's work, shared without permission" },
  { key: 'details', name: 'The author, licence or description is wrong' },
  { key: 'unsuitable', name: "It's offensive or unsuitable" },
  { key: 'other', name: 'Something else' },
];
const PAGE_SIZE = 24;
const MB = 1024 * 1024;
const HOUR_MS = 3600000;
const DRAFT_HOURS = 24;
// A link whose file can't be reached stays listed this long.
const LINK_GRACE_DAYS = 3;

/** A refusal for the client: status, message, and a short code for the pages. */
class ContentError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

const mb = (bytes) => (bytes / MB).toFixed(1);

// ── who ─────────────────────────────────────────────────────────────────────

/** Browsing: accounts trusted to run games (even while REQUIRE_TRUSTED_GM is off), or allowed to upload. */
function mayBrowse(user) {
  return mayHost(user, { trustRequired: true }) || (user?.may_upload === 1 && user.trusted !== 0);
}

/** Null when the user may upload, else a ContentError saying why not. */
function uploadRefusal(user, uploads) {
  if (uploads === 'off') return new ContentError(403, 'Uploading content is turned off on this server.', 'uploads_off');
  if (user.is_admin === 1) return null;
  if (user.may_upload === 0) return new ContentError(403, "Uploading is turned off for your account. Ask this server's administrator.", 'uploads_blocked');
  if (uploads === 'permitted' && user.may_upload !== 1) {
    return new ContentError(403, "Uploading needs an administrator's permission. Ask this server's administrator.", 'not_permitted');
  }
  return null;
}

// ── items ───────────────────────────────────────────────────────────────────

const fileKey = (item) => `${item.id}.${item.format}`;
const thumbnailKey = (item) => `${item.id}.thumb.webp`;

const findRow = (id) => db.prepare(`SELECT c.*, COALESCE(u.nickname, u.username) AS owner_name, u.username AS owner_username
  FROM content_items c JOIN users u ON u.id = c.owner_id WHERE c.id = ?`).get(id);
const tagsOf = (id) => db.prepare('SELECT tag FROM content_tags WHERE item_id = ? ORDER BY tag').all(id).map((r) => r.tag);

const isOwn = (item, user) => item.owner_id === user.id;
const isPack = (item) => item.format === 'json';
const canManage = (item, user) => isOwn(item, user) || user.is_admin === 1;

/** The item as clients get it; its state only for its owner and admins. */
function toDto(item, user) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    description: item.description,
    tags: tagsOf(item.id),
    licence: item.licence,
    author: item.author,
    sourceUrl: item.source_url,
    format: item.format,
    size: item.size,
    width: item.width,
    height: item.height,
    sha256: item.sha256,
    ...(isPack(item) ? { template: item.template_key, entries: item.entry_count } : {}),
    ...(item.external_url ? { link: { url: item.external_url, state: item.link_state, checkedAt: item.link_checked_at } } : {}),
    owner: { id: item.owner_id, name: item.owner_name, userName: item.owner_username },
    createdAt: item.created_at,
    ...(canManage(item, user) ? { status: item.status, statusReason: item.status_reason, updatedAt: item.updated_at } : {}),
  };
}

// A link's file is there, or was until a few days ago, and is the one that was shared.
const LINK_WORKS = `(c.external_url IS NULL OR c.link_state = 'ok'
  OR (c.link_state = 'unreachable' AND c.link_failed_at > datetime('now', '-${LINK_GRACE_DAYS} days')))`;
const isListed = (id) => !!db.prepare(`SELECT 1 FROM content_items c WHERE c.id = ? AND c.status = 'published' AND ${LINK_WORKS}`).get(id);

/** An item this user may see: a listed one, or their own; admins see all. 404 otherwise. */
function getVisible(id, user) {
  const item = findRow(id);
  if (!item || (!canManage(item, user) && !isListed(id))) {
    throw new ContentError(404, "There is no such content, or it isn't shared any more.");
  }
  return item;
}

function getManaged(id, user) {
  const item = getVisible(id, user);
  if (!canManage(item, user)) throw new ContentError(403, "Only the one who shared this, or an administrator, can change it.");
  return item;
}

/**
 * A page of items, newest first. status: 'published' for everyone; another one, or 'all',
 * with `mine`, or for an admin. `mine` alone lists the user's own whatever their state.
 * reported (admins): only those with open reports, which come along, whatever their state.
 */
function list(user, { type, q, tag, mine = false, status, reported = false, page = 1 }) {
  if (status && status !== 'published' && !mine && user.is_admin !== 1) {
    throw new ContentError(403, 'Only an administrator can list these.');
  }
  const where = [];
  const args = [];
  const add = (sql, ...values) => { where.push(sql); args.push(...values); };
  if (mine) add('c.owner_id = ?', user.id);
  if (reported) add('EXISTS (SELECT 1 FROM content_reports r WHERE r.item_id = c.id AND r.closed_at IS NULL)');
  else if (status !== 'all' && (status || !mine)) add('c.status = ?', status || 'published');
  if (!mine && !reported && (!status || status === 'published')) add(LINK_WORKS);
  if (type) add('c.type = ?', type);
  if (tag) add('EXISTS (SELECT 1 FROM content_tags t WHERE t.item_id = c.id AND t.tag = ?)', tag.toLowerCase());
  for (const word of (q || '').split(/\s+/).filter(Boolean)) {
    const like = `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    add(`(c.title LIKE ? ESCAPE '\\' OR c.author LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM content_tags t WHERE t.item_id = c.id AND t.tag LIKE ? ESCAPE '\\'))`, like, like, like);
  }
  const from = `FROM content_items c JOIN users u ON u.id = c.owner_id WHERE ${where.join(' AND ') || '1'}`;
  const total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
  const rows = db.prepare(`SELECT c.*, COALESCE(u.nickname, u.username) AS owner_name, u.username AS owner_username ${from}
    ORDER BY c.created_at DESC, c.rowid DESC LIMIT ? OFFSET ?`).all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const data = rows.map((r) => (reported ? { ...toDto(r, user), reports: openReports(r.id) } : toDto(r, user)));
  return { data, page, total, count: rows.length, pageSize: PAGE_SIZE };
}

// ── reports ─────────────────────────────────────────────────────────────────

const openReports = (itemId) => db.prepare(`SELECT r.reason, r.text, r.created_at AS createdAt, u.username AS reporter
  FROM content_reports r LEFT JOIN users u ON u.id = r.reporter_id
  WHERE r.item_id = ? AND r.closed_at IS NULL ORDER BY r.created_at, r.rowid`).all(itemId);

/**
 * Reports an item to the administrators. With `autoHide` open reports it's hidden until one
 * decides (0: never). A person reports an item once, also after an administrator kept it:
 * the same few people can't hide it again and again.
 */
function report(id, user, { reason, text }, { autoHide = 0 }) {
  return db.transaction(() => {
    const item = getVisible(id, user);
    if (isOwn(item, user)) throw new ContentError(400, 'This is your own: you can edit or delete it yourself.');
    if (item.status !== 'published') throw new ContentError(409, "This isn't shared at the moment.");
    if (reason === 'other' && !text) throw new ContentError(400, "Say what's wrong with it.");
    const { changes } = db.prepare('INSERT OR IGNORE INTO content_reports (id, item_id, reporter_id, reason, text) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), id, user.id, reason, text || null);
    if (!changes) throw new ContentError(409, 'You already reported this.', 'reported');
    const hide = autoHide > 0 && openReports(id).length >= autoHide;
    if (hide) {
      db.prepare("UPDATE content_items SET status = 'hidden', status_reason = ?, updated_at = datetime('now') WHERE id = ?")
        .run('Several people reported it. An administrator will look at it.', id);
    }
    return { hidden: hide };
  })();
}

/** What waits for an administrator. */
function waiting() {
  return {
    reported: db.prepare('SELECT COUNT(DISTINCT item_id) AS n FROM content_reports WHERE closed_at IS NULL').get().n,
    pending: db.prepare("SELECT COUNT(*) AS n FROM content_items WHERE status = 'pending'").get().n,
  };
}

// ── space ───────────────────────────────────────────────────────────────────

// Behind a link, only the thumbnail is here.
const SPACE = 'COALESCE(SUM(thumbnail_size + CASE WHEN external_url IS NULL THEN size ELSE 0 END), 0) AS n';
const usedBy = (userId) => db.prepare(`SELECT ${SPACE} FROM content_items WHERE owner_id = ?`).get(userId).n;
const usedInAll = () => db.prepare(`SELECT ${SPACE} FROM content_items`).get().n;
const linksOf = (userId) => db.prepare('SELECT COUNT(*) AS n FROM content_items WHERE owner_id = ? AND external_url IS NOT NULL').get(userId).n;

function ensureLinkAllowed(userId, { userLinks }) {
  if (userLinks && linksOf(userId) >= userLinks) throw new ContentError(409, `You can share at most ${userLinks} links. Delete one first.`, 'links_full');
}

function ensureRoom(userId, adding, { userMb, totalMb }) {
  const used = usedBy(userId);
  if (userMb && used + adding > userMb * MB) {
    throw new ContentError(409, `There isn't enough room: you use ${mb(used)} of your ${userMb} MB, and this is ${mb(adding)} MB. Delete something you shared first.`, 'user_full');
  }
  if (totalMb && usedInAll() + adding > totalMb * MB) {
    throw new ContentError(409, "This server's space for shared content is full. Tell its administrator.", 'server_full');
  }
}

// ── changes ─────────────────────────────────────────────────────────────────

const hash = (data) => createHash('sha256').update(data).digest('hex');

const block = (sha256) => db.prepare('INSERT OR IGNORE INTO content_blocked (sha256) VALUES (?)').run(sha256);

/**
 * Refuses a file an administrator removed, and one the user has already. `original` is its
 * other form: an upload as it came, or a linked file without its metadata.
 */
function ensureNew(user, { data, original = data }, exceptId = '') {
  const sha256 = hash(data);
  if (db.prepare('SELECT 1 FROM content_blocked WHERE sha256 IN (?, ?)').get(sha256, hash(original))) {
    throw new ContentError(403, "An administrator removed this file, so it can't be shared again.", 'blocked');
  }
  if (db.prepare('SELECT 1 FROM content_items WHERE owner_id = ? AND sha256 = ? AND id <> ?').get(user.id, sha256, exceptId)) {
    throw new ContentError(409, 'You already shared this file.', 'duplicate');
  }
  return sha256;
}

/**
 * Stores a checked file as a draft: its owner fills in the rest with update(). `file`:
 *   type, data, original     what it is, its bytes, and its other form (ensureNew)
 *   thumbnail, width, height an image's (images.js)
 *   template, entries        a property pack's (propertyPack.js)
 *   link: { url, tag }       it stays elsewhere: only its thumbnail is stored
 */
async function addFile(user, file, { storage, limits }) {
  const sha256 = ensureNew(user, file);
  const size = file.data.length;
  const thumbnailSize = file.thumbnail?.length ?? 0;
  const ensureFits = () => {
    ensureRoom(user.id, thumbnailSize + (file.link ? 0 : size), limits);
    if (file.link) ensureLinkAllowed(user.id, limits);
  };
  ensureFits();

  const item = { id: randomUUID(), format: file.type };
  try {
    if (!file.link) await storage.put(fileKey(item), file.data);
    if (file.thumbnail) await storage.put(thumbnailKey(item), file.thumbnail);
    db.transaction(() => {
      if (!userService.findById(user.id)) throw new ContentError(401, 'Your account is gone.');
      ensureFits(); // others may have filled the server meanwhile
      db.prepare(`INSERT INTO content_items (id, owner_id, status, type, format, size, thumbnail_size, width, height, sha256, template_key, entry_count)
        VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(item.id, user.id, isPack(item) ? PACK : null, file.type, size, thumbnailSize, file.width ?? null, file.height ?? null, sha256, file.template ?? null, file.entries ?? null);
      if (file.link) setLink(item.id, file.link);
    })();
  } catch (error) {
    await Promise.allSettled([storage.remove(fileKey(item)), storage.remove(thumbnailKey(item))]);
    throw error;
  }
  return toDto(findRow(item.id), user);
}

// ── links ───────────────────────────────────────────────────────────────────

/** The file was just downloaded from this address, and is the item's. */
const setLink = (id, { url, tag }) => db.prepare(`UPDATE content_items SET external_url = ?, link_tag = ?, link_state = 'ok',
  link_checked_at = datetime('now'), link_full_at = datetime('now'), link_failed_at = NULL WHERE id = ?`).run(url, tag, id);

/**
 * What a look at a link found: ok, unreachable or changed. compared: the bytes were. Of a
 * link that got another address or file meanwhile it says nothing.
 */
function setLinkState(item, state, { compared = false, tag = item.link_tag } = {}) {
  db.prepare(`UPDATE content_items SET link_state = @state, link_tag = @tag, link_checked_at = datetime('now'),
    link_full_at = CASE WHEN @compared THEN datetime('now') ELSE link_full_at END,
    link_failed_at = CASE WHEN @state = 'unreachable' THEN COALESCE(link_failed_at, datetime('now')) END
    WHERE id = @id AND external_url = @url AND sha256 = @sha256`)
    .run({ state, tag, compared: compared ? 1 : 0, id: item.id, url: item.external_url, sha256: item.sha256 });
}

/** Links not looked at for a day, the longest waiting first. Drafts are gone in a day anyway. */
const linksToCheck = () => db.prepare(`SELECT *, COALESCE(link_full_at < datetime('now', '-7 days'), 1) AS compare_due FROM content_items
  WHERE external_url IS NOT NULL AND status <> 'draft' AND link_checked_at < datetime('now', '-1 day') ORDER BY link_checked_at`).all();

/**
 * The owner's link leads to this file now (addFile's `file`): the same one, maybe from
 * another address, or a new version, which is reviewed like a new upload of its owner's,
 * also when an admin takes it. The file an admin hid can't come back once it's replaced.
 */
async function replaceLinked(id, user, file, { storage, review, limits }) {
  const before = getManaged(id, user);
  const same = hash(file.data) === before.sha256;
  const owner = { id: before.owner_id };
  const sha256 = same ? before.sha256 : ensureNew(owner, file, id);
  if (!same) {
    ensureRoom(owner.id, Math.max(0, file.thumbnail.length - before.thumbnail_size), limits);
    await storage.put(thumbnailKey(before), file.thumbnail);
  }
  return db.transaction(() => {
    const item = getManaged(id, user);
    setLink(id, file.link);
    if (!same) {
      if (item.status === 'hidden' && user.is_admin !== 1) block(item.sha256);
      const status = item.status === 'draft' ? 'draft'
        : item.status === 'published' ? statusAfterEdit({ ...item, status: 'pending' }, isOwn(item, user) ? user : { id: item.owner_id }, review)
          : statusAfterEdit(item, user, review);
      db.prepare(`UPDATE content_items SET format = ?, size = ?, thumbnail_size = ?, width = ?, height = ?, sha256 = ?, status = ?,
        updated_at = datetime('now') WHERE id = ?`)
        .run(file.type, file.data.length, file.thumbnail.length, file.width, file.height, sha256, status, id);
    }
    return toDto(findRow(id), user);
  })();
}

// CONTENT_REVIEW: whether an admin looks before others see it.
function statusAfterEdit(item, user, review) {
  if (item.status === 'hidden') return 'hidden'; // only an admin shows it again
  if (user.is_admin === 1 || review === 'none') return item.status === 'pending' && !isOwn(item, user) ? 'pending' : 'published';
  if (review === 'all') return 'pending';
  if (item.status === 'published') return 'published';
  const known = db.prepare('SELECT 1 FROM content_items WHERE owner_id = ? AND approved_at IS NOT NULL').get(item.owner_id);
  return known ? 'published' : 'pending';
}

/** Sets an item's details (all of them); a draft becomes published, or pending when it's to be reviewed. */
function update(id, user, details, { review }) {
  return db.transaction(() => {
    const item = getManaged(id, user);
    if (LICENCES.find((l) => l.key === details.licence)?.needsAuthor && !details.author) {
      throw new ContentError(400, 'This licence asks to name the author: fill in who made it.');
    }
    if (item.status === 'draft' && !details.mayShare) {
      throw new ContentError(400, 'Confirm that you may share this.');
    }
    if (isPack(item) !== (details.type === PACK)) {
      throw new ContentError(400, isPack(item) ? 'A property pack stays a property pack.' : 'An image is a map, a portrait or a token.');
    }
    db.prepare(`UPDATE content_items SET type = ?, title = ?, description = ?, licence = ?, author = ?, source_url = ?,
      status = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(details.type, details.title, details.description || null, details.licence, details.author || null,
        details.sourceUrl || null, statusAfterEdit(item, user, review), id);
    db.prepare('DELETE FROM content_tags WHERE item_id = ?').run(id);
    const addTag = db.prepare('INSERT INTO content_tags (item_id, tag) VALUES (?, ?)');
    for (const tag of new Set((details.tags ?? []).map((t) => t.trim().toLowerCase()))) addTag.run(id, tag);
    return toDto(findRow(id), user);
  })();
}

/**
 * An admin's decision: shown or hidden. Closes the item's reports. Showing one makes its
 * owner known (CONTENT_REVIEW=first). seen: the { sha256, updatedAt } the admin was shown; when
 * its owner changed it since, it isn't shown to others unseen.
 */
function setStatus(id, user, status, reason, seen = {}) {
  return db.transaction(() => {
    const item = getManaged(id, user);
    if (item.status === 'draft') throw new ContentError(409, "This is still a draft: its owner hasn't filled in its details.");
    if (status === 'published' && ((seen.sha256 && seen.sha256 !== item.sha256) || (seen.updatedAt && seen.updatedAt !== item.updated_at))) {
      throw new ContentError(409, 'Its owner changed this in the meantime. Look at it again first.', 'changed_since');
    }
    db.prepare(`UPDATE content_items SET status = ?, status_reason = ?, updated_at = datetime('now'),
      approved_at = CASE WHEN ? = 'published' THEN COALESCE(approved_at, datetime('now')) ELSE NULL END WHERE id = ?`)
      .run(status, status === 'hidden' ? reason || null : null, status, id);
    db.prepare("UPDATE content_reports SET closed_at = datetime('now') WHERE item_id = ? AND closed_at IS NULL").run(id);
    return toDto(findRow(id), user);
  })();
}

/**
 * Deletes an item and its files. block (admins): the same file can't be uploaded again. Nor
 * can one an admin hid, or its owner could bring it back by deleting it first.
 */
async function remove(id, user, { storage, block: refuseAgain = false }) {
  const item = getManaged(id, user);
  if (refuseAgain && user.is_admin !== 1) throw new ContentError(403, 'Only an administrator can do this.');
  db.transaction(() => {
    if (refuseAgain || (item.status === 'hidden' && user.is_admin !== 1)) block(item.sha256);
    db.prepare('DELETE FROM content_items WHERE id = ?').run(id);
  })();
  await Promise.allSettled([storage.remove(fileKey(item)), storage.remove(thumbnailKey(item))]);
}

function setMayUpload(userId, mayUpload) {
  const { changes } = db.prepare("UPDATE users SET may_upload = ?, updated_at = datetime('now') WHERE id = ?").run(mayUpload ? 1 : 0, userId);
  if (!changes) throw new ContentError(404, 'User not found');
}

/**
 * Removes drafts nobody finished, and files without a row: of a deleted account, or left by
 * a failure. A file younger than an hour stays: its row may be about to be written.
 */
async function sweep(storage, now = Date.now()) {
  const cutoff = new Date(now - DRAFT_HOURS * HOUR_MS).toISOString().slice(0, 19).replace('T', ' ');
  const drafts = db.prepare("DELETE FROM content_items WHERE status = 'draft' AND created_at < ?").run(cutoff).changes;
  const exists = db.prepare('SELECT 1 FROM content_items WHERE id = ?');
  let files = 0;
  for (const file of await storage.list()) {
    if (file.modifiedAt > now - HOUR_MS) continue;
    if (file.partial) await storage.removePartial(file.key);
    else if (!exists.get(file.key.slice(0, 36))) await storage.remove(file.key);
    else continue;
    files++;
  }
  return { drafts, files };
}

module.exports = {
  ContentError, PACK, TYPES, LICENCES, REPORT_REASONS, PAGE_SIZE,
  mayBrowse, uploadRefusal, getVisible, toDto, list, usedBy, ensureRoom, linksOf, ensureLinkAllowed, isPack,
  addFile, getManaged, replaceLinked, setLinkState, linksToCheck, update, report, waiting, setStatus, remove, setMayUpload, sweep, fileKey, thumbnailKey,
};
