# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# First-time setup
cp .env.example .env        # fill in JWT_SECRET and REFRESH_TOKEN_SECRET at minimum
npm install
npm run seed                # creates the first admin account from ADMIN_USERNAME/ADMIN_PASSWORD env vars

# Development
npm run dev                 # nodemon, restarts on file change
npm start                   # plain node, no restart

# Inspect the database directly
npx better-sqlite3 data/nordvik.db  # opens a REPL; or use any SQLite GUI

# Tests (Node's built-in runner, no extra dependencies)
npm test
```

Tests live in `test/*.test.js` and must `require('./setupEnv')` first — it sets the required secrets and an in-memory `DB_PATH` before `config/config.js` loads.

## Architecture

This is a Node.js/Express (v5) CommonJS server. It is one of three components in the NordvikManager system:

- **This server** — central auth, game session registry, WebRTC signaling
- **GM Local Server** (`NordvikManager-Backend`, C# .NET 8) — game state, WebSocket handlers for the admin UI
- **Frontend** (`NordvikManagerFrontEnd`, React) — shared codebase for both Player and GM modes

### Request path

```
index.js
  → db/migrations/001_initial.js   (runs schema.sql idempotently on every startup)
  → routes/index.js                (mounts routers; also mounts swagger-ui-express at /api-docs in non-production)
      /api/user/*    → routes/user/ (session.js, account.js, admin.js; users SQL in services/userService.js)
      /api/gamelist/* → routes/gamelist.js
      /webrtc/*      → routes/webrtc.js
      /api/content/* → routes/content.js (shared images; services/content/)
  → signaling/signalingServer.js   (Socket.io, same HTTP server)
```

### Auth flow

Access tokens are short-lived JWTs (default 15 min) issued as an `Authorization` **HttpOnly cookie** (`SameSite: None; Secure`). This matches what the React frontend expects — it uses `credentials: "include"` on all fetches and never reads the cookie value directly.

`middleware/auth.js` reads a `Bearer` header or `req.cookies['Authorization']`, calls `authService.authenticateAccessToken`, and attaches `req.user = { id, username, email, isAdmin }`. That check reads the user from the database on every request: a deleted user's token stops working and a revoked admin flag counts at once. Access tokens carry the user's `ticket_generation` as `gen`; logout, a password change or reset bumps it (`revokeRefreshTokensForUser`), ending access tokens, refresh tokens and GM tickets together. Signaling's `authenticate` uses the same check.

Logout (`GET` or `POST`) needs no valid access token: with only the `nm_refresh` cookie left, its owner is signed out. Cookies are cleared with the attributes they were set with (`routes/user/tokens.js`).

Refresh tokens are UUID strings stored in the `refresh_tokens` table with a `revoked` flag. `POST /api/user/refresh` rotates them (revokes old, issues new).

### WebRTC signaling

Socket.io is attached to the same HTTP server at path `/socket.io`. It is a **pure relay** — it never participates in the WebRTC handshake itself.

After connecting, a client must emit `authenticate { token, sessionId, role }` (role is `'gm'` or `'player'`). A GM must own the session; a player must own it or have joined it through `gamelist/join` (which checks the password) — the GM backend creates whoever connects as a player, so this check is the game's password gate. On success the socket joins room `session:<sessionId>`. All subsequent signaling events (`webrtc-offer`, `webrtc-answer`, `ice-candidate`) carry a `targetPeerId` and are forwarded (`signaling/relay.js`) only between the session's current GM socket and one of its players: offers player → GM, answers GM → player, ICE either way, never player ↔ player. `gamelist/join` is rate-limited on failed tries (per user and per IP). GM signaling tickets carry the user's `ticket_generation`; logout and admin password reset bump it, ending older tickets. See `signaling/events.js` for all event name constants.

**Protocol version.** The GM backend sends `protocol` (integer) in its `authenticate`. `services/protocol.js` validates it; below `MIN_GM_PROTOCOL` the GM gets an `auth-error` telling it to update. Players receive it as `gmProtocol` in `session-info` and switch to the matching frozen player build at `/client/p<N>/` before connecting. The protocol number only goes up on breaking player↔backend changes; bump it in Backend (`ProtocolVersion.Current`) and Frontend (`src/protocol.json`) together.

**Addons page.** `GET /api/addons` (public) returns the addon registry (`ADDON_REGISTRY_URL`, default the main addons.json on GitHub) as `{ categories, addons }`, and `GET /api/addons/:key/readme` an addon's markdown readme, read from the URL in its registry entry (raw.githubusercontent.com `.md` only, ≤ 512 KB). Both are cached for 10 minutes (`routes/addons.js`). `GET /api/addons/:key/package` (authenticated, 30 per user per 10 minutes) downloads a registry addon's release file for the browser-hosted GM backend, whose page (the host build at `/client/host/`) may only connect to this origin: by key only, the `releaseUrl` must be a GitHub release asset (`https://github.com/<o>/<r>/releases/download/<tag>/<file>.zip`) and the download must end on GitHub's hosts, at most 16 MB counted as it's read. The docs site's `/addons` page (`docs-site/src/pages/addons.js`) shows them.

**Landing page.** `/` is `static/landing/index.html`; its CSS, JS and images are served under `/landing/` (absolute paths — `/img` belongs to the docs). No inline scripts or `on*` attributes (CSP), so all behaviour lives in `static/landing/landing.js`. Feature screenshots come from the docs build (`/img/user-guide/*`). The Download section reads `GET /api/releases/latest` (public, `routes/releases.js`): the newest stable GitHub release of `RELEASES_REPO`, else the newest pre-release, server zips only (each with the `sha256` GitHub publishes), cached 10 minutes; optional `GITHUB_TOKEN` raises GitHub's rate limit. GM servers' updaters use it too: `?channel=dev` (servers that opted into dev builds) returns the newest release, pre-release or not.

**ICE servers.** `GET /api/ice-servers` (authenticated) returns the `RTCIceServer[]` both peers use: STUN from `STUN_SERVERS`, plus TURN with short-lived coturn `use-auth-secret` credentials when `TURN_URLS` + `TURN_SECRET` are set (`services/iceServers.js`). Each user keeps one TURN username per `TURN_WINDOW_SECONDS` (the expiry is rounded up to the window), so coturn's `user-quota`, which counts per username, holds; `ttl` in the answer is the credential's real remaining life. TURN is only for a game the caller is in: with `?sessionId=`, its owner, or a member while its GM is connected (`turnAllowed`); anyone else gets STUN alone (still 200). Requests naming no session (older clients) get TURN unless `TURN_REQUIRE_SESSION=true`. The unauthenticated `/api/meta` never carries TURN details. Sample coturn config is in `coturn/`.

**Flood limits** (all per client address as `TRUST_PROXY` gives it, 0 = off; see `.env.example`):
- Request bodies are at most 100 KB, except `addgame`/`updategame`, which carry the game's cover image: their 10 MB parser (`largeBody`) runs inside the route after `auth`. `applyRequestLimits` (index.js and the tests) mounts the API limit before the body parsers. A request or socket without a client address isn't limited (a warning names `TRUST_PROXY`), so a misconfiguration can't put every client in one bucket.
- `/api` and `/webrtc` are limited to `API_RATE_LIMIT` requests a minute (600).
- Signaling allows `SIGNALING_MAX_CONNECTIONS_PER_IP` open sockets (50), and closes a socket that hasn't authenticated after `SIGNALING_AUTH_TIMEOUT_MS` (20 s). Messages are at most 100 KB. The socket's address is read with the app's compiled trust setting (`signaling/limits.js`, `clientAddress`).
- Password hashes and checks (accounts and game passwords, `services/passwords.js`) run in worker threads (`services/passwordWorker.js`, one job per worker), so the event loop never waits for bcrypt. bcryptjs's own async mode runs on the main thread in 100 ms slices, which stalled every request for about 400 ms per turn under four hashes. There are `PASSWORD_CHECKS_MAX` (4) workers, so at most that many run at once; past that, login, register and join answer 503 with `Retry-After` straight away. Register checks the invite and the username before hashing, then consumes the invite and inserts the user in one transaction (`inviteService.tryConsumeInvite`). Never pass an async function to `db.transaction`: better-sqlite3 commits at the first `await`.

**Profile page and accounts.** `/profile` is `static/profile/index.html` (assets under `/profile-assets/`, CSP rules as for the landing page): your own account (nickname, email, password, deleting it; `/api/user/account/*`, the risky ones need `currentPassword`), a public view at `/profile?userId=` (`GET /api/user/profile`, public, never the email; the GM's player dialog in the frontend links to it; `GET /api/user/profiles?ids=a,b` gives up to 100 at once, which GM backends ask for the GM's player list, as the GM app's page isn't one of `CORS_ORIGIN`), and `/profile/reset#token=` for recovery links. `services/userService.js` keeps the rules: unique names/emails (409), never fewer than one admin (409 on demoting or deleting the last), and deleting a user evicts their signaling sockets and those of the sessions they owned. Invites outlive their creator (`created_by` ON DELETE SET NULL; the admin panel shows "deleted user").

**Email confirmation** (`services/emailConfirmation.js`): on whenever mail is set up. An address someone enters waits in `users.pending_email` until its owner presses Confirm on `/profile/confirm#token=` (48 hours, newest link only); then it becomes `users.email` with `email_confirmed_at`. Only `users.email` gets reset mails and counts as taken; one saved before this existed stays in use unconfirmed, and goes to whoever confirms it. An admin's edits and opening a reset link count as confirming. `mails_sent` caps the mails: 3 a day per address, `CONFIRM_MAILS_DAILY_LIMIT` in all. Without mail, addresses are saved at once.

**Who may run games** (`services/hosting.js`): with `REQUIRE_TRUSTED_GM=true`, creating a game, making one public and TURN for a game need a trusted owner. Trusted: admin, `users.trusted` 1 (an admin's decision, an invite used at registration, or an account older than the column) or a confirmed email. `users.trusted` 0 is an admin's refusal and counts even with the setting off. Joining games never needs it. Always on: `MAX_GAMES_PER_ACCOUNT`, `MAX_NEW_GAMES_PER_DAY` (in memory, not reset by deleting; admins exempt) and covers up to 2 MB (a bigger one is left out with a `warning`, so old games still start). Refusals carry `{ error, code }`; the GM server passes them on. Every registered game counts, running or not: `GET /api/gamelist/registered` lists them (the account page's "Your games", and the admin panel's Games button with `?userId=`), and `POST /api/gamelist/unlink` takes one off Central (owner or admin; 409 `game_running` while its GM is connected). The game itself stays on its GM server, which registers it anew when started, and its players keep their player there (the GM server knows them by account id).

**Shared content** (`/api/content`: `routes/content.js`, `services/content/`; plan in `plans/content-browser.md`): images (map, portrait, token) and property packs users offer to other GMs.
- *Who:* seeing it needs a signed-in, trusted account (`mayBrowse`: as for hosting, even with `REQUIRE_TRUSTED_GM` off). `CONTENT_UPLOADS` says who uploads: `off` (default), `permitted` (`users.may_upload` 1) or `public`; `may_upload` 0 is an admin's no. `CONTENT_REVIEW` (`none`, `first`, `all`) says whose uploads wait for an admin.
- *Uploading* is two requests: the file's bytes to `POST /api/content` (a draft comes back), then the details to `POST /api/content/:id/update`, which publishes it. The body is read only after every check that doesn't need it, one upload per account and four in all at a time.
- *The file:* `imageFile.js` tells the type from the bytes and drops metadata without decoding; `images.js` makes the thumbnail with `sharp`, one picture at a time (at most 80 megapixels). `sharp` is loaded on first use, so a host that can't run it only lacks uploads (`npm run check:images`).
- *Links* (`remoteFile.js`, `links.js`): an image may stay at an https address elsewhere (`external_url`; Dropbox links are turned into direct ones). Central downloads it once, keeps the thumbnail, size and SHA-256, and looks daily (hourly cleanup, a few at a time): a changed file leaves the list at once, an unreachable one after 3 days, both come back by themselves or with `/:id/relink`. `remoteFile.js` is the only place that asks addresses users give: public addresses only, checked on the connection itself, few redirects, size and time limits. A linked file can't be cleaned, so one with a GPS position is refused.
- *Property packs* (`propertyPack.js`): cards as names and text values for one template (its key). Everything else in the file is refused, so no code, files, owners or rights. The Backend's `PropertyPack.cs` checks the same: change both.
- *Storage:* `storage.js` picks where files are: `CONTENT_DIR` (`localStorage.js`) or an S3 bucket (`s3Storage.js`, `CONTENT_STORAGE=s3`, signed with `aws4fetch`; `npm run check:storage`). Both pass the same tests (`test/contentStorage.test.js`). Downloads are passed on as they arrive, not kept on the disk. Only with `CONTENT_S3_LINKS=true` does `/:id/file` redirect to a signed link, except for scripts in a page, which would need CORS on the bucket. Files are stored before their row and removed after it. The hourly cleanup (`sweep`) removes files without a row (a deleted account's too) and drafts older than a day.
- *The page:* `/content` is `static/content/` (assets under `/content-assets/`, styles on top of `profile.css`, CSP rules as for the landing page). It shrinks a picture over 2 MB in the browser (WebP, at most 8192 px a side) and sends file and details in one go; if the details are refused, the draft stays and only they are sent again. The account page links to it unless `CONTENT_UPLOADS` is `off`.
- *Terms:* `/terms` (`static/terms/`) has the rules for shared content and how to reach whoever runs the server (`OPERATOR_NAME`, `OPERATOR_CONTACT`, in `/api/meta` as `operator`).
- *Moderating:* people report an item once (`content_reports`); at `CONTENT_AUTO_HIDE_REPORTS` open reports it's hidden until an admin decides. The admin panel's Content tab lists reported, waiting and all items; a decision (`/:id/status`) closes the reports.
- *Admins:* `/:id/status` hides or shows, `DELETE /:id?block=true` also refuses the same file from then on. A hidden file stays refused when its owner deletes it.

**Password recovery** (`POST /api/user/forgotpassword`, `/resetpasswordtoken`): on only when `SMTP_HOST`, `MAIL_FROM` and `PUBLIC_URL` are set (`/api/meta` `passwordRecovery`). Forgot answers the same for any account and mails after answering (`services/mailer.js`, nodemailer). Tokens are random, stored as sha256 in `password_resets`, valid an hour, once; a newer one, and any change of the password or email (`userService`), voids older ones; using one ends every session and forgets the address's failed logins (`routes/user/limits.js`). `mailer.check()` signs in to the SMTP server at startup and logs the result.

**Open registration guard** (`services/signupGuard.js`, `routes/user/session.js` register):
- A honeypot field, `HONEYPOT_FIELD`. A registration that fills it in gets a generic 400.
- An ALTCHA puzzle (`altcha-lib` v1, pinned 2.8.0) from `GET /api/user/signupchallenge`, required while `SIGNUP_CHALLENGE=true` (`/api/meta` `signupChallenge`).
  - Central signs the puzzle with its creation time; the HMAC key is derived from `JWT_SECRET`.
  - An answer is accepted once, and only `SIGNUP_CHALLENGE_MIN_AGE_MS` after the puzzle was handed out. It's used up before the password hash's await.
- `SIGNUP_DAILY_LIMIT` accounts registered without an invite per rolling 24 hours (429 past it). It's checked before the hash and again in the insert's transaction.

In-memory state lives in `services/signalingService.js` (a plain `Map`). It is lost on restart — clients are expected to reconnect and re-authenticate.

### Database

SQLite via `better-sqlite3` (synchronous API). All queries use prepared statements. Schema is in `db/schema.sql`; migrations run on startup via `db/migrations/001_initial.js`.

All primary keys are UUID strings generated with `crypto.randomUUID()`. Boolean columns are stored as `INTEGER 0/1`. Dates are ISO8601 strings via SQLite `datetime('now')`.

**Cleanup** (`services/cleanupService.js`, at startup and hourly): deletes revoked/expired refresh tokens, used/expired password reset links, invites expired more than 30 days ago, and game sessions whose GM backend last connected (`game_sessions.last_gm_seen_at`, set on GM `authenticate` and for every live GM each run) more than `SESSION_EXPIRY_DAYS` (default 90, 0 = off) ago. A GM backend whose session is gone gets 404 from `updategame` on its next start and creates a new one. `updategame` also takes an optional `password` (the backend sends the game's), which heals sessions created with `password_required` but no hash; joining such a session answers 503 instead of crashing.

### API response shapes

The `/api/user/*` and `/api/gamelist/*` shapes must stay compatible with the React frontend. Key constraints:
- `GET /api/user/userinfo` returns `{ id, admin, userName, email, nickname, createdAt }` — note lowercase `admin`, camelCase `userName` (clients read the first three)
- Paginated endpoints return `{ data, page, total, count }`

**Errors.** Every non-2xx answer is `{ error: "<what happened and what to do>" }`, never HTML or a bare status:
- **Input checks** use the builders in `middleware/validate.js` (`bodyText`, `bodyId`, `queryId`, `boolField`, `emailField`, …). They check the type first: a JSON number, array or object, or a repeated query parameter (`?id=a&id=b`, which arrives as an array), would otherwise reach SQLite and fail as a 500. `validate` answers 400 with `error` (every problem, one sentence each) plus express-validator's `errors` list, which the player register form shows.
- **Bodies:** a body that isn't JSON is a 415, malformed JSON a 400 (`ensureBody`, `errorHandler`). A request without a body gets `req.body = {}`.
- **Unknown paths:** an unknown `/api` or `/webrtc` path is a JSON 404 (`middleware/notFound.js`).
- **Server faults:** a 500 says so, with a `reference` that is logged with the stack.
- **Tests:** `test/errorResponses.test.js` fuzzes every route (`FUZZ_STATS=1` prints the statuses per route) and fails on any 500 or on a missing or vague message.
- **Strings clients match:** `"Session not found"` (the GM backend) and the signaling `"Invalid or expired token"` (the frontend). The honeypot's `"Registration failed"` is vague on purpose.

Full spec is visible at `GET /api-docs` when `NODE_ENV` is not `production`. The spec source is `swagger/spec.js`.

### Environment variables

All vars are loaded and validated in `config/config.js`. Required: `JWT_SECRET`, `REFRESH_TOKEN_SECRET`. See `.env.example` for the full list. `isProduction` is derived from `NODE_ENV === 'production'` and gates Swagger UI, log format (JSON in prod), and cookie `secure` behaviour.
