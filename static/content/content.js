'use strict';

// The shared content page (/content): browse images and property packs, share them, and look
// after your own.
//   #browse, #mine, #upload   the tabs
//   #edit=<id>                an item's details (a draft's too)
// No inline scripts or handlers (CSP): everything is wired up here.

const $ = (id) => document.getElementById(id);
const MB = 1024 * 1024;
const MAX_SIDE = 8192;
// Up to this size a file goes up as it is; a bigger one is made into a WebP first.
const SMALL_ENOUGH = 2 * MB;
const SENDABLE = ['image/png', 'image/jpeg', 'image/webp'];
const PACK = 'property_pack';
const TYPE_NAMES = { map: 'Map', portrait: 'Portrait', token: 'Token', [PACK]: 'Property pack' };
const isPack = (item) => item.type === PACK;
const cardsText = (n) => `${n} ${n === 1 ? 'card' : 'cards'}`;
const LICENCE_LINKS = {
  cc0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'cc-by-4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'cc-by-sa-4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'cc-by-nc-4.0': 'https://creativecommons.org/licenses/by-nc/4.0/',
};
const LICENCE_NOTES = {
  cc0: 'Anyone may use it for anything, without naming you.',
  'cc-by-4.0': 'Anyone may use it for anything, naming the author.',
  'cc-by-sa-4.0': 'Anyone may use it, naming the author, and must share changed versions under the same licence.',
  'cc-by-nc-4.0': 'Anyone may use it, naming the author, but not to earn money.',
  'own-free-use': "GMs here may use it in their games. Nothing else is allowed without asking you.",
};
const OFFLINE = 'Could not reach the server. Check your connection and try again.';

const size = (bytes) => (bytes < MB / 10 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / MB).toFixed(1).replace('.0', '')} MB`);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null));
  return node;
}

function say(node, text, kind = 'err') {
  node.textContent = text;
  node.className = `msg ${text ? kind : ''}`;
}

// ── API ───────────────────────────────────────────────────────────────────────

function request(method, path, body) {
  return fetch(path, {
    method,
    credentials: 'include',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

let refreshing = null;
function refreshSession() {
  refreshing ??= request('POST', '/api/user/refresh', { refreshMode: 'cookie' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

/** { status, ok, body, error }: never throws. A 401 gets one refresh and one more try. */
async function api(method, path, body) {
  try {
    let res = await request(method, `/api/content${path}`, body);
    if (res.status === 401 && await refreshSession()) res = await request(method, `/api/content${path}`, body);
    const answer = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok, body: answer, error: res.ok ? null : answer?.error ?? 'Something went wrong. Please try again.' };
  } catch {
    return { status: 0, ok: false, body: null, error: OFFLINE };
  }
}

/** A picture of the item; a property pack has none, and shows how many cards it holds. */
function thumbnailOf(item, className) {
  if (isPack(item)) return el('span', { className: `${className} pack`, textContent: cardsText(item.entries) });
  const img = el('img', { className, loading: 'lazy' });
  setThumbnail(img, item);
  img.alt = ''; // the title is next to it
  return img;
}

/** A thumbnail. Its request can't refresh an expired sign-in by itself, so it gets a second try. */
function setThumbnail(img, item) {
  const url = `/api/content/${item.id}/thumbnail`;
  img.onerror = async () => {
    img.onerror = null;
    if (await refreshSession()) img.src = `${url}?again`;
  };
  img.src = url;
  img.alt = item.title ?? 'An image without a title yet';
}

// ── Start and tabs ────────────────────────────────────────────────────────────

let options = null; // GET /api/content/options

function stop(title, text, link, href) {
  $('loading').hidden = true;
  $('view-content').hidden = true;
  $('view-stop').hidden = false;
  $('stop-title').textContent = title;
  $('stop-text').textContent = text;
  $('stop-link').textContent = link;
  $('stop-link').href = href;
}

/** Reads what this account may do; false when the page can't go on (and says why). */
async function loadOptions() {
  const res = await api('GET', '/options');
  if (res.ok) { options = res.body; return true; }
  if (res.status === 401) stop('Sign in first', 'Shared content is for people with an account on this server.', 'Sign in', '/profile?next=content');
  else if (res.body?.code === 'not_trusted') stop('Not open to you yet', res.error, 'Your account', '/profile');
  else stop('Shared content is not available', res.error, 'Try again', '/content');
  return false;
}

async function route() {
  const [name, value] = location.hash.slice(1).split('=');
  const tab = ['mine', 'upload', 'edit'].includes(name) ? name : 'browse';
  for (const link of document.querySelectorAll('.tabs a')) {
    const current = link.hash === `#${tab === 'edit' ? 'mine' : tab}`;
    if (current) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  $('tab-list').hidden = tab !== 'browse' && tab !== 'mine';
  $('tab-form').hidden = !$('tab-list').hidden;
  if ($('item-dialog').open) $('item-dialog').close();
  if (tab === 'upload') openForm(null);
  else if (tab === 'edit') await openEdit(value);
  else {
    list = { mine: tab === 'mine', page: 1 };
    await loadList();
  }
}

