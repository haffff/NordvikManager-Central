'use strict';

const EVENTS = require('../signaling/events');
const logger = require('../logger');

const MAX_PLAYERS_PER_SESSION = 50;
const ICE_RATE_LIMIT_WINDOW_MS = 60000;
const ICE_RATE_LIMIT_MAX = 100;
const GM_PING_TIMEOUT_MS = 3000;
// Number of consecutive ping timeouts before the GM is considered dead and evicted.
// A single slow ACK (GC pause, scheduler delay) will not break an active session.
const GM_PING_MAX_STRIKES = 3;

// socketId → { userId, username, isAdmin, sessionId, role: 'gm'|'player', traceId }
const peers = new Map();

// sessionId → socketId (only one GM per session)
const gmSockets = new Map();

// sessionId → protocol version announced by the session's GM backend
const gmProtocols = new Map();

// sessionId → number of consecutive ping timeouts (reset on any successful ping)
const gmPingStrikes = new Map();

// sessionId → when its GM socket went away (Date.now()), until it comes back: a GM server
// that dropped for a moment reconnects, and its game is still in use meanwhile.
const gmLeftAt = new Map();
const GM_RECONNECT_GRACE_MS = 5 * 60 * 1000;

// `${fromSocketId}:${toSocketId}` → { count, windowStart }
const iceRateLimits = new Map();

// Socket.io server instance, set after startup
let _io = null;

function setIo(io) {
  _io = io;
}

function addPeer(socketId, { userId, username, isAdmin, sessionId, role, traceId = null }) {
  peers.set(socketId, { userId, username, isAdmin, sessionId, role, traceId });
}

function removePeer(socketId) {
  const peer = peers.get(socketId);
  if (peer) {
    if (peer.role === 'gm' && gmSockets.get(peer.sessionId) === socketId) {
      gmSockets.delete(peer.sessionId);
      gmProtocols.delete(peer.sessionId);
      gmPingStrikes.delete(peer.sessionId);
      gmLeftAt.set(peer.sessionId, Date.now());
    }
  }
  peers.delete(socketId);

  // Clean up ICE rate limit entries for this socket
  for (const key of iceRateLimits.keys()) {
    if (key.startsWith(socketId + ':') || key.endsWith(':' + socketId)) {
      iceRateLimits.delete(key);
    }
  }
}

/**
 * Drops a peer the server gave up on: the rest of its session hears PEER_LEFT (players
 * then look for the GM's next connection), then its socket is closed. Its own disconnect
 * handler finds no peer left, so PEER_LEFT goes out once. `error`, when given, is sent
 * to the socket as AUTH_ERROR first — the reason it should not just reconnect.
 */
function evictPeer(socketId, { error } = {}) {
  const peer = peers.get(socketId);
  if (peer) {
    _io?.to(`session:${peer.sessionId}`).emit(EVENTS.PEER_LEFT, { peerId: socketId, username: peer.username });
    removePeer(socketId);
  }
  const socket = _io?.sockets?.sockets?.get(socketId);
  if (socket) {
    if (error) socket.emit(EVENTS.AUTH_ERROR, { error });
    socket.disconnect(true);
  }
}

/**
 * Evicts every peer `predicate(peer)` picks (e.g. all sockets of a deleted user, and those
 * of the sessions that went with them). Returns how many were evicted.
 */
function evictWhere(predicate, { error } = {}) {
  const doomed = [];
  for (const [socketId, peer] of peers.entries()) {
    if (predicate(peer)) doomed.push(socketId);
  }
  for (const socketId of doomed) evictPeer(socketId, { error });
  return doomed.length;
}

function getPeer(socketId) {
  return peers.get(socketId) || null;
}

function registerGm(sessionId, socketId, protocol) {
  gmSockets.set(sessionId, socketId);
  gmProtocols.set(sessionId, protocol);
  gmLeftAt.delete(sessionId);
}

/**
 * Whether the session's game is in use: its GM is connected, or left less than
 * GM_RECONNECT_GRACE_MS ago and may be reconnecting (a network blip, ping timeouts).
 */
function isGameInUse(sessionId, now = Date.now()) {
  if (gmSockets.has(sessionId)) return true;
  const left = gmLeftAt.get(sessionId);
  if (left === undefined) return false;
  if (now - left < GM_RECONNECT_GRACE_MS) return true;
  gmLeftAt.delete(sessionId);
  return false;
}

function getGmProtocol(sessionId) {
  return gmProtocols.get(sessionId) ?? null;
}

function getGmSocket(sessionId) {
  return gmSockets.get(sessionId) || null;
}

