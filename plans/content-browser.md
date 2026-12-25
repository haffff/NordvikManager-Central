# Content browser (Central), later

Status: planned, not started. Saved 2026-12-25.

A place on Central where users share content and add it to their games.

## Decisions

- **Scope:** only images (maps, portraits, tokens) and property packs. No HTML, scripts or actions.
- **Uploads:** an env var, e.g. `CONTENT_UPLOADS=off | permitted | public`, defaulting to `off`. `permitted` means only users an admin has allowed.
- **Storage:** one small interface (put, get, delete, public URL) with S3 and local disk adapters. R2 goes through the S3 one.
- **Database:** metadata only: title, type, tags, licence, author, hash, size, status.
- **From day one:** required licence, report button, admin hide/delete, size limits and per-user quota.

## Storage

- **R2 through the S3 API** is the main choice. It works with standard S3 libraries and doesn't charge for egress, which matters for large maps.
- **Local disk** is the second option, for self-hosters and development: it needs no extra setup.
- **Not files in SQLite.** It works for small files, but large maps would bloat the database, slow down backups and send every download through Central. SQLite is fine for the metadata.

## Build or reuse

Write the catalogue ourselves and use libraries for the difficult parts:

- **Ours:** listing, search, permissions, the licence field, reports and "Add to my game". This is mostly simple CRUD, and it has to fit Central's logins and the app.
- **Libraries:** an S3 client, image processing for thumbnails and stripping metadata (e.g. `sharp`), and file type detection.
- **Not full software:** a headless CMS such as Directus or Strapi would give an admin panel and S3 support, but adds a second service, a second user system and more upkeep. Digital asset managers such as ResourceSpace are built for internal teams, not in-app browsing.

The notes on these tools are from general knowledge: check their current licences and features before deciding.

## Central today (looked up 2026-12-25)

- Node with Express 5 and `better-sqlite3`, so `sharp` is an option. Check that it installs on the hosting.
- No file uploads or file storage yet: no upload library in `package.json` and no upload route. This would be the first.
- To build on: `middleware/requireAdmin.js` for the admin side, and `middleware/requestLimits.js`, whose body limits uploads have to fit in with.
- The server is deployed over FTP (`.github/workflows/deploy.yml`). Before using local disk there, check that a deploy leaves the uploads folder alone.