/** Goes to a tab (again, if it's the open one), with a message at the top. */
function go(hash, text = '', kind = 'ok') {
  notice = [text, kind];
  if (location.hash === hash) onHash(); else location.hash = hash;
}
let notice = ['', 'ok'];
function onHash() {
  say($('page-msg'), ...notice);
  notice = ['', 'ok'];
  route();
}

// ── Lists ─────────────────────────────────────────────────────────────────────

let list = { mine: false, page: 1 };
let listRequest = 0;

function statusText(item) {
  if (item.status === 'published' && item.link?.state === 'changed') return "Not in the list: the file behind the link isn't the one you shared any more. Put that one back, or use the new file.";
  if (item.status === 'published' && item.link?.state === 'unreachable') return "The file behind the link can't be reached. After three days it leaves the list, until the file is back.";
  if (item.status === 'draft') return 'Not shared yet: its details are missing. Unfinished uploads are removed after a day.';
  if (item.status === 'pending') return 'Waiting for an administrator to look at it. Until then only you see it.';
  if (item.status === 'hidden') return `Hidden from others. ${item.statusReason ?? 'An administrator decided this.'}`;
  return '';
}
const STATUS_BADGES = { draft: 'Unfinished', pending: 'Waiting', hidden: 'Hidden' };
const LINK_BADGES = { unreachable: 'Not reachable', changed: 'File changed' };

async function loadList() {
  const mine = ++listRequest;
  const form = $('search-form');
  const query = new URLSearchParams({ page: list.page });
  const q = form.elements.q.value.trim();
  if (q) query.set('q', q);
  if (form.elements.type.value) query.set('type', form.elements.type.value);
  if (list.mine) query.set('mine', 'true');
  showSpace();

  const res = await api('GET', `/?${query}`);
  if (mine !== listRequest) return; // another list was asked for meanwhile
  if (!res.ok) {
    $('cards').replaceChildren();
    $('pager').hidden = true;
    say($('list-note'), res.error);
    return;
  }
  const { data, page, total, pageSize } = res.body;
  if (!data.length && page > 1) { list.page = Math.max(1, Math.ceil(total / pageSize)); await loadList(); return; }
  $('list-note').className = 'hint';
  $('list-note').textContent = total ? `${total} ${total === 1 ? 'item' : 'items'}` : emptyText(!!q || !!form.elements.type.value);
  $('cards').replaceChildren(...data.map(card));
  const pages = Math.ceil(total / pageSize);
  $('pager').hidden = pages <= 1;
  $('page-label').textContent = `Page ${page} of ${pages}`;
  $('prev').disabled = page <= 1;
  $('next').disabled = page >= pages;
}

function emptyText(searching) {
  if (searching) return 'Nothing found. Try other words or another type.';
  if (list.mine) return "You haven't uploaded anything yet.";
  return options.mayUpload ? 'Nothing is shared here yet. Be the first: open Upload.' : 'Nothing is shared here yet.';
}

function showSpace() {
  const parts = [
    options.quotaBytes && `You use ${size(options.usedBytes)} of your ${size(options.quotaBytes)}.`,
    options.links && (options.maxLinks ? `${options.links} of ${options.maxLinks} links.` : `${options.links} links.`),
  ].filter(Boolean);
  $('space').textContent = parts.join(' ');
  $('space').hidden = !list.mine || !parts.length;
}

