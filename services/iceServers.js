'use strict';

const crypto = require('crypto');

// Time-limited TURN credentials in coturn's "use-auth-secret" (TURN REST API) scheme:
// username = "<expiry unix seconds>:<userId>", credential = base64(HMAC-SHA1(secret, username)).
// coturn recomputes the HMAC with its static-auth-secret, so it needs no user database.
//
// With windowSeconds, the expiry is rounded up to the next multiple of it, so one user gets
// the same username for the whole window however often they ask. coturn's user-quota counts
// relays per username: with a new username per request it would never apply. The credential
// then lives between ttlSeconds and ttlSeconds + windowSeconds; ttl says how long exactly.
function createTurnCredentials({ secret, userId, ttlSeconds, windowSeconds = 0, nowMs = Date.now() }) {
  const now = Math.floor(nowMs / 1000);
  let expiry = now + ttlSeconds;
  if (windowSeconds > 0) expiry = Math.ceil(expiry / windowSeconds) * windowSeconds;
  const username = `${expiry}:${userId}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential, ttl: expiry - now };
}

// Builds an RTCIceServer[] that browsers (and the GM backend) can use as-is.
// TURN is included only when both URLs and the shared secret are configured, and withTurn
// isn't false (the caller may not use the relay: see turnAllowed).
function buildIceServers({ stunServers, turn, userId, withTurn = true, nowMs = Date.now() }) {
  const iceServers = [];
  if (stunServers.length) iceServers.push({ urls: stunServers });

  if (!withTurn || !turn.urls.length || !turn.secret) return { iceServers, ttl: null };

  const { username, credential, ttl } = createTurnCredentials({
    secret: turn.secret,
    userId,
    ttlSeconds: turn.ttlSeconds,
    windowSeconds: turn.windowSeconds,
    nowMs,
  });
  iceServers.push({ urls: turn.urls, username, credential });
  return { iceServers, ttl };
}

// Whether a user may have TURN credentials: only to reach a game they are in, so an account
// alone doesn't make the relay free for anything. With a session id: its owner (the GM, and
// the GM server, which asks with the GM's login), or a member while the session's GM server
// is connected (there is no one else to relay to). Without one (clients older than the
// check): requireSession decides. Either way the game's GM must be allowed to run games
// (mayHost, services/hosting.js); who asks without naming one is taken for a GM.
function turnAllowed({ userId, sessionId, requireSession, getSession, isMember, isGmConnected, mayHost }) {
  if (!sessionId) return !requireSession && mayHost(userId);
  const session = getSession(sessionId);
  if (!session || !mayHost(session.owner_id)) return false;
  if (session.owner_id === userId) return true;
  return isMember(sessionId, userId) && isGmConnected(sessionId);
}

module.exports = { createTurnCredentials, buildIceServers, turnAllowed };
