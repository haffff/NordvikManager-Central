'use strict';

const { createHash } = require('crypto');
const content = require('./contentService');
const { imageType } = require('./imageFile');
const { createFileFetcher, RemoteFileError } = require('./remoteFile');
const logger = require('../../logger');

// Shared files that stay elsewhere (Dropbox, someone's own server). Central has their
// SHA-256 from when they were shared: GM servers compare what they download with it, so a
// file swapped later never reaches a game. The looks here only keep the list tidy.

const RUN_MS = 20 * 60000; // then the rest waits for the next hour

/**
 * Downloads an item's file and compares it: { state, data }, with the bytes when it's ok.
 * Remembers the state.
 */
async function compare(item, fetchFile) {
  let file;
  let state;
  try {
    file = await fetchFile(item.external_url, { maxBytes: item.size });
    const same = createHash('sha256').update(file.data).digest('hex') === item.sha256;
    // Something that is no picture at all is a page of the host (sign in, not found).
    state = same ? 'ok' : imageType(file.data) ? 'changed' : 'unreachable';
  } catch (error) {
    if (!(error instanceof RemoteFileError)) throw error;
    // Bigger than the shared file: another one, unless it's such a page.
    state = error.code === 'too_big' && !(await isPage(item, fetchFile)) ? 'changed' : 'unreachable';
  }
  content.setLinkState(item, state, { compared: true, tag: state === 'ok' ? file.tag : null });
  return { state, data: state === 'ok' ? file.data : null };
}

const isHtml = (head) => /^text\/html/i.test(head.type);
const isPage = (item, fetchFile) => fetchFile(item.external_url, { headersOnly: true }).then(isHtml, () => true);

/**
 * The daily look: is it there, with the same size? That needs only the headers. The bytes
 * are compared when they don't fit, or weekly unless the host says it's the same version.
 */
async function check(item, fetchFile) {
  if (item.link_state === 'ok') {
    let head;
    try {
      head = await fetchFile(item.external_url, { headersOnly: true });
    } catch (error) {
      if (!(error instanceof RemoteFileError)) throw error;
      content.setLinkState(item, 'unreachable');
      return 'unreachable';
    }
    const fits = !isHtml(head) && (head.size === null || head.size === item.size);
    const sameVersion = head.tag !== null && head.tag === item.link_tag;
    if (fits && (sameVersion || !item.compare_due)) {
      content.setLinkState(item, 'ok');
      return 'ok';
    }
  }
  return (await compare(item, fetchFile)).state;
}

let running = false;
/** Looks at the links that are due, one after another. */
async function checkLinks(fetchFile = createFileFetcher()) {
  if (running) return null;
  running = true;
  const found = { ok: 0, unreachable: 0, changed: 0 };
  try {
    const until = Date.now() + RUN_MS;
    for (const item of content.linksToCheck()) {
      if (Date.now() > until) break;
      const state = await check(item, fetchFile);
      found[state]++;
      if (state !== item.link_state) logger.info(`[content] the link of ${item.id} is ${state} (was ${item.link_state})`);
    }
  } finally {
    running = false;
  }
  return found;
}

module.exports = { compare, checkLinks };