function card(item) {
  const badge = STATUS_BADGES[item.status] ?? LINK_BADGES[item.link?.state];
  const open = el('button', { type: 'button', className: 'card__open' },
    thumbnailOf(item, 'card__image'),
    el('span', { className: 'card__text' },
      el('span', { className: 'card__title', textContent: item.title ?? 'Untitled' }),
      el('span', { className: 'card__meta', textContent: [TYPE_NAMES[item.type], item.author ?? item.owner.name].filter(Boolean).join(' · ') }),
      badge ? el('span', { className: 'badge', textContent: badge }) : null));
  open.addEventListener('click', () => {
    if (item.status === 'draft') location.hash = `#edit=${item.id}`; else openItem(item);
  });
  return el('li', { className: 'card' }, open);
}

$('search-form').addEventListener('submit', (e) => { e.preventDefault(); list.page = 1; loadList(); });
$('search-form').elements.type.addEventListener('change', () => { list.page = 1; loadList(); });
function turnPage(by) {
  list.page += by;
  loadList().then(() => $('search-form').scrollIntoView());
}
$('prev').addEventListener('click', () => turnPage(-1));
$('next').addEventListener('click', () => turnPage(1));

// ── One item ──────────────────────────────────────────────────────────────────

let shown = null;
const licenceName = (key) => options.licences.find((l) => l.key === key)?.name ?? key;
const outside = (href, text) => el('a', { href, textContent: text, target: '_blank', rel: 'noopener nofollow' });

function openItem(item) {
  shown = item;
  $('item-image').hidden = isPack(item);
  if (isPack(item)) showEntries(item); else setThumbnail($('item-image'), item);
  $('item-entries').hidden = !isPack(item);
  $('item-title').textContent = item.title;
  $('item-description').textContent = item.description ?? '';
  $('item-status').textContent = statusText(item);
  $('item-status').hidden = !$('item-status').textContent;
  say($('item-msg'), '');
  $('report-form').hidden = true;
  $('item-tags').replaceChildren(...item.tags.map((tag) => {
    const button = el('button', { type: 'button', textContent: tag, title: `Search for “${tag}”` });
    button.addEventListener('click', () => {
      $('search-form').elements.q.value = tag;
      $('search-form').elements.type.value = '';
      go('#browse');
    });
    return el('li', {}, button);
  }));
  const facts = [
    ['Type', TYPE_NAMES[item.type]],
    ['Author', item.author],
    ['Licence', LICENCE_LINKS[item.licence] ? outside(LICENCE_LINKS[item.licence], licenceName(item.licence)) : licenceName(item.licence)],
    ['Source', item.sourceUrl ? outside(item.sourceUrl, new URL(item.sourceUrl).hostname) : null],
    ['For template', item.template],
    ['Size', isPack(item) ? `${cardsText(item.entries)}, ${size(item.size)}` : `${item.width} × ${item.height}, ${item.format.toUpperCase()}, ${size(item.size)}`],
    ['File on', item.link ? new URL(item.link.url).hostname : null],
    ['Shared by', item.owner.name],
  ].filter(([, value]) => value);
  $('item-facts').replaceChildren(...facts.flatMap(([name, value]) => [el('dt', { textContent: name }), el('dd', {}, value)]));
  // Only its owner and administrators get an item's status, and only they may change it.
  $('item-edit').hidden = $('item-delete').hidden = !item.status;
  $('item-delete').disabled = false;
  $('item-relink').hidden = !item.status || !item.link || !options.mayUpload;
  $('item-relink').disabled = false;
  $('item-relink').textContent = item.link?.state === 'changed' ? 'Use the new file' : 'Check the link';
  $('item-open').textContent = isPack(item) ? 'Open the file' : 'Full size';
  $('item-report').hidden = !!item.status;
  $('item-open').href = `/api/content/${item.id}/file`;
  $('item-dialog').showModal();
  $('item-dialog').scrollTop = 0;
  $('item-close').focus();
}

