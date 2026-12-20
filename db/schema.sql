CREATE TABLE IF NOT EXISTS users (
    id           TEXT PRIMARY KEY,
    username     TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email        TEXT UNIQUE COLLATE NOCASE,
    email_confirmed_at TEXT,
    pending_email TEXT COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin     INTEGER NOT NULL DEFAULT 0,
    -- May run games: 1 yes, 0 refused by an administrator, NULL undecided (services/hosting.js).
    trusted      INTEGER,
    nickname     TEXT,
    avatar_url   TEXT,
    key_bindings TEXT NOT NULL DEFAULT '{}',
    ticket_generation INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invites (
    key         TEXT PRIMARY KEY,
    created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
    expires_at  TEXT NOT NULL,
    used        INTEGER NOT NULL DEFAULT 0,
    max_uses    INTEGER DEFAULT 1,
    use_count   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS game_sessions (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    summary           TEXT,
    description       TEXT,
    image_data        TEXT,
    password_hash     TEXT,
    password_required INTEGER NOT NULL DEFAULT 0,
    is_public         INTEGER NOT NULL DEFAULT 0,
    owner_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_gm_seen_at   TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS session_players (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(session_id, user_id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    revoked    INTEGER NOT NULL DEFAULT 0
);

-- The link mailed to an address to confirm it (services/emailConfirmation.js), as sha256.
CREATE TABLE IF NOT EXISTS email_confirmations (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email      TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

-- Confirmation mails of the last day, to cap them per address and in all.
CREATE TABLE IF NOT EXISTS mails_sent (
    id           INTEGER PRIMARY KEY,
    address_hash TEXT NOT NULL,
    sent_at      TEXT NOT NULL
);

-- Password recovery by email: one row per link sent. Only the token's sha256 is kept.
CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used       INTEGER NOT NULL DEFAULT 0
);
