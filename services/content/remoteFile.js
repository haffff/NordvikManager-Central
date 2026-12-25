'use strict';

const dns = require('dns');
const https = require('https');
const net = require('net');

// Downloads a file from an address a user typed, so it must never reach anything private
// from this server: https only, public addresses only (checked on the address each
// connection is really made to, redirects included), a few redirects, a size and a time
// limit, and nothing of ours sent along.

const MAX_REDIRECTS = 3;
const IDLE_MS = 15000;
const TOTAL_MS = 60000;

/** Why a file can't be had; `code`: bad_address, unreachable or too_big. */
class RemoteFileError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const badAddress = (message) => new RemoteFileError('bad_address', message);
const unreachable = (message) => new RemoteFileError('unreachable', message);

// Not for the internet: private, local, shared, test, multicast and reserved addresses.
const NOT_PUBLIC = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) NOT_PUBLIC.addSubnet(address, bits, 'ipv4');
// Within 2000::/3: Teredo and other special uses, documentation, and 6to4, which holds an IPv4 address.
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) NOT_PUBLIC.addSubnet(address, bits, 'ipv6');
const GLOBAL_V6 = new net.BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !NOT_PUBLIC.check(address, 'ipv4');
  return family === 6 && GLOBAL_V6.check(address, 'ipv6') && !NOT_PUBLIC.check(address, 'ipv6');
}

/** Share links that open a page, as the address of the file itself. */
function directAddress(url) {
  if (/^(www\.)?dropbox\.com$/.test(url.hostname)) {
    url.searchParams.delete('raw');
    url.searchParams.set('dl', '1');
  }
  return url;
}

/** What a user typed as the address to fetch and keep. Throws RemoteFileError. */
function parseAddress(text, { protocol = 'https:' } = {}) {
  let url;
  try { url = new URL(text); } catch { throw badAddress('This is not a web address. It starts with https://'); }
  if (url.protocol !== protocol) throw badAddress('The link must start with https://');
  if (url.username || url.password) throw badAddress("The link can't hold a user name or password.");
  if (url.port && Number(url.port) < 1024 && url.port !== '443') throw badAddress("This port can't be used in a link.");
  url.hash = '';
  return directAddress(url).href;
}

/**
 * fetchFile(address, { maxBytes, headersOnly }) → { data, size, tag, type }: the file (null
 * with headersOnly, and size null when the host doesn't say it), what the host calls this
 * version of it (ETag or date) and its content type.
 * The options are for tests, whose server is a local http one.
 */
function createFileFetcher({ transport = https, protocol = 'https:', isAllowed = isPublicAddress, totalMs = TOTAL_MS } = {}) {
  const refused = () => badAddress("This address isn't on the public internet.");

  // Connects only to the addresses checked here, so a second DNS answer can't differ.
  function lookup(hostname, options, done) {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error);
      if (!addresses.length || !addresses.every((a) => isAllowed(a.address))) return done(refused());
      return options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family);
    });
  }

  function get(address, signal) {
    const url = new URL(parseAddress(address, { protocol }));
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && !isAllowed(literal)) throw refused(); // these are never looked up
    return new Promise((resolve, reject) => {
      const request = transport.get(url, {
        agent: false, lookup, signal, timeout: IDLE_MS,
        headers: { 'User-Agent': 'NordvikManager-Central', Accept: 'image/*', 'Accept-Encoding': 'identity' },
      }, (response) => resolve({ response, url }));
      request.on('timeout', () => request.destroy(unreachable('The server of this link takes too long to answer.')));
      request.on('error', reject);
    });
  }

  async function fetchFile(address, { maxBytes, headersOnly = false }) {
    const signal = AbortSignal.timeout(totalMs);
    let response;
    try {
      for (let hops = 0; ; hops++) {
        let url;
        ({ response, url } = await get(address, signal));
        response.on('error', () => {}); // destroyed below, or read by the loop, which gets it too
        if (![301, 302, 303, 307, 308].includes(response.statusCode) || !response.headers.location) break;
        response.destroy();
        if (hops === MAX_REDIRECTS) throw unreachable('This link redirects too many times.');
        try { address = new URL(response.headers.location, url).href; } catch { throw unreachable('This link redirects to an address that is not valid.'); }
      }
      if (response.statusCode !== 200) throw unreachable(`The server of this link answered ${response.statusCode} instead of the file.`);
      const announced = response.headers['content-length'];
      const answer = {
        data: null,
        size: announced === undefined ? null : Number(announced),
        tag: response.headers.etag ?? response.headers['last-modified'] ?? null,
        type: response.headers['content-type'] ?? '',
      };
      if (headersOnly) return answer;
      const tooBig = () => new RemoteFileError('too_big', 'The file behind this link is too big.');
      if (answer.size > maxBytes) throw tooBig();
      const parts = [];
      let size = 0;
      for await (const part of response) {
        size += part.length;
        if (size > maxBytes) throw tooBig();
        parts.push(part);
      }
      return { ...answer, data: Buffer.concat(parts, size), size };
    } catch (error) {
      if (error instanceof RemoteFileError) throw error;
      throw unreachable(signal.aborted ? 'The file behind this link takes too long to download.' : "The server of this link can't be reached.");
    } finally {
      response?.destroy();
    }
  }
  return fetchFile;
}

module.exports = { createFileFetcher, parseAddress, isPublicAddress, RemoteFileError };
