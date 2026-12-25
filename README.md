# NordvikManager Central Server

The meeting point of [NordvikManager](https://github.com/haffff/NordvikManager), a virtual tabletop where each GM runs the game on their own computer. Central holds the accounts and the game list, and introduces players to the GM's server so they can connect to it directly (WebRTC). The games themselves never pass through it: maps, cards, characters and chat stay on the GM's server.

The official Central runs at **[nordvikmanager.xyz](https://nordvikmanager.xyz)**, and GM servers use it out of the box. You only need this repository to run a Central of your own (for a closed group, a LAN, or development) or to work on it.

## What it does

- **Accounts:** registration (open, or with invites), sign-in, an account page with password reset and email confirmation by mail, and an admin panel.
- **Game list:** GM servers register their games here. Players find them by link or in the public list, and join with the game's password.
- **Connecting players:** a signaling relay (Socket.io) passes the WebRTC handshake between a game's GM server and its players. STUN servers, and an optional TURN relay (coturn) for players whose networks block direct connections.
- **The website:** the landing page, the docs (user guide, addon guide), the addons page, and the player web client.
- **Updates:** GM servers ask Central for the newest release on GitHub.
- **Protection:** rate limits, a puzzle and a daily cap on open registration, limits on games per account, and an optional rule that only trusted accounts may host.

How it fits with the other parts:

```mermaid
flowchart LR
    P["Players' browsers"]
    C["Central Server<br/>(this repository)"]
    G["GM server<br/>(NordvikManager-Backend)"]

    P -- "sign in, game list, signaling" --> C
    G -- "registers games, signaling" --> C
    P <-.->|"WebRTC: the game itself"| G
```

## Running your own

You need **Node.js 20 or newer** (`better-sqlite3` is built during install) and, for anything beyond your own computer, **HTTPS**: the sign-in cookies only work over it.

1. Download `NordvikManager-Central_<version>.zip` from the [releases](https://github.com/haffff/NordvikManager-Central/releases) and unzip it.
2. Copy `.env.example` to `.env` and set at least:
   - `JWT_SECRET` and `REFRESH_TOKEN_SECRET`: two different long random strings (`openssl rand -hex 32`).
   - `NODE_ENV=production`.
   - `CORS_ORIGIN`: the web addresses allowed to call this server from a browser, comma-separated. Usually your own public address.
   - `ADMIN_USERNAME`, `ADMIN_PASSWORD` (and `ADMIN_EMAIL`) for the first admin.
3. `npm ci --omit=dev`
4. `npm run seed` creates the first admin. Change that password after signing in.
5. `npm start`. The server listens on `PORT` (3000).

Then:
- The admin panel is at `/client-admin/`, your account at `/profile`.
- Point GM servers at it: `"CentralServerUrl": "https://your.address"` in their `appsettings.json`.
- The player web client (`/client`) isn't in the package. Build it from [NordvikManagerFrontEnd](https://github.com/haffff/NordvikManagerFrontEnd) with your Central's address and put it in `static/client/`.
- The docs are served from `docs-site/build` (or `DOCS_DIR`); build them with `npm run build` in `docs-site/`.

**Updating:** replace the files, run `npm ci --omit=dev`, restart. The database (`data/`), `.env` and `logs/` are never part of the package. The database is migrated at startup.

**Backups:** everything but shared content is in one SQLite file, `data/nordvik.db` (`DB_PATH`); shared files are in `data/content/` (`CONTENT_DIR`), or in your S3 bucket. Copy it while the server is stopped, or use SQLite's `.backup` while it runs.

**Behind a reverse proxy** (nginx, LiteSpeed, Apache): set `TRUST_PROXY` to the number of proxies in front (1 by default in production). If it's wrong, every player appears to come from the proxy's address and they all share one set of rate limits. Your own requests should show your public address in the log.

### Settings

Every setting is in [`.env.example`](.env.example) with a comment. The main groups:

| What | Settings |
|---|---|
| Essentials | `PORT`, `NODE_ENV`, `JWT_SECRET`, `REFRESH_TOKEN_SECRET`, `CORS_ORIGIN`, `DB_PATH` |
| Who can register | `NO_INVITATION` (true: anyone; false: invite only), `SIGNUP_CHALLENGE` (a puzzle against bots), `SIGNUP_DAILY_LIMIT` |
| Who can host | `REQUIRE_TRUSTED_GM`, `MAX_GAMES_PER_ACCOUNT`, `MAX_NEW_GAMES_PER_DAY`, `ALLOW_PUBLIC_GAMES` |
| Mail (password reset, email confirmation) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `PUBLIC_URL`, `CONFIRM_MAILS_DAILY_LIMIT` |
| Connecting players | `STUN_SERVERS`; TURN: `TURN_URLS`, `TURN_SECRET`, `TURN_TTL_SECONDS`, `TURN_WINDOW_SECONDS`, `TURN_REQUIRE_SESSION` |
| Shared content | `CONTENT_UPLOADS` and the other `CONTENT_` settings, `OPERATOR_NAME`, `OPERATOR_CONTACT` (see [the guide](docs-site/documentation/shared-content.md)) |
| Rate limits | `TRUST_PROXY`, `API_RATE_LIMIT`, `SIGNALING_MAX_CONNECTIONS_PER_IP`, `SIGNALING_AUTH_TIMEOUT_MS`, `PASSWORD_CHECKS_MAX` |
| GM server versions | `MIN_GM_PROTOCOL`, `MIN_GM_BACKEND_VERSION` |
| Releases and addons | `RELEASES_REPO`, `GITHUB_TOKEN` (set it: without one GitHub allows 60 requests an hour), `ADDON_REGISTRY_URL` |
| Housekeeping | `SESSION_EXPIRY_DAYS`, `LOG_LEVEL`, `LOG_FILE`, `DOCS_DIR` |

Mail is on only when `SMTP_HOST`, `MAIL_FROM` and `PUBLIC_URL` are all set. Write `MAIL_FROM` as `"Name <address>"` or just the address. The log's `[mail]` lines at startup say whether the mail server accepts the settings.

For the TURN relay, [`coturn/`](coturn) has a sample `turnserver.conf` and `docker-compose.yml`. Its `static-auth-secret` must equal `TURN_SECRET`.

The log goes to the console and to `logs/central.log` (`LOG_FILE`; `off` for the console only, as some hosts throw console output away).

## Development

```bash
npm install
cp .env.example .env      # the two secrets at least
npm run seed              # first admin from ADMIN_USERNAME / ADMIN_PASSWORD
npm run dev               # restarts on changes
npm test                  # Node's built-in test runner
```

- The API is described at `/api-docs` whenever `NODE_ENV` isn't `production`.
- Tests are in `test/`. Each starts with `require('./setupEnv')`, which sets the secrets and an in-memory database.
- The docs site is a separate Docusaurus project in [`docs-site/`](docs-site).
- [`CLAUDE.md`](CLAUDE.md) explains the architecture in detail: auth, signaling, limits, mail and the database.

| Folder | What's in it |
|---|---|
| `routes/` | the HTTP API (`/api/user`, `/api/gamelist`, `/webrtc`, addons, releases) |
| `services/` | the logic: users, games, mail, limits, ICE servers |
| `signaling/` | the Socket.io relay for WebRTC |
| `db/` | the SQLite schema and startup migrations |
| `static/` | the landing page, account page, admin panel and player client |
| `docs-site/` | the docs website |
| `coturn/` | a sample TURN server setup |

## License

[GNU AGPL v3](LICENSE) only, with the attribution terms in [NOTICE](NOTICE). If you run a modified version for others over a network, you must offer them its source code.
