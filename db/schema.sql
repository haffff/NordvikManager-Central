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
    -- May upload shared content: 1 yes, 0 stopped by an administrator, NULL undecided.
    may_upload   INTEGER,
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

-- Shared content (services/content/). The files are in its storage, named by the id.
CREATE TABLE IF NOT EXISTS content_items (
    id             TEXT PRIMARY KEY,
    owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status         TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'published', 'hidden')),
    status_reason  TEXT,
    -- When an administrator first let it be shown.
    approved_at    TEXT,
    type           TEXT,
    title          TEXT,
    description    TEXT,
    licence        TEXT,
    author         TEXT,
    source_url     TEXT,
    format         TEXT NOT NULL,
    size           INTEGER NOT NULL,
    -- 0 for a property pack, which has no picture (nor a width and height).
    thumbnail_size INTEGER NOT NULL DEFAULT 0,
    width          INTEGER,
    height         INTEGER,
    sha256         TEXT NOT NULL,
    -- A property pack: the key of the template it is for, and how many cards it has.
    template_key   TEXT,
    entry_count    INTEGER,
    -- A file that stays elsewhere (links.js): its address, whether it was there and the same
    -- when last looked at, when that was, when its bytes were last compared, since when it
    -- can't be reached, and what its host calls this version of it.
    external_url   TEXT,
    link_state     TEXT CHECK (link_state IN ('ok', 'unreachable', 'changed')),
    link_checked_at TEXT,
    link_full_at   TEXT,
    link_failed_at TEXT,
    link_tag       TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (owner_id, sha256)
);

CREATE INDEX IF NOT EXISTS content_items_listed ON content_items (status, created_at);

CREATE TABLE IF NOT EXISTS content_tags (
    item_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
    tag     TEXT NOT NULL,
    PRIMARY KEY (item_id, tag)
);

CREATE INDEX IF NOT EXISTS content_tags_tag ON content_tags (tag);

-- Files an administrator removed for good: they can't be uploaded again.
CREATE TABLE IF NOT EXISTS content_blocked (
    sha256     TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- What people report about shared content, one per person and item. An administrator's
-- decision on the item closes them.
CREATE TABLE IF NOT EXISTS content_reports (
    id          TEXT PRIMARY KEY,
    item_id     TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
    reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    reason      TEXT NOT NULL,
    text        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at   TEXT,
    UNIQUE (item_id, reporter_id)
);
