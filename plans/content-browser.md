# Content browser (Central)

Status: step 1 is built (branch `content-api`), the rest is planned. Updated 2026-12-25.

A place on Central where users share images and property packs, and GMs add them to their games.

## Decisions made

- **Scope:** only images (maps, portraits, tokens) and property packs. No HTML, scripts or actions.
- **Uploads:** `CONTENT_UPLOADS=off | permitted | public`, default `off`. `permitted` means only users an admin has allowed.
- **Storage:** one small interface with S3 (R2 goes through it) and local disk adapters. No files in SQLite: large maps would bloat it and slow down backups.
- **Database:** metadata only.
- **From day one:** required licence, report button, admin hide/delete, size limits, per-user quota.
- **Build it ourselves**, with libraries for image processing and S3. A headless CMS (Directus, Strapi) would add a second service and a second user system.

- **A property pack** is one or more cards, as names and property values for one template (see [Property packs](#property-packs)).
- **Review before publishing:** `CONTENT_REVIEW=none | first | all`. `first` means a user's uploads wait for an admin until one has been approved. Not set: `first` with `public` uploads, `none` with `permitted`.
- **Who can browse:** signed-in and trusted accounts only (the same trust as for hosting games).
- **When an account is deleted,** its content is deleted too. Games that already added it keep their copy.
- **Central stays small:** 100 MB per user. Whoever wants more adds [links](#links-to-files-elsewhere) to files on Dropbox or their own server.

## What we have today (checked in the code)

| Fact | What it means |
|---|---|
| A GM server's page can't call Central (`CORS_ORIGIN`), and its policy blocks pictures from other sites | The app browses through its GM server, thumbnails included, as it does for addons |
| The browser-hosted version answers the same shared endpoints (`NordvikManager.Api`) | One implementation serves both |
| GM servers already hold the user's Central login (`ICentralServerService`) | No new sign-in |
| Central has a page for the user's own account (`/profile`) and an admin panel | Uploading and moderating can be plain pages there, on Central's own address |
| Request bodies are limited to 100 KB, larger ones read only after sign-in | Uploads get their own route and limit, the same way |
| A deploy over FTP leaves `data/**` alone | Local files go in `data/content/`, safe from deploys |
| Accounts have `trusted`, but an invite sets it too | Uploading needs a flag of its own |
| Cleanup runs hourly | Files whose row is gone are removed there |

### Image processing, measured

`sharp`, one thread, on a noisy test image (close to the worst case):

| | Time | Memory |
|---|---|---|
| Re-encode an 8192 × 8192 PNG as WebP | 45 s | 866 MB |
| Re-encode a 4096 × 4096 PNG as WebP | 3.5 s | 266 MB |
| Only a 480 px thumbnail of an 8192 × 8192 image | 0.2 to 2.3 s | 82 to 104 MB |

So the server never re-encodes the full image. The upload page shrinks it in the user's browser, and the server checks it, removes its metadata and makes the thumbnail.

## How it works

### Uploading (a page on Central, `/content`)

1. The user picks an image. The page turns it into WebP, at most 8192 px a side, and shows the size.
2. They fill in title, type, tags and author, choose a licence and confirm they may share it.
3. The server, without trusting the page:
   - checks the account, the quota and a daily limit,
   - reads the bytes counting them, up to the size limit,
   - accepts only real PNG, JPEG and WebP (by content, not by name). No SVG: it can hold scripts. No animation,
   - refuses more than 80 megapixels,
   - removes metadata (EXIF with GPS, comments) without decoding the picture,
   - makes the thumbnail, which also proves the whole file can be read,
   - refuses a file with the hash of one that an admin removed.
4. Until the details are complete the item is a draft only its owner sees; drafts older than a day are removed.
5. Files are stored first, the row last. A failure in between leaves only a file for the cleanup.

One image is processed at a time, so several uploads can't use up the memory.

### Browsing and adding (in the app)

- A **Content** window for GMs: search, type, tags, licence, newest first. Opened from the Materials panel and the Addons menu.
- An item shows a larger preview, author, licence, size and **Add to my game**.
- Adding goes: app → GM server → Central → storage. The GM server saves it as a normal material, within the game's upload limits. It's a copy: nothing breaks when the item is later removed.
- The material keeps its title, author, licence and Central id, so credits aren't lost.
- With S3, Central answers a download with a redirect to a signed link, so big files don't pass through it. The browser-hosted version needs the bucket to allow Central's address (CORS).

### Links to files elsewhere

The user gives a direct `https` link in place of a file. Central keeps the details, the thumbnail and a fingerprint of the file, not the file.

**The fingerprint is what makes it 1:1.** When a link is added, Central downloads the file once, checks it like an upload, and records its SHA-256, size and type. When a GM adds the item, their server compares what it downloads with that SHA-256 and refuses anything else. So a file swapped after an admin approved it can never reach a game, even between two checks.

The live checks keep the list tidy:

| Check | When | What it does |
|---|---|---|
| Light | Daily | Asks for the headers only: does it answer, with the same size and type? |
| Full | Weekly, after a light check finds a difference, and when a GM reports a failed download | Downloads the file and compares the SHA-256 |

- **Unreachable:** marked after one failure, out of the list after three days of them. It comes back by itself when the file does.
- **Changed:** out of the list at once. The owner can accept the new file as a new version, which goes through all checks and review again.
- The owner sees the state of each link on `/content`.

**Safety.** Central fetches addresses that users type, so: only `https`, no private or local addresses (checked on the address really connected to, for each redirect too), at most three redirects, a time limit, the same size limit as uploads, and nothing of ours sent along.

**Limits to know about:**
- Metadata such as GPS can't be removed from a file we don't hold. Central refuses a link whose file has it and says so, or offers to upload it instead.
- Dropbox share links open a page, so Central turns them into the direct form. Dropbox also cuts off links with a lot of traffic.
- The file's host sees the address of each GM server that downloads it.
- The browser-hosted version can only fetch from hosts that allow it (CORS). For the others Central passes the file through without keeping it, within the size limit and a daily limit per user.
- At most 200 links per user. Thumbnails count towards the 100 MB.

### Property packs

A JSON file, checked strictly:

```json
{
  "format": "nordvik-property-pack",
  "version": 1,
  "template": "dnd5e_character",
  "entries": [
    { "name": "Goblin", "properties": { "hp": "7", "armor_class": "15" } }
  ]
}
```

- Adding one makes a card per entry from the game's template with that key, in a folder named after the pack. Without that template it says which one is missing and adds nothing.
- Only names and text values. Card code (`mainResource`, `additionalResources`), permissions, owners and links to other entities are refused, by Central and again by the GM server.
- Limits: 500 entries, 200 properties each, 2 MB.
- The app can make one from chosen cards. The user downloads it and uploads it on `/content`.
- Values are shown by the addon's card, inside the sandbox cards already run in.

### Moderation

- Anyone who can browse can report an item, with a reason. One open report per person and item.
- The admin panel gets **Content**: reports first, then items waiting, then all. Actions: approve, hide, delete, and allow or stop a user's uploads.
- A hidden item disappears from lists and downloads at once. Its owner sees that it was hidden and why.
- After several reports from different people, an item is hidden until an admin looks (off with 0).

Hosting other people's files brings legal duties: terms of use, a contact for copyright complaints, and in the EU rules on handling notices. Get these checked before anything but `off` is used on the public server.

## Data

```
users.may_upload      1 allowed, 0 stopped by an admin, NULL undecided

content_items         id, owner_id, type (map|portrait|token|property_pack), title, description,
                      licence, author, source_url, sha256, format, size, width, height,
                      template_key, status (draft|pending|published|hidden), status_reason,
                      approved_at, created_at, updated_at
content_tags          item_id, tag
content_reports       id, item_id, reporter_id, reason, text, created_at, closed_at
content_blocked       sha256, created_at      (removed by an admin: not again)

for links:            content_items gets external_url, link_state (ok|unreachable|changed),
                      link_checked_at, link_failures
```

Search uses `LIKE` on title, author and tags at first; SQLite's FTS5 if it gets slow.

**Licences:** CC0, CC BY 4.0, CC BY-SA 4.0, CC BY-NC 4.0, "my own work, free to use in games on this platform". CC BY and its variants need an author. No "other": nobody could tell what's allowed.

**Storage interface** (`services/content/`): `put(key, buffer)`, `read(key)`, `remove(key)`, `list()`; S3 adds `link(key)` (a signed link). Keys are ids made by the server, never names from users.

## API

| Route | Who |
|---|---|
| `GET /api/content?type=&q=&tag=&mine=&status=&page=`, `GET /api/content/options` | signed in and trusted |
| `GET /api/content/:id`, `/thumbnail`, `/file` | signed in and trusted |
| `POST /api/content` (the file; its details follow in `update`, and it's listed only once they're complete) | may upload |
| `POST /api/content/:id/update`, `DELETE /api/content/:id` | owner or admin |
| `POST /api/content/:id/report` | signed in and trusted |
| `GET /api/content/reports`, `POST /api/content/:id/status`, `POST /api/content/setmayupload` | admin |
| `GET /api/meta` gets `contentUploads` | everyone |

On the GM server: `GET api/Content`, `api/Content/thumbnail`, `POST api/Content/add`, for GMs. A Central without the content API makes the window say so.

**Settings:** `CONTENT_UPLOADS`, `CONTENT_REVIEW`, `CONTENT_STORAGE=local | s3`, `CONTENT_DIR` (default `data/content`), `CONTENT_S3_ENDPOINT / BUCKET / REGION / KEY_ID / SECRET`, `CONTENT_MAX_FILE_MB=25`, `CONTENT_USER_MB=100`, `CONTENT_TOTAL_MB=5000` (all users together), `CONTENT_DAILY_UPLOADS=30`, `CONTENT_AUTO_HIDE_REPORTS=3`.

With `off`, browsing what is already there still works; only uploading stops.

## Steps

Each is one PR that can be merged alone. The settings and tables above that a step needs come with it. Nothing shows until uploads are turned on.

| # | Where | What | Done when |
|---|---|---|---|
| 0 | Hosting | Try `sharp` on the real host | A thumbnail of an 8192 px map is made there |
| 1 | Central | Tables, local storage, upload, list, download, quota, cleanup | Tests cover each refusal: wrong type, too big, over quota, not allowed, blocked hash |
| 2 | Central | `/content` page: upload, my items, browse | An image goes up and comes back without its metadata |
| 3 | Central | Reports, admin panel, hide, delete | A hidden item can't be downloaded |
| 4 | Backend | Endpoints for the app, add as a material with its credits | Works on a GM server and in the browser-hosted version |
| 5 | FrontEnd | Content window, Add to my game | A map found there is on the battle map in a real game |
| 6 | All | Links to files elsewhere, with their checks | A file swapped behind a link is refused by the GM server and leaves the list |
| 7 | All | Property packs | Goblins added with the 5E addon open as cards |
| 8 | Central | User guide, admin docs, terms and contact page | |
| 9 | Central | S3 adapter, tried with R2. Only if local disk gets too small | The same storage tests pass on both adapters |

Steps 1 to 5 are the first version: images on local disk. If step 0 fails, thumbnails are made by the upload page and the server only checks the file's structure.

## Libraries

- `sharp` (Apache-2.0): thumbnails.
- `aws4fetch` (MIT, small): signs S3 requests. The full AWS client works too but is far larger than four calls need.
- File types and metadata removal: our own code for three formats, tested with real files.

## Not in the first version

Ratings and comments, collections, sound, paid content, uploading from inside the app, editing images.
