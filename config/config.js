'use strict';

const path = require('path');
const { parseTrustProxy } = require('./trustProxy');

require('dotenv').config();

const required = ['JWT_SECRET', 'REFRESH_TOKEN_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

/** One of `values`; anything else stops the start, rather than guessing what was meant. */
function oneOf(key, values, fallback) {
  const value = process.env[key]?.trim().toLowerCase() || fallback;
  if (!values.includes(value)) throw new Error(`${key} is "${value}": it must be one of ${values.join(', ')}.`);
  return value;
}

/** A number of 0 or more, with 0 as "no limit" where the setting says so. */
function amount(key, fallback) {
  const value = Number(process.env[key]?.trim() || fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${key} must be a number, 0 or more.`);
  return value;
}

/** The bucket for shared content; null unless CONTENT_STORAGE is s3, and then complete. */
function s3Settings() {
  if (contentStorage !== 's3') return null;
  const [endpoint, bucket, keyId, secret] = ['CONTENT_S3_ENDPOINT', 'CONTENT_S3_BUCKET', 'CONTENT_S3_KEY_ID', 'CONTENT_S3_SECRET'].map((key) => {
    const value = process.env[key]?.trim();
    if (!value) throw new Error(`CONTENT_STORAGE is s3, but ${key} is missing.`);
    return value;
  });
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search) {
    throw new Error('CONTENT_S3_ENDPOINT must be an address like https://<account>.r2.cloudflarestorage.com, without the bucket.');
  }
  const prefix = (process.env.CONTENT_S3_PREFIX || '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^[\w./-]*$/.test(prefix)) throw new Error('CONTENT_S3_PREFIX may have letters, digits and _ - . / only.');
  return Object.freeze({
    endpoint: url.origin, bucket, keyId, secret,
    region: process.env.CONTENT_S3_REGION?.trim() || 'auto',
    prefix: prefix && `${prefix}/`,
    links: oneOf('CONTENT_S3_LINKS', ['true', 'false'], 'false') === 'true',
  });
}

const contentStorage = oneOf('CONTENT_STORAGE', ['local', 's3'], 'local');
const contentUploads = oneOf('CONTENT_UPLOADS', ['off', 'permitted', 'public'], 'off');

function splitList(value) {
  return (value || '').split(',').map((s) => s.trim()).filter(Boolean);
}

const config = Object.freeze({
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',

  // Express 'trust proxy' (see config/trustProxy.js): one hop in production unless TRUST_PROXY says otherwise.
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV === 'production'),

  // Flood limits per client address (as TRUST_PROXY gives it); 0 turns one off.
  // API_RATE_LIMIT: requests to /api and /webrtc per minute.
  apiRateLimit: parseInt(process.env.API_RATE_LIMIT ?? '600', 10) || 0,
  // Open signaling (Socket.IO) connections at once, and how long one may stay without
  // authenticating.
  signalingMaxConnectionsPerIp: parseInt(process.env.SIGNALING_MAX_CONNECTIONS_PER_IP ?? '50', 10) || 0,
  signalingAuthTimeoutMs: parseInt(process.env.SIGNALING_AUTH_TIMEOUT_MS ?? '20000', 10) || 0,

  // Open registration (services/signupGuard.js). SIGNUP_CHALLENGE: registering needs a solved
  // proof-of-work puzzle (off until the clients that solve it are deployed). The puzzle's
  // size: at 100,000, measured in Chromium, a desktop solves it in about 0.3 s (0.8 s at
  // worst) and a 4x slower CPU, like a phone's, in about 3 s (4.4 s at worst); the form
  // solves it while the user types. Then how soon after it was handed out it may be
  // answered. SIGNUP_DAILY_LIMIT: accounts registered without an invite in 24 hours, 0 = no cap.
  signupChallenge: process.env.SIGNUP_CHALLENGE === 'true',
  signupChallengeMaxNumber: parseInt(process.env.SIGNUP_CHALLENGE_MAX_NUMBER ?? '100000', 10) || 100000,
  signupChallengeMinAgeMs: parseInt(process.env.SIGNUP_CHALLENGE_MIN_AGE_MS ?? '2000', 10) || 0,
  signupDailyLimit: parseInt(process.env.SIGNUP_DAILY_LIMIT ?? '200', 10) || 0,

  jwt: {
    secret: process.env.JWT_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN || '15m',
  },

  refreshToken: {
    secret: process.env.REFRESH_TOKEN_SECRET,
    expiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '7d',
  },

  dbPath: process.env.DB_PATH || './data/nordvik.db',

  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:3001')
    .split(',')
    .map((o) => o.trim()),

  allowPublicGames: process.env.ALLOW_PUBLIC_GAMES === 'true',
  // Only trusted accounts may create games and get TURN for them (services/hosting.js).
  requireTrustedGm: process.env.REQUIRE_TRUSTED_GM === 'true',
  // Games one account may have, and may add in 24 hours; 0 = no limit. Admins have none.
  maxGamesPerAccount: parseInt(process.env.MAX_GAMES_PER_ACCOUNT ?? '20', 10) || 0,
  maxNewGamesPerDay: parseInt(process.env.MAX_NEW_GAMES_PER_DAY ?? '10', 10) || 0,

  // ICE servers handed to WebRTC peers. TURN is enabled only when TURN_URLS and TURN_SECRET are both set;
  // TURN_SECRET must match coturn's static-auth-secret (see coturn/turnserver.conf).
  stunServers: splitList(process.env.STUN_SERVERS),
  turn: {
    urls: splitList(process.env.TURN_URLS),
    secret: process.env.TURN_SECRET || null,
    ttlSeconds: parseInt(process.env.TURN_TTL_SECONDS || '86400', 10),
    // Credentials keep one username per window (services/iceServers.js), so coturn's
    // user-quota holds; 0 gives a new one per request.
    windowSeconds: parseInt(process.env.TURN_WINDOW_SECONDS || '3600', 10),
    // TURN only for a request naming a session the user is in; off while older clients
    // (which name none) are about.
    requireSession: process.env.TURN_REQUIRE_SESSION === 'true',
  },

  // Lowest GM backend protocol version allowed to start a session (see services/protocol.js).
  minGmProtocol: parseInt(process.env.MIN_GM_PROTOCOL || '1', 10),

  // A game session whose GM backend hasn't connected for this many days is deleted, with its
  // members (see services/cleanupService.js). 0 keeps sessions forever.
  sessionExpiryDays: parseInt(process.env.SESSION_EXPIRY_DAYS || '90', 10),

  // Optional log level override. If not set, defaults to 'debug' in development and 'info' in production.
  logLevel: process.env.LOG_LEVEL || null,
  // The log also goes to this file (logger.js), relative to this server's folder; null = only the console.
  logFile: process.env.LOG_FILE === 'off' ? null : path.resolve(__dirname, '..', process.env.LOG_FILE || 'logs/central.log'),

  // Built docs site (docs-site/build) served at /quickstart, /user-guide, /documentation and
  // /addon-guide. On the hosting, point it at the folder the docs deploy uploads to (DOCS_FTP_DIR).
  docsDir: process.env.DOCS_DIR || path.join(__dirname, '..', 'docs-site', 'build'),

  // The addon registry (addons.json) the public addons page (/addons, via /api/addons) shows.
  addonRegistryUrl: process.env.ADDON_REGISTRY_URL
    || 'https://raw.githubusercontent.com/haffff/NordvikManager-Addons/main/addons.json',

  // GitHub repo whose releases the landing page's Download section offers (via /api/releases),
  // and an optional token for GitHub's API (raises its rate limit; replies are cached anyway).
  releasesRepo: process.env.RELEASES_REPO || 'haffff/NordvikManager',
  githubToken: process.env.GITHUB_TOKEN || null,

  // Password recovery by email (services/mailer.js, routes/user/account.js). On only when
  // SMTP_HOST, MAIL_FROM and PUBLIC_URL (the address users open this server at, for the
  // link in the mail) are all set.
  mail: Object.freeze({
    host: process.env.SMTP_HOST || null,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    // Port 465 speaks TLS from the start: on there unless SMTP_SECURE says otherwise.
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : process.env.SMTP_PORT?.trim() === '465',
    user: process.env.SMTP_USER || null,
    pass: process.env.SMTP_PASS || null,
    from: process.env.MAIL_FROM || null,
  }),
  // Confirmation mails in 24 hours, all accounts together (services/emailConfirmation.js); 0 = no cap.
  confirmMailsDailyLimit: parseInt(process.env.CONFIRM_MAILS_DAILY_LIMIT ?? '200', 10) || 0,
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, '') || null,

  // Who runs this server and how to reach them (an email or https address), shown to anyone on /terms.
  operator: Object.freeze({
    name: process.env.OPERATOR_NAME?.trim() || null,
    contact: process.env.OPERATOR_CONTACT?.trim() || null,
  }),

  // Shared content (routes/content.js, services/content/): images and property packs users offer to other GMs.
  content: Object.freeze({
    // Who may upload: nobody, accounts an admin allowed, or every trusted account.
    uploads: contentUploads,
    // Whose uploads an admin looks at before others see them: nobody's, those of accounts
    // with nothing approved yet, or all.
    review: oneOf('CONTENT_REVIEW', ['none', 'first', 'all'], contentUploads === 'public' ? 'first' : 'none'),
    // Where the files are: in a folder here (dir), or in an S3 bucket.
    storage: contentStorage,
    s3: s3Settings(),
    dir: path.resolve(__dirname, '..', process.env.CONTENT_DIR || 'data/content'),
    maxFileMb: amount('CONTENT_MAX_FILE_MB', 25) || 25,
    userMb: amount('CONTENT_USER_MB', 100),
    totalMb: amount('CONTENT_TOTAL_MB', 5000),
    // Links to files elsewhere, per account.
    userLinks: amount('CONTENT_USER_LINKS', 200),
    dailyUploads: amount('CONTENT_DAILY_UPLOADS', 30),
    // An item is hidden until an admin decides once this many people reported it; 0 = never.
    autoHide: amount('CONTENT_AUTO_HIDE_REPORTS', 3),
  }),

  // Whether registering needs an invite. Read on every call: the tests switch NO_INVITATION
  // while running.
  inviteRequired: () => process.env.NO_INVITATION !== 'true',

  // Whether "forgot password" can send its mail (SMTP and the public address configured).
  passwordRecoveryEnabled: () => !!(config.mail.host && config.mail.from && config.publicUrl),
});

module.exports = config;