$('item-close').addEventListener('click', () => $('item-dialog').close());
// A click next to the dialog closes it.
$('item-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('item-edit').addEventListener('click', () => { location.hash = `#edit=${shown.id}`; });

/** A pack's cards by name, each opening to its values. */
async function showEntries(item) {
  $('item-entries').replaceChildren(el('p', { className: 'hint', textContent: 'Loading…' }));
  const res = await api('GET', `/${item.id}/file`);
  if (shown !== item) return;
  $('item-entries').replaceChildren(...(res.ok
    ? res.body.entries.map((entry) => el('details', {},
      el('summary', { textContent: entry.name }),
      el('dl', { className: 'facts' }, ...Object.entries(entry.properties)
        .flatMap(([name, value]) => [el('dt', { textContent: name }), el('dd', { textContent: value })]))))
    : [el('p', { className: 'msg err', textContent: res.error })]));
}

$('item-relink').addEventListener('click', async () => {
  const item = shown;
  $('item-relink').disabled = true;
  say($('item-msg'), 'Fetching the file…', 'ok');
  const res = await api('POST', `/${item.id}/relink`, {});
  $('item-relink').disabled = false;
  if (shown !== item) return;
  if (!res.ok) { say($('item-msg'), res.error); return; }
  const changed = res.body.sha256 !== item.sha256;
  const text = !changed ? 'The file is there, and the one you shared.'
    : res.body.status === 'pending' ? 'The new file is taken. Others see it once an administrator has looked at it.' : 'The new file is taken.';
  go('#mine', text);
});

$('item-delete').addEventListener('click', async () => {
  const error = await removeItem(shown, $('item-delete'));
  if (error) say($('item-msg'), error);
});

$('item-report').addEventListener('click', () => {
  $('report-form').reset();
  say($('item-msg'), '');
  $('report-form').hidden = false;
  $('item-report').hidden = true;
  $('report-form').elements.reason.focus();
});
$('report-cancel').addEventListener('click', () => {
  $('report-form').hidden = true;
  $('item-report').hidden = false;
  say($('item-msg'), '');
});
$('report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const item = shown;
  const { reason, text } = $('report-form').elements;
  if (reason.value === 'other' && !text.value.trim()) { say($('item-msg'), "Say what's wrong with it."); return; }
  $('report-send').disabled = true;
  const res = await api('POST', `/${item.id}/report`, { reason: reason.value, text: text.value.trim() });
  $('report-send').disabled = false;
  if (shown !== item) return; // another one was opened meanwhile
  if (res.ok) $('report-form').hidden = true;
  say($('item-msg'), res.ok ? 'Thank you. An administrator will look at it.' : res.error, res.ok ? 'ok' : 'err');
});

/** Asks, then deletes. Returns what went wrong, or null. */
async function removeItem(item, button) {
  if (!confirm(`Delete “${item.title ?? 'this upload'}”? Games that already added it keep their copy.`)) return null;
  button.disabled = true;
  const res = await api('DELETE', `/${item.id}`);
  button.disabled = false;
  if (!res.ok && res.status !== 404) return res.error; // 404: already gone, as asked
  if (!await loadOptions()) return null;
  go(location.hash.startsWith('#edit') ? '#mine' : location.hash || '#browse', 'Deleted.');
  return null;
}

// ── Preparing a picture ───────────────────────────────────────────────────────

class PictureError extends Error {}

const toBlob = (canvas, type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));

/** Phones limit how big a canvas may be, and one over it just stays empty: a dot tells. */
function canvasWorks(context) {
  context.fillRect(0, 0, 1, 1);
  const works = context.getImageData(0, 0, 1, 1).data[3] === 255;
  context.clearRect(0, 0, 1, 1);
  return works;
}

