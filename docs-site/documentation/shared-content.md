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
| `CONTENT_DIR` | `data/content` | Where the files are. Include it in your backups |
| `CONTENT_MAX_FILE_MB` | 25 | The biggest file |
| `CONTENT_USER_MB` | 100 | Space per account |
| `CONTENT_TOTAL_MB` | 5000 | Space for all accounts together |
| `CONTENT_DAILY_UPLOADS` | 30 | Uploads a day per account |
| `CONTENT_USER_LINKS` | 200 | Pictures an account may share that stay on another host |
| `CONTENT_AUTO_HIDE_REPORTS` | 3 | Reports after which an item is hidden until you decide. 0 = never |

Administrators have no quota. 0 means no limit, except for the size of a file.

## Moderating

The admin panel's **Content** tab lists items that were reported, items that wait for review, and all items. You can show, hide (with a reason its owner sees) or delete one. **Delete and block** also refuses the same file from then on.

Games keep the copies they made. Hiding or deleting an item only stops new ones.

## Links to files elsewhere

A user can share a picture that stays on Dropbox or their own server. Central downloads it once to check it and keeps only a thumbnail, its size and its SHA-256 checksum. It looks at each link daily. A changed file leaves the list at once, an unreachable one after 3 days.

- Your server needs outgoing `https` access for this. It never asks private or local addresses.
- GM servers download the file from its host and compare it with the checksum. If that doesn't work, Central passes the file on, so some traffic can still go through your server.