/** Ids of the sessions that have a GM connected right now. */
function getGmSessionIds() {
  return Array.from(gmSockets.keys());
}

function isGmAlreadyConnected(sessionId) {
  return gmSockets.has(sessionId);
}

function getSessionPeerCount(sessionId) {
  let count = 0;
  for (const peer of peers.values()) {
    if (peer.sessionId === sessionId) count++;
  }
  return count;
}

function isSessionFull(sessionId) {
  return getSessionPeerCount(sessionId) >= MAX_PLAYERS_PER_SESSION;
}

function inSameSession(socketIdA, socketIdB) {
  const a = peers.get(socketIdA);
  const b = peers.get(socketIdB);
  return a && b && a.sessionId === b.sessionId;
}

function checkIceRateLimit(fromSocketId, toSocketId) {
  const key = `${fromSocketId}:${toSocketId}`;
  const now = Date.now();
  const entry = iceRateLimits.get(key) || { count: 0, windowStart: now };

  if (now - entry.windowStart > ICE_RATE_LIMIT_WINDOW_MS) {
    entry.count = 0;
    entry.windowStart = now;
  }

  entry.count++;
  iceRateLimits.set(key, entry);

  if (entry.count > ICE_RATE_LIMIT_MAX) {
    logger.warn(`[signaling] ICE rate limit exceeded from=${fromSocketId} to=${toSocketId} count=${entry.count} limit=${ICE_RATE_LIMIT_MAX}`);
    return false;
  }
  return true;
}

function getActiveSessions() {
  const sessions = new Map();
  for (const [socketId, peer] of peers.entries()) {
    if (!sessions.has(peer.sessionId)) {
      sessions.set(peer.sessionId, { sessionId: peer.sessionId, peers: [] });
    }
    sessions.get(peer.sessionId).peers.push({
      socketId,
      userId: peer.userId,
      username: peer.username,
      role: peer.role,
    });
  }
  return Array.from(sessions.values());
}

/**
 * Sends a ping to the GM's Socket.io socket and waits for acknowledgment.
 * Cleans up stale entries if the GM is unreachable or the socket is gone.
 * The GM backend must respond to the `ping-gm` event by calling the ack callback.
 *
 * @param {string} sessionId
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>} true if GM responded, false if unreachable/timed out
 */
async function pingGmSocket(sessionId, timeoutMs = GM_PING_TIMEOUT_MS) {
  const gmSocketId = gmSockets.get(sessionId);
  if (!gmSocketId || !_io) return false;

  const socket = _io.sockets.sockets.get(gmSocketId);
  if (!socket || !socket.connected) {
    // Socket is already gone at the transport level — clean up immediately.
    gmSockets.delete(sessionId);
    gmProtocols.delete(sessionId);
    gmPingStrikes.delete(sessionId);
    return false;
  }

  return new Promise((resolve) => {
    socket.timeout(timeoutMs).emit(EVENTS.PING_GM, (err) => {
      if (err) {
        // ACK timed out. Increment the strike counter and only evict once we
        // hit GM_PING_MAX_STRIKES consecutive failures. A single slow response
        // (GC pause, scheduler jitter) must not destroy an active session.
        const strikes = (gmPingStrikes.get(sessionId) || 0) + 1;

        if (strikes >= GM_PING_MAX_STRIKES) {
          // Consistently unresponsive — evict it and force-disconnect so the GM
          // backend's OnDisconnected fires and triggers its reconnect.
          logger.warn(`[signaling] GM evicted sessionId=${sessionId} reason="consecutive ping timeouts (${GM_PING_MAX_STRIKES})" socketId=${gmSocketId}`);
          evictPeer(gmSocketId);
        } else {
          gmPingStrikes.set(sessionId, strikes);
          logger.warn(`[signaling] GM ping timeout sessionId=${sessionId} strikes=${strikes}/${GM_PING_MAX_STRIKES} socketId=${gmSocketId}`);
        }

        resolve(false);
      } else {
        gmPingStrikes.delete(sessionId);
        logger.debug(`[signaling] GM ping ok sessionId=${sessionId} socketId=${gmSocketId}`);
        resolve(true);
      }
    });
  });
}

module.exports = {
  setIo,
  addPeer,
  removePeer,
  evictPeer,
  evictWhere,
  getPeer,
  registerGm,
  getGmSocket,
  getGmSessionIds,
  getGmProtocol,
  isGmAlreadyConnected,
  isGameInUse,
  isSessionFull,
  inSameSession,
  checkIceRateLimit,
  getActiveSessions,
  pingGmSocket,
};