/** Whether a file is an animated PNG or WebP. By its chunks: a title may have those letters too. */
async function isAnimated(file) {
  const read = async (start, length) => new DataView(await file.slice(start, start + length).arrayBuffer());
  const text = (view, at) => (view.byteLength < at + 4 ? '' : String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i))));
  const head = await read(0, 21);
  if (text(head, 0) === 'RIFF' && text(head, 8) === 'WEBP') return text(head, 12) === 'VP8X' && head.byteLength > 20 && (head.getUint8(20) & 2) !== 0;
  if (text(head, 0) !== '\x89PNG') return false;
  for (let at = 8; ;) { // acTL comes before the picture itself
    const chunk = await read(at, 8);
    const type = text(chunk, 4);
    if (type === 'acTL') return true;
    if (!type || type === 'IDAT') return false;
    at += 12 + chunk.getUint32(0);
  }
}

/**
 * { blob, width, height, shrunk }: what to upload for a chosen file. A small one goes as it
 * is (the server drops its metadata); a bigger one becomes a WebP of at most 8192 px a side.
 */
async function preparePicture(file, maxBytes) {
  if (file.type === 'image/gif' || await isAnimated(file)) throw new PictureError("Animated images can't be shared. Choose a still picture.");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError("Your browser can't open this file as a picture. Choose a PNG, JPEG or WebP image.");
  }
  try {
    const { width, height } = bitmap;
    const original = { blob: file, width, height, shrunk: false };
    const sendable = SENDABLE.includes(file.type) && Math.max(width, height) <= MAX_SIDE;
    if (sendable && file.size <= Math.min(SMALL_ENOUGH, maxBytes)) return original;

    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const canvas = el('canvas', { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    const context = canvas.getContext('2d');
    let blob = null;
    if (context && canvasWorks(context)) {
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await toBlob(canvas, 'image/webp');
      // Safari can't write WebP and gives a PNG, much too big for a photo.
      if (blob && blob.type !== 'image/webp' && file.type === 'image/jpeg') blob = await toBlob(canvas, 'image/jpeg');
    }
    const made = blob && { blob, width: canvas.width, height: canvas.height, shrunk: true };
    canvas.width = canvas.height = 0; // frees its memory now
    const best = sendable && (!made || made.blob.size >= file.size) ? original : made;
    if (!best) throw new PictureError(`This picture is too big for your browser to shrink. Save it with at most ${MAX_SIDE} pixels a side and try again.`);
    if (best.blob.size > maxBytes) throw new PictureError(`The image is ${size(best.blob.size)}, and at most ${size(maxBytes)} can be uploaded. Save it smaller, or as WebP or JPEG.`);
    return best;
  } finally {
    bitmap.close();
  }
}

// ── Uploading and editing ─────────────────────────────────────────────────────

const form = $('item-form');
const formMsg = form.querySelector('.msg');
let editing = null;  // the item whose details are open: an existing one, or the draft just uploaded
let picture = null;  // preparePicture's or readPack's result, not uploaded yet
let picking = 0;
let previewUrl = null;
let sending = false;

function setPreview(blob) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = blob ? URL.createObjectURL(blob) : null;
  $('preview').onerror = null;
  if (previewUrl) $('preview').src = previewUrl;
  $('preview').hidden = !previewUrl;
}

/** Fills the form: empty for a new image, or with an item's details. */
function openForm(item) {
  if (sending) return; // the upload that's running owns the form
  editing = item;
  picture = null;
  picking++;
  form.reset();
  setPreview(null);
  say(formMsg, '');
  $('file-note').textContent = `PNG, JPEG or WebP; bigger pictures are shrunk to at most ${MAX_SIDE} pixels a side. Or a property pack (.json) made in the app.`;
  $('drop-label').textContent = CHOOSE;
  $('link-field').hidden = !!item && !item.link;
  $('link-label').textContent = item ? 'Link to the picture' : 'Or a link to a picture elsewhere';
  form.elements.link.value = item?.link?.url ?? '';
  setPackMode(!!item && isPack(item));
  const draft = item?.status === 'draft';
  $('form-title').textContent = !item ? 'Share a file' : draft ? 'Finish sharing' : 'Edit the details';
  $('save').textContent = !item || draft ? 'Share' : 'Save';
  $('drop').hidden = !!item;
  $('cancel').hidden = !item;
  $('may-share').hidden = !!item && !draft;
  $('no-upload').hidden = !!item || options.mayUpload;
  $('no-upload').textContent = options.reason ?? '';
  form.hidden = !item && !options.mayUpload;
  if (item) {
    if (!isPack(item)) {
      setThumbnail($('preview'), item);
      $('preview').hidden = false;
    }
    for (const name of ['title', 'licence', 'author', 'sourceUrl', 'description']) form.elements[name].value = item[name] ?? '';
    form.elements.type.value = item.type ?? 'map';
    form.elements.tags.value = item.tags.join(', ');
  }
  showLicence();
}

