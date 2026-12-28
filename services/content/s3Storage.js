'use strict';

const crypto = require('crypto');
const { Readable } = require('stream');
const { AwsClient } = require('aws4fetch');
const logger = require('../../logger');
const { KEY } = require('./localStorage');

// Content files in a bucket of an S3-compatible service (Cloudflare R2, Backblaze B2, AWS,
// MinIO…): what localStorage.js offers, and link(key). The bucket must be private: who may
// see a file is decided here.

const LINK_SECONDS = 300;
const TYPES = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', json: 'application/json' };
const typeOf = (key) => TYPES[key.split('.').pop()];

/** The bucket can't be used; the message is for users, the reason is in the log. */
class StorageError extends Error {
  constructor(reason) {
    super("The file storage can't be reached right now. Please try again in a moment.");
    this.status = 503;
    this.code = 'storage';
    this.expose = true;
    this.reason = reason;
  }
}

const unescapeXml = (text) => text.replace(/&(lt|gt|quot|apos|amp|#(\d+));/g, (_, name, code) => (code ? String.fromCodePoint(code) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[name]));
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`)); return m ? unescapeXml(m[1]) : null; };

/** settings: config.content.s3 */
function createS3Storage({ endpoint, bucket, region, keyId, secret, prefix = '', links = false }, { timeoutMs = 60000, retries = 2 } = {}) {
  const client = new AwsClient({ accessKeyId: keyId, secretAccessKey: secret, region, service: 's3', retries });
  const root = `${endpoint}/${bucket}`;
  const addressOf = (key) => {
    if (!KEY.test(key)) throw new Error(`Not a content key: ${key}`);
    return `${root}/${prefix}${key}`;
  };

  function failed(what, reason) {
    logger.error(`[content] storage: ${what} failed: ${reason}`);
    return new StorageError(reason);
  }

  /** The answer, its body still to be read; null for a 404 where that's fine. The time limit is for getting an answer. */
  async function ask(what, url, options = {}, { missingIsFine = false } = {}) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error('no answer in time')), timeoutMs);
    let response;
    try {
      response = await client.fetch(url, { ...options, signal: stop.signal });
    } catch (error) {
      throw failed(what, error.cause?.message || error.message);
    } finally {
      clearTimeout(timer);
    }
    if (response.ok) return response;
    const body = await response.text().catch(() => '');
    const code = tag(body, 'Code');
    if (missingIsFine && response.status === 404 && code !== 'NoSuchBucket') return null;
    throw failed(what, [response.status, code, tag(body, 'Message')].filter(Boolean).join(' '));
  }
  const finish = (response) => response?.body?.cancel();

  return {
    async put(key, buffer) {
      // With its checksum, so a file that arrives damaged or cut short isn't stored.
      const headers = { 'Content-Type': typeOf(key), 'X-Amz-Content-Sha256': crypto.createHash('sha256').update(buffer).digest('hex') };
      await finish(await ask('storing a file', addressOf(key), { method: 'PUT', body: buffer, headers }));
    },
    async read(key) {
      const response = await ask('reading a file', addressOf(key), { headers: { 'Accept-Encoding': 'identity' } }, { missingIsFine: true });
      if (!response) return null;
      const length = response.headers.get('content-length');
      return { stream: Readable.fromWeb(response.body), size: length === null ? null : Number(length) };
    },
    async remove(key) {
      await finish(await ask('removing a file', addressOf(key), { method: 'DELETE' }, { missingIsFine: true }));
    },
    // Only files of ours: whatever else is in the bucket stays.
    async list() {
      const found = [];
      let token = null;
      do {
        const url = new URL(root);
        url.searchParams.set('list-type', '2');
        if (prefix) url.searchParams.set('prefix', prefix);
        if (token) url.searchParams.set('continuation-token', token);
        const xml = await (await ask('listing the files', url.toString())).text();
        for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const name = tag(entry, 'Key') ?? '';
          const key = name.slice(prefix.length);
          if (name.startsWith(prefix) && KEY.test(key)) found.push({ key, partial: false, modifiedAt: Date.parse(tag(entry, 'LastModified')) });
        }
        token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null;
      } while (token);
      return found;
    },
    // A put is whole or not there at all.
    async removePartial() {},
    /** An address anyone can download the file at for a few minutes; null unless CONTENT_S3_LINKS is on. */
    async link(key) {
      if (!links) return null;
      const url = new URL(addressOf(key));
      url.searchParams.set('X-Amz-Expires', String(LINK_SECONDS));
      url.searchParams.set('response-content-type', typeOf(key));
      return (await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } })).url;
    },
    /** The file's plain address, which must not work: for checkStorage. */
    openAddress: addressOf,
  };
}

module.exports = { createS3Storage, StorageError };
