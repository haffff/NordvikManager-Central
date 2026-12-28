---
sidebar_position: 4
---

# Shared content

Users of a Central Server can share maps, portraits, tokens and property packs with each other ([user guide](/user-guide/shared-content)). It's off until you turn it on.

## Turning it on

1. Run `npm run check:images` on the host. It makes a thumbnail of a large map the way the server does, and says whether that works and how much memory it takes.
2. Set `OPERATOR_NAME` and `OPERATOR_CONTACT` (an email or `https://` address). Anyone can read them on `/terms`, where people learn how to complain about a file.
3. Read `/terms` (`static/terms/index.html`). It's a starting point, not legal advice. Hosting other people's files brings legal duties, such as answering copyright complaints and, in the EU, the rules on handling notices. Have it checked for where you are.
4. Set `CONTENT_UPLOADS` and restart.

| `CONTENT_UPLOADS` | Who may share |
|---|---|
| `off` (default) | Nobody. What's already shared stays available. |
| `permitted` | Accounts you allowed, in the admin panel's user list. |
| `public` | Every trusted account you didn't refuse. |

Seeing shared content always needs a trusted account: a confirmed email, an invite used at registration, or your approval.

## Settings

| Setting | Default | |
|---|---|---|
| `CONTENT_REVIEW` | `first` with public uploads, else `none` | Whose uploads wait for you: nobody's (`none`), those of accounts with nothing approved yet (`first`), or `all` |
| `CONTENT_STORAGE` | `local` | Where the files are: `local` (a folder) or `s3` ([below](#storing-files-in-s3)) |
| `CONTENT_DIR` | `data/content` | The folder for `local`. Include it in your backups |
| `CONTENT_MAX_FILE_MB` | 25 | The biggest file |
| `CONTENT_USER_MB` | 100 | Space per account |
| `CONTENT_TOTAL_MB` | 5000 | Space for all accounts together |
| `CONTENT_DAILY_UPLOADS` | 30 | Uploads a day per account |
| `CONTENT_USER_LINKS` | 200 | Pictures an account may share that stay on another host |
| `CONTENT_AUTO_HIDE_REPORTS` | 3 | Reports after which an item is hidden until you decide. 0 = never |

Administrators have no quota. 0 means no limit, except for the size of a file.

## Storing files in S3

If the server's disk is small, keep the files in a bucket of an S3-compatible service, such as Cloudflare R2, Backblaze B2, AWS S3 or your own MinIO. All uploads and downloads still go through Central, which checks who may see a file and passes it on without keeping it on its disk.

1. Create a bucket and leave it **private**. Only Central needs access to it.
2. Create an access key that may read, write, delete and list objects in this bucket only.
3. Put these in `.env`:

   ```ini
   CONTENT_STORAGE=s3
   CONTENT_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
   CONTENT_S3_BUCKET=nordvik-content
   CONTENT_S3_REGION=auto
   CONTENT_S3_KEY_ID=...
   CONTENT_S3_SECRET=...
   CONTENT_TOTAL_MB=50000
   ```

   The endpoint doesn't contain the bucket's name, even if your provider shows it with one. The region is `auto` for R2; others name it with the bucket, e.g. `eu-central-1`. `CONTENT_TOTAL_MB` caps what all users store together, and so your bill.
4. Run `npm run check:storage`. It stores, reads, lists and removes a small file, and checks that the bucket isn't open to everyone.
5. Restart.

- **One bucket per server.** Central removes files it doesn't know, hourly. If two servers share a bucket, give each its own `CONTENT_S3_PREFIX`.
- **Moving from the folder:** copy everything in `CONTENT_DIR` to the bucket (under the prefix, if you set one) with the same file names, then switch.
- **Saving traffic:** each download uses your server's traffic twice, in from the bucket and out to the GM. If your hosting limits it, set `CONTENT_S3_LINKS=true`: GM servers then get files straight from the bucket, with a link that works for 5 minutes. During that time anyone who has the link can use it, even if the file was just hidden.
- The database stays on the server's disk. Files are read into memory, not onto the disk, when uploaded.

## Moderating

The admin panel's **Content** tab lists items that were reported, items that wait for review, and all items. You can show, hide (with a reason its owner sees) or delete one. **Delete and block** also refuses the same file from then on.

Games keep the copies they made. Hiding or deleting an item only stops new ones.

## Links to files elsewhere

A user can share a picture that stays on Dropbox or their own server. Central downloads it once to check it and keeps only a thumbnail, its size and its SHA-256 checksum. It looks at each link daily. A changed file leaves the list at once, an unreachable one after 3 days.

- Your server needs outgoing `https` access for this. It never asks private or local addresses.
- GM servers download the file from its host and compare it with the checksum. If that doesn't work, Central passes the file on, so some traffic can still go through your server.