/** A pack is only ever a pack, and a picture never one. */
function setPackMode(on) {
  const { type } = form.elements;
  for (const option of type.options) option.hidden = option.disabled = (option.value === PACK) !== on;
  if ((type.value === PACK) !== on) type.value = on ? PACK : 'map';
}

async function openEdit(id) {
  form.hidden = true;
  $('no-upload').hidden = true;
  const hash = location.hash;
  const res = await api('GET', `/${encodeURIComponent(id ?? '')}`);
  if (location.hash !== hash) return;
  if (!res.ok || !res.body.status) go('#mine', res.error ?? "You can't change this one.", 'err');
  else openForm(res.body);
}

function showLicence() {
  const key = form.elements.licence.value;
  $('licence-note').textContent = LICENCE_NOTES[key] ?? '';
  $('author-label').textContent = options.licences.find((l) => l.key === key)?.needsAuthor ? 'Author (required by this licence)' : 'Author (optional)';
}
form.elements.licence.addEventListener('change', showLicence);
// A link takes the place of a chosen file.
form.elements.link.addEventListener('input', () => {
  if (editing || !form.elements.link.value) return;
  picking++;
  picture = null;
  setPreview(null);
  setPackMode(false);
  $('drop-label').textContent = CHOOSE;
  $('file-note').textContent = '';
});

const CHOOSE = 'Choose a file, or drop it here';

/** A property pack's file; the server checks it closely. */
async function readPack(file) {
  let pack = null;
  try { pack = JSON.parse(await file.text()); } catch { /* said below */ }
  if (pack?.format !== 'nordvik-property-pack' || !Array.isArray(pack.entries)) throw new PictureError("This file isn't a property pack. Make one in the app: right-click a folder of cards.");
  return { blob: new Blob([file], { type: 'application/octet-stream' }), pack };
}

async function pick(file) {
  if (!file || sending) return;
  const turn = ++picking;
  picture = null;
  setPreview(null);
  say(formMsg, '');
  $('drop-label').textContent = file.name;
  $('file-note').textContent = 'Preparing it…';
  form.elements.link.value = '';
  const json = /\.json$/i.test(file.name) || file.type === 'application/json';
  try {
    const result = json ? await readPack(file) : await preparePicture(file, options.maxFileBytes);
    if (turn !== picking) return; // another file was chosen meanwhile
    picture = result;
    setPackMode(json);
    if (!json) setPreview(result.blob);
    $('file-note').textContent = json ? `${cardsText(result.pack.entries.length)} for the template “${result.pack.template}”, ${size(file.size)}. Click to choose another one.` : `${result.width} × ${result.height}, ${size(result.blob.size)}${result.shrunk ? ` (was ${size(file.size)})` : ''}. Click to choose another one.`;
    const { title } = form.elements;
    if (!title.value) title.value = file.name.replace(/(\.pack)?\.[^.]*$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 100);
  } catch (error) {
    if (turn !== picking) return;
    $('drop-label').textContent = CHOOSE;
    $('file-note').textContent = '';
    say(formMsg, error instanceof PictureError ? error.message : 'This picture could not be prepared. Try another one.');
  }
}
$('file').addEventListener('change', (e) => {
  pick(e.target.files[0]);
  e.target.value = ''; // so choosing the same file again counts
});
for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  $('drop').addEventListener(type, (e) => {
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragenter' || type === 'dragover');
    if (type === 'drop') pick(e.dataTransfer.files[0]);
  });
}

