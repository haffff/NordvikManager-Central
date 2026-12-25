'use strict';

const { createHash, randomUUID } = require('crypto');
const db = require('../../db/database');
const { mayHost } = require('../hosting');
const userService = require('../userService');

// Shared content (images): who may see and upload it, its rows, and its files in a storage
// (localStorage.js). A file is stored before its row and removed after it, so a failure in
// between leaves only a file, which sweep() removes.

const TYPES = ['map', 'portrait', 'token'];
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
    owner: { id: item.owner_id, name: item.owner_name, userName: item.owner_username },
    createdAt: item.created_at,
    ...(canManage(item, user) ? { status: item.status, statusReason: item.status_reason } : {}),
  };
}

/** An item this user may see: a published one, or their own; admins see all. 404 otherwise. */
function getVisible(id, user) {
  const item = findRow(id);
  if (!item || (item.status !== 'published' && !canManage(item, user))) {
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

const usedBy = (userId) => db.prepare('SELECT COALESCE(SUM(size + thumbnail_size), 0) AS n FROM content_items WHERE owner_id = ?').get(userId).n;
const usedInAll = () => db.prepare('SELECT COALESCE(SUM(size + thumbnail_size), 0) AS n FROM content_items').get().n;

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

/** Stores a prepared image (images.js) as a draft: its owner fills in the rest with update(). */
async function addImage(user, image, { storage, limits }) {
  const sha256 = createHash('sha256').update(image.data).digest('hex');
  if (db.prepare('SELECT 1 FROM content_blocked WHERE sha256 = ?').get(sha256)) {
    throw new ContentError(403, 'An administrator removed this image, so it can\'t be shared again.', 'blocked');
  }
  const same = db.prepare('SELECT id FROM content_items WHERE owner_id = ? AND sha256 = ?').get(user.id, sha256);
  if (same) throw new ContentError(409, 'You already uploaded this image.', 'duplicate');
  const size = image.data.length;
  ensureRoom(user.id, size + image.thumbnail.length, limits);

  const item = { id: randomUUID(), format: image.type };
  try {
    await storage.put(fileKey(item), image.data);
    await storage.put(thumbnailKey(item), image.thumbnail);
    db.transaction(() => {
      if (!userService.findById(user.id)) throw new ContentError(401, 'Your account is gone.');
      ensureRoom(user.id, size + image.thumbnail.length, limits); // others may have filled the server meanwhile
      db.prepare(`INSERT INTO content_items (id, owner_id, status, format, size, thumbnail_size, width, height, sha256)
        VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?)`)
        .run(item.id, user.id, image.type, size, image.thumbnail.length, image.width, image.height, sha256);
    })();
  } catch (error) {
    await Promise.allSettled([storage.remove(fileKey(item)), storage.remove(thumbnailKey(item))]);
    throw error;
  }
  return toDto(findRow(item.id), user);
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
      throw new ContentError(400, 'Confirm that you may share this image.');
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
 * owner known (CONTENT_REVIEW=first).
 */
function setStatus(id, user, status, reason) {
  return db.transaction(() => {
    const item = getManaged(id, user);
    if (item.status === 'draft') throw new ContentError(409, "This is still a draft: its owner hasn't filled in its details.");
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
async function remove(id, user, { storage, block = false }) {
  const item = getManaged(id, user);
  if (block && user.is_admin !== 1) throw new ContentError(403, 'Only an administrator can do this.');
  db.transaction(() => {
    if (block || (item.status === 'hidden' && user.is_admin !== 1)) db.prepare('INSERT OR IGNORE INTO content_blocked (sha256) VALUES (?)').run(item.sha256);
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
  ContentError, TYPES, LICENCES, REPORT_REASONS, PAGE_SIZE,
  mayBrowse, uploadRefusal, getVisible, toDto, list, usedBy, ensureRoom,
  addImage, update, report, waiting, setStatus, remove, setMayUpload, sweep, fileKey, thumbnailKey,
};