/** Sends the picture, showing how far it is (fetch can't). Resolves like api(). */
function sendPicture(blob) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/content');
    xhr.setRequestHeader('Content-Type', blob.type);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) $('progress').value = e.loaded / e.total; };
    xhr.onload = () => {
      const ok = xhr.status === 201;
      resolve({ ok, body: xhr.response, error: ok ? null : xhr.response?.error ?? 'The upload failed. Please try again.' });
    };
    xhr.onerror = () => resolve({ ok: false, body: null, error: OFFLINE });
    xhr.send(blob);
  });
}

/** What's wrong with the form, or null: said before a big file is sent for nothing. */
function formProblem(details) {
  const link = form.elements.link.value.trim();
  if (!editing && !picture && !link) return 'Choose a file, or give a link to one.';
  if ((editing?.link || (!editing && !picture)) && !/^https:\/\/\S+$/i.test(link)) return 'The link must be an https:// address.';
  if (!details.title) return 'Give it a title.';
  if (!details.licence) return 'Choose a licence.';
  if (!details.author && options.licences.find((l) => l.key === details.licence)?.needsAuthor) return 'This licence asks to name the author: fill in who made it.';
  if (details.sourceUrl && !/^https:\/\/\S+$/i.test(details.sourceUrl)) return 'The source link must be an https:// address.';
  if (details.tags.length > 10) return 'At most 10 tags.';
  if (details.tags.some((t) => t.length > 30)) return 'A tag can be at most 30 characters.';
  if ((!editing || editing.status === 'draft') && !details.mayShare) return 'Confirm that you may share this.';
  return null;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending) return;
  const text = (name) => form.elements[name].value.trim();
  const details = {
    title: text('title'),
    type: form.elements.type.value,
    licence: form.elements.licence.value,
    author: text('author'),
    sourceUrl: text('sourceUrl'),
    description: text('description'),
    tags: text('tags').split(',').map((t) => t.trim()).filter(Boolean),
    mayShare: form.elements.mayShare.checked,
  };
  const problem = formProblem(details);
  say(formMsg, problem ?? '');
  if (problem) return;

  sending = true;
  $('save').disabled = true;
  try {
    const wasNew = !editing || editing.status === 'draft';
    if (!editing) {
      if (!await loadOptions()) return; // also renews the sign-in, which the upload itself can't
      $('progress').value = 0;
      $('progress').hidden = false;
      if (!picture) say(formMsg, 'Fetching the file from its address…', 'ok');
      const sent = picture ? await sendPicture(picture.blob) : await api('POST', '/link', { url: text('link') });
      $('progress').hidden = true;
      say(formMsg, '');
      if (!sent.ok) { say(formMsg, sent.error); return; }
      // Uploaded: if its details are refused now, trying again sends only them.
      editing = sent.body;
      $('drop').hidden = true;
      $('link-field').hidden = !editing.link;
      form.elements.link.value = editing.link?.url ?? '';
    } else if (editing.link && text('link') !== editing.link.url) {
      say(formMsg, 'Fetching the file from its new address…', 'ok');
      const moved = await api('POST', `/${editing.id}/relink`, { url: text('link') });
      say(formMsg, '');
      if (!moved.ok) { say(formMsg, moved.error); return; }
      editing = moved.body;
    }
    const saved = await api('POST', `/${editing.id}/update`, details);
    if (!saved.ok) { say(formMsg, saved.error); return; }
    if (!await loadOptions()) return;
    const message = !wasNew ? 'Saved.'
      : saved.body.status === 'pending' ? `“${saved.body.title}” is uploaded. Others see it once an administrator has looked at it.`
        : `“${saved.body.title}” is shared.`;
    sending = false;
    $('search-form').reset(); // so it's in the list whatever was searched before
    go('#mine', message);
  } finally {
    sending = false;
    $('save').disabled = false;
    $('progress').hidden = true;
  }
});

window.addEventListener('beforeunload', (e) => { if (sending) e.preventDefault(); });

(async () => {
  if (!await loadOptions()) return;
  form.elements.licence.append(...options.licences.map((l) => el('option', { value: l.key, textContent: l.name })));
  $('report-form').elements.reason.append(...options.reportReasons.map((r) => el('option', { value: r.key, textContent: r.name })));
  $('loading').hidden = true;
  $('view-content').hidden = false;
  window.addEventListener('hashchange', onHash);
  route();
})();
