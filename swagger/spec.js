'use strict';

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'NordvikManager Central Server',
    version: '1.0.0',
    description:
      'Central authentication, game session management, and WebRTC signaling server.\n\n' +
      '**Auth:** Login via `POST /api/user/login` — the server sets an `Authorization` HttpOnly cookie automatically. ' +
      'All protected endpoints read that cookie. Use the **Authorize** button below to set it for Swagger requests.\n\n' +
      '**Errors:** every answer that is not a success is JSON `{ "error": "<what went wrong and what to do>" }`. ' +
      'A 400 from input checks also carries `errors: [{ path, msg }]`, one per field. A body that is not JSON is a 400 ' +
      '(malformed) or 415 (another content type); an unknown /api path a 404; a server fault a 500 with a `reference` ' +
      'that is also in the server log.',
  },
  servers: [{ url: '/', description: 'This server' }],

  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'Authorization',
        description: 'JWT access token set automatically on login',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        properties: { error: { type: 'string' } },
      },
      ValidationErrors: {
        type: 'object',
        properties: {
          errors: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                msg: { type: 'string' },
                path: { type: 'string' },
                location: { type: 'string' },
              },
            },
          },
        },
      },
      UserInfo: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          admin: { type: 'boolean' },
          userName: { type: 'string' },
          email: { type: 'string', nullable: true },
          nickname: { type: 'string', nullable: true },
          createdAt: { type: 'string' },
        },
      },
      PublicProfile: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          userName: { type: 'string' },
          nickname: { type: 'string', nullable: true },
          createdAt: { type: 'string' },
        },
      },
      UserListItem: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          userName: { type: 'string' },
          email: { type: 'string', nullable: true },
          admin: { type: 'boolean' },
          nickname: { type: 'string', nullable: true },
          avatarUrl: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      PaginatedUsers: {
        type: 'object',
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/UserListItem' } },
          page: { type: 'integer' },
          total: { type: 'integer' },
          count: { type: 'integer' },
        },
      },
      InviteItem: {
        type: 'object',
        properties: {
          key: { type: 'string', format: 'uuid' },
          created_by: { type: 'string', format: 'uuid' },
          expires_at: { type: 'string', format: 'date-time' },
          used: { type: 'integer', enum: [0, 1], description: '1 once every use is taken' },
          max_uses: { type: 'integer', nullable: true, description: 'Accounts the key can register; null = unlimited' },
          use_count: { type: 'integer', description: 'Accounts registered with it so far' },
        },
      },
      PaginatedInvites: {
        type: 'object',
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/InviteItem' } },
          page: { type: 'integer' },
          total: { type: 'integer' },
          count: { type: 'integer' },
        },
      },
      GameSession: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          summary: { type: 'string', nullable: true },
          description: { type: 'string', nullable: true },
          imageData: { type: 'string', nullable: true, description: 'Base64 image' },
          passwordRequired: { type: 'boolean' },
          isPublic: { type: 'boolean' },
          ownerId: { type: 'string', format: 'uuid' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      PaginatedGameSessions: {
        type: 'object',
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/GameSession' } },
          page: { type: 'integer' },
          total: { type: 'integer' },
          count: { type: 'integer' },
        },
      },
      SignalingPeer: {
        type: 'object',
        properties: {
          socketId: { type: 'string' },
          userId: { type: 'string', format: 'uuid' },
          username: { type: 'string' },
          role: { type: 'string', enum: ['gm', 'player'] },
        },
      },
      SignalingSession: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', format: 'uuid' },
          peers: { type: 'array', items: { $ref: '#/components/schemas/SignalingPeer' } },
        },
      },
    },
  },

  security: [{ cookieAuth: [] }],

  tags: [
    { name: 'Auth', description: 'Login, logout, token refresh' },
    { name: 'Users', description: 'User account management (admin only where noted)' },
    { name: 'Account', description: 'Your own account (the /profile page), public profiles and password recovery' },
    { name: 'Invites', description: 'Invite code management (admin only)' },
    { name: 'Game Sessions', description: 'Game session management' },
    { name: 'WebRTC', description: 'Active signaling session info (Socket.io handles actual signaling)' },
    { name: 'Addons', description: 'The public addon registry and readmes (for the /addons page)' },
  ],

  paths: {
    // ── ADDONS ─────────────────────────────────────────────────────────
    '/api/addons': {
      get: {
        tags: ['Addons'],
        summary: 'The addon registry: categories and addons',
        description: "Fetched from ADDON_REGISTRY_URL and cached for 10 minutes. 502 when it can't be read and nothing is cached.",
        security: [],
        responses: {
          200: { description: '{ categories: [{ key, name, description }], addons: [{ key, name, description, version, minAppVersion, author, license, repositoryUrl, releaseUrl, readme, categories, dependencies }] }' },
          502: { description: "The registry couldn't be read" },
        },
      },
    },
    '/api/addons/{key}/readme': {
      get: {
        tags: ['Addons'],
        summary: "An addon's markdown readme",
        description: 'Read from the URL in its registry entry (a markdown file on raw.githubusercontent.com), at most 512 KB, cached for 10 minutes.',
        security: [],
        parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: '{ key, url, markdown }' },
          404: { description: 'No such addon, or it has no readme' },
          502: { description: "The readme couldn't be read" },
        },
      },
    },

    // ── CONTENT ────────────────────────────────────────────────────────
    '/api/content': {
      get: {
        tags: ['Content'],
        summary: 'Shared images and property packs, newest first',
        description: 'For signed-in, trusted accounts (403 `not_trusted` otherwise). `status` other than published: with `mine=true`, or for administrators.',
        parameters: [
          { name: 'type', in: 'query', schema: { type: 'string', enum: ['map', 'portrait', 'token', 'property_pack'] } },
          { name: 'q', in: 'query', description: 'Words in the title, author or tags', schema: { type: 'string' } },
          { name: 'tag', in: 'query', schema: { type: 'string' } },
          { name: 'mine', in: 'query', schema: { type: 'boolean' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['draft', 'pending', 'published', 'hidden', 'all'] } },
          { name: 'page', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { 200: { description: '{ data: [item], page, total, count, pageSize }' }, 403: { description: 'Not a trusted account' } },
      },
      post: {
        tags: ['Content'],
        summary: 'Upload an image or a property pack (its bytes are the body)',
        description: 'Answers with a draft that only its owner sees; POST its details to /api/content/{id}/update to share it. Refusals carry a `code`: uploads_off, not_permitted, uploads_blocked, too_big, bad_image, bad_pack, duplicate, blocked, user_full, server_full, busy, no_images.',
        requestBody: { required: true, content: { 'image/*': { schema: { type: 'string', format: 'binary' } }, 'application/octet-stream': { schema: { type: 'string', format: 'binary', description: 'A property pack: { format: "nordvik-property-pack", version: 1, template, entries: [{ name, properties: { name: text } }] }' } } } },
        responses: {
          201: { description: 'The draft' },
          400: { description: "Not a still PNG, JPEG or WebP, or it's damaged; or a pack with anything but names and texts" },
          403: { description: 'This account may not upload, or an administrator removed this image' },
          409: { description: 'Already uploaded, or no room left' },
          413: { description: 'Over CONTENT_MAX_FILE_MB' },
          429: { description: 'Over CONTENT_DAILY_UPLOADS' },
          503: { description: "Another upload is running, or the server can't process images" },
        },
      },
    },
    '/api/content/link': {
      post: {
        tags: ['Content'],
        summary: 'Share an image that stays at an https address elsewhere',
        description: "The file is downloaded once, checked as an uploaded one, and kept only as a thumbnail, size and SHA-256. Answers with a draft, as an upload does. It's looked at daily: a changed file, or one unreachable for 3 days, leaves the list. Refusals as for an upload, and bad_link, link_unreachable, links_full.",
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', maxLength: 1000 } } } } } },
        responses: { 201: { description: 'The draft' }, 400: { description: 'Not a public https address of an image' }, 409: { description: 'Already shared, or over CONTENT_USER_LINKS' }, 502: { description: "The address doesn't answer with the file" } },
      },
    },
    '/api/content/{id}/relink': {
      post: {
        tags: ['Content'],
        summary: "Look at a link again now, or at a new address for it, and take the file that's there (its owner or an admin)",
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { url: { type: 'string', maxLength: 1000 } } } } } },
        responses: { 200: { description: 'The item' }, 400: { description: "Not a link, or not an image" }, 502: { description: "The address doesn't answer with the file" } },
      },
    },
    '/api/content/options': {
      get: {
        tags: ['Content'],
        summary: 'Whether this account may upload, its space, the types and licences',
        responses: { 200: { description: '{ mayUpload, reason, usedBytes, quotaBytes, maxFileBytes, links, maxLinks, types, licences: [{ key, name, needsAuthor }], reportReasons: [{ key, name }] } and, for administrators, uploads (CONTENT_UPLOADS) and waiting: { reported, pending }' } },
      },
    },
    '/api/content/reports': {
      get: {
        tags: ['Content'],
        summary: 'Items with open reports, whatever their state (admin)',
        parameters: [{ name: 'page', in: 'query', schema: { type: 'integer' } }],
        responses: { 200: { description: '{ data: [item with reports: [{ reason, text, createdAt, reporter }]], page, total, count, pageSize }' } },
      },
    },
    '/api/content/{id}/report': {
      post: {
        tags: ['Content'],
        summary: 'Report an item to the administrators',
        description: 'Once per person and item, 20 a day. After CONTENT_AUTO_HIDE_REPORTS reports the item is hidden until an administrator decides.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: {
          reason: { type: 'string', enum: ['copyright', 'details', 'unsuitable', 'other'] },
          text: { type: 'string', maxLength: 1000, description: 'Required with the reason other' },
        } } } } },
        responses: { 200: { description: 'Reported' }, 400: { description: 'Your own item, or no explanation' }, 409: { description: 'Already reported by you, or not shared' } },
      },
    },
    '/api/content/setmayupload': {
      post: {
        tags: ['Content'],
        summary: 'Allow or stop an account uploading (admin)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['userID', 'mayUpload'], properties: { userID: { type: 'string' }, mayUpload: { type: 'boolean' } } } } } },
        responses: { 200: { description: 'Saved' }, 404: { description: 'No such user' } },
      },
    },
    '/api/content/{id}': {
      get: {
        tags: ['Content'],
        summary: 'One item',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: '{ id, type, title, description, tags, licence, author, sourceUrl, format, size, width, height, sha256, owner: { id, name, userName }, createdAt }; a property pack also has template (its key) and entries (how many cards), an image kept elsewhere link: { url, state, checkedAt }; and, for its owner and administrators, status and statusReason' }, 404: { description: 'No such item, or not shared' } },
      },
      delete: {
        tags: ['Content'],
        summary: 'Delete an item and its files (its owner or an admin)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'block', in: 'query', description: "Admins: the same file can't be uploaded again", schema: { type: 'boolean' } },
        ],
        responses: { 200: { description: 'Deleted' }, 403: { description: 'Not yours' } },
      },
    },
    '/api/content/{id}/file': {
      get: {
        tags: ['Content'],
        summary: 'The image, or the property pack\'s JSON',
        description: "An image kept elsewhere is fetched, compared with what was shared, and passed on (100 a day per person). With CONTENT_S3_LINKS the answer is a redirect to a link that works for 5 minutes, except for scripts in a page.",
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'image/png, image/jpeg, image/webp or application/json' }, 302: { description: 'To the file in the S3 bucket (CONTENT_S3_LINKS)' }, 304: { description: 'Unchanged (If-None-Match)' }, 404: { description: 'No such item, or not shared' }, 410: { description: 'link_changed: another file is at the address now' }, 502: { description: 'link_unreachable' } },
      },
    },
    '/api/content/{id}/thumbnail': {
      get: {
        tags: ['Content'],
        summary: 'A WebP preview, at most 480 px a side',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'image/webp' }, 304: { description: 'Unchanged (If-None-Match)' }, 404: { description: 'No such item, or not shared' } },
      },
    },
    '/api/content/{id}/update': {
      post: {
        tags: ['Content'],
        summary: 'Set the details (its owner or an admin); shares a draft',
        description: 'Sends all details each time. A draft needs mayShare: true, and becomes published, or pending when CONTENT_REVIEW asks for a look first.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['title', 'type', 'licence'], properties: {
          title: { type: 'string', maxLength: 100 },
          type: { type: 'string', enum: ['map', 'portrait', 'token', 'property_pack'], description: 'property_pack for a pack, and only for one' },
          licence: { type: 'string', enum: ['cc0', 'cc-by-4.0', 'cc-by-sa-4.0', 'cc-by-nc-4.0', 'own-free-use'] },
          author: { type: 'string', maxLength: 100, description: 'Required by the CC BY licences' },
          description: { type: 'string', maxLength: 2000 },
          sourceUrl: { type: 'string', maxLength: 500 },
          tags: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 30 } },
          mayShare: { type: 'boolean' },
        } } } } },
        responses: { 200: { description: 'The item' }, 400: { description: 'A detail is missing or not valid' }, 403: { description: 'Not yours' } },
      },
    },
    '/api/content/{id}/status': {
      post: {
        tags: ['Content'],
        summary: 'Show or hide an item, closing its reports (admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['published', 'hidden'] }, reason: { type: 'string', maxLength: 500 }, sha256: { type: 'string', description: 'Of the file the admin saw' }, updatedAt: { type: 'string', description: 'As in the item the admin saw' } } } } } },
        responses: { 200: { description: 'The item' }, 409: { description: 'Still a draft, or changed since the admin saw it (changed_since)' } },
      },
    },

    // ── AUTH ───────────────────────────────────────────────────────────
    '/api/user/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login',
        description: 'Validates credentials and sets the `Authorization` HttpOnly cookie.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['UserName', 'password'],
                properties: {
                  UserName: { type: 'string', example: 'admin' },
                  password: { type: 'string', format: 'password', example: 'secret' },
                  refreshMode: { type: 'string', enum: ['cookie'], description: '"cookie": the refresh token is set as the httpOnly `nm_refresh` cookie (path /api/user) instead of returned in the body.' },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Login successful — cookie set; refresh token returned (or set as the nm_refresh cookie in cookie mode)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { refreshToken: { type: 'string', format: 'uuid' } },
                },
              },
            },
          },
          401: { description: 'Invalid credentials', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },

    '/api/user/checklogin': {
      get: {
        tags: ['Auth'],
        summary: 'Check login',
        description: 'Returns 200 if the JWT cookie is valid.',
        responses: {
          200: { description: 'Authenticated' },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/api/user/logout': {
      get: {
        tags: ['Auth'],
        summary: 'Logout (GET or POST)',
        description: 'Ends every session of the user (refresh tokens, GM tickets and access tokens) and clears both cookies. Needs no valid access token: with only the nm_refresh cookie left, its owner is signed out. Always 200.',
        responses: {
          200: { description: 'Logged out' },
        },
      },
    },

    '/api/user/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Refresh access token',
        description: 'Exchanges a refresh token — from the body, or the nm_refresh cookie — for a new access token (cookie) and a new refresh token (body, or the cookie in cookie mode).',
        security: [],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  refreshToken: { type: 'string', format: 'uuid' },
                  refreshMode: { type: 'string', enum: ['cookie'] },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'New tokens issued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { refreshToken: { type: 'string', format: 'uuid' } },
                },
              },
            },
          },
          401: { description: 'Invalid or expired refresh token', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },

    // ── USERS ──────────────────────────────────────────────────────────
    '/api/user/userinfo': {
      get: {
        tags: ['Users'],
        summary: 'Get current user info',
        responses: {
          200: { description: 'User info', content: { 'application/json': { schema: { $ref: '#/components/schemas/UserInfo' } } } },
          401: { description: 'Not authenticated' },
          404: { description: 'User not found' },
        },
      },
    },

    '/api/user/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register with invite code',
        description: 'Creates a new player account. Requires a valid invite code.',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['UserName', 'password', 'confirmPassword', 'inviteCode'],
                properties: {
                  UserName: { type: 'string', pattern: '^[a-zA-Z0-9_]+$', maxLength: 100 },
                  password: { type: 'string', format: 'password', minLength: 6 },
                  confirmPassword: { type: 'string', format: 'password' },
                  email: { type: 'string', format: 'email' },
                  inviteCode: { type: 'string', format: 'uuid' },
                },
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Registered — cookie set, refresh token returned',
            content: { 'application/json': { schema: { type: 'object', properties: { refreshToken: { type: 'string' } } } } },
          },
          400: { description: 'Validation error or invalid invite', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          409: { description: 'Username or email already taken' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },

    '/api/user/CheckRegistrationKey': {
      get: {
        tags: ['Auth'],
        summary: 'Validate invite code',
        security: [],
        parameters: [{ name: 'key', in: 'query', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Invite is valid' },
          400: { description: 'Invalid or expired invite' },
        },
      },
    },

    '/api/user/users': {
      get: {
        tags: ['Users'],
        summary: 'List all users (admin)',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 }, description: 'Anything but a whole number from 1 up is page 1.' },
          { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 }, description: 'Only users whose username or email contains this.' },
        ],
        responses: {
          200: { description: 'Paginated user list', content: { 'application/json': { schema: { $ref: '#/components/schemas/PaginatedUsers' } } } },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
        },
      },
    },

    '/api/user/deleteuser': {
      delete: {
        tags: ['Users'],
        summary: 'Delete a user (admin)',
        parameters: [{ name: 'userID', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Deleted' },
          400: { description: 'Cannot delete own account' },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
          404: { description: 'User not found' },
          409: { description: 'The last admin cannot be deleted' },
        },
      },
    },

    '/api/user/createuser': {
      post: {
        tags: ['Users'],
        summary: 'Create a user directly (admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userName', 'password'],
                properties: {
                  userName: { type: 'string', pattern: '^[a-zA-Z0-9_]+$' },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', format: 'password', minLength: 6 },
                  isAdmin: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'User created', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } } },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
          409: { description: 'Username already taken' },
        },
      },
    },

    '/api/user/updateuser': {
      post: {
        tags: ['Users'],
        summary: 'Change a user (admin)',
        description: 'A field left out is kept; email or nickname sent empty is cleared.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
                type: 'object',
                required: ['userID'],
                properties: {
                  userID: { type: 'string', format: 'uuid' },
                  userName: { type: 'string', pattern: '^[a-zA-Z0-9_]+$' },
                  email: { type: 'string', format: 'email' },
                  nickname: { type: 'string', maxLength: 50 },
                },
              } } },
        },
        responses: {
          200: { description: 'The updated user', content: { 'application/json': { schema: { $ref: '#/components/schemas/UserListItem' } } } },
          403: { description: 'Admin required' },
          404: { description: 'User not found' },
          409: { description: 'Username or email already in use' },
        },
      },
    },

    '/api/user/profile': {
      get: {
        tags: ['Account'],
        summary: "Someone's public profile (no auth)",
        parameters: [{ name: 'userId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Public profile (never the email)', content: { 'application/json': { schema: { $ref: '#/components/schemas/PublicProfile' } } } },
          404: { description: 'User not found' },
        },
      },
    },

    '/api/user/account/nickname': {
      post: {
        tags: ['Account'],
        summary: 'Set your nickname (empty removes it)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { nickname: { type: 'string', maxLength: 50 } } } } } },
        responses: { 200: { description: '{ nickname }' }, 401: { description: 'Not authenticated' } },
      },
    },

    '/api/user/account/email': {
      post: {
        tags: ['Account'],
        summary: 'Change your email (empty removes it)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword'], properties: { email: { type: 'string', format: 'email' }, currentPassword: { type: 'string', format: 'password' } } } } } },
        responses: { 200: { description: '{ email }' }, 401: { description: 'Not authenticated, or wrong current password' }, 409: { description: 'Email already in use' } },
      },
    },

    '/api/user/account/password': {
      post: {
        tags: ['Account'],
        summary: 'Change your password',
        description: 'Ends every other session; this client gets new tokens, as login hands them out (refreshMode "cookie" supported).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string', format: 'password' }, newPassword: { type: 'string', format: 'password', minLength: 6 }, refreshMode: { type: 'string', enum: ['cookie'] } } } } } },
        responses: { 200: { description: 'New tokens' }, 401: { description: 'Not authenticated, or wrong current password' } },
      },
    },

    '/api/user/settrusted': {
      post: {
        tags: ['Account'],
        summary: 'Let an account create games, or refuse it (admin)',
        description: 'true: also without a confirmed email. false: never, and no TURN for its games.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['userID', 'trusted'], properties: { userID: { type: 'string' }, trusted: { type: 'boolean' } } } } } },
        responses: { 200: { description: 'Saved' }, 403: { description: 'Not an admin' }, 404: { description: 'User not found' } },
      },
    },

    '/api/user/account/email/resend': {
      post: {
        tags: ['Account'],
        summary: 'Mail the confirmation link again',
        description: 'For the address waiting, or the one in use if it was never confirmed. At most 3 mails a day to one address.',
        responses: { 200: { description: '{ email, emailConfirmed, pendingEmail }' }, 404: { description: 'This server sends no mail' }, 409: { description: 'Nothing to confirm' }, 429: { description: 'No more mails today' } },
      },
    },

    '/api/user/confirmemail': {
      post: {
        tags: ['Account'],
        summary: 'Confirm an email with a mailed token (no auth)',
        description: 'The link (PUBLIC_URL/profile/confirm#token=...) is good for 48 hours, once, and only the newest one works.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['token'], properties: { token: { type: 'string' } } } } } },
        responses: { 200: { description: '{ userName, email }' }, 400: { description: 'Invalid or expired token' }, 409: { description: 'Another account confirmed this address' } },
      },
    },

    '/api/user/account/delete': {
      post: {
        tags: ['Account'],
        summary: 'Delete your own account',
        description: 'Your games go with it; signaling sockets are dropped; the cookies are cleared. The last admin cannot.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword'], properties: { currentPassword: { type: 'string', format: 'password' } } } } } },
        responses: { 200: { description: 'Deleted' }, 401: { description: 'Wrong current password' }, 409: { description: 'You are the last admin' } },
      },
    },

    '/api/user/forgotpassword': {
      post: {
        tags: ['Account'],
        summary: 'Mail a password reset link (no auth, 5 an hour)',
        description: 'The same answer whatever the account. The link (PUBLIC_URL/profile/reset#token=...) is good for one hour, once. 404 while recovery is not set up (/api/meta passwordRecovery).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['login'], properties: { login: { type: 'string', description: 'Username or email' } } } } } },
        responses: { 200: { description: '{ message }' }, 404: { description: 'Password recovery not set up' }, 429: { description: 'Too many attempts' } },
      },
    },

    '/api/user/resetpasswordtoken': {
      post: {
        tags: ['Account'],
        summary: 'Set a new password with a mailed reset token (no auth)',
        description: 'Uses the token up and ends every session of the account.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['token', 'newPassword'], properties: { token: { type: 'string' }, newPassword: { type: 'string', format: 'password', minLength: 6 } } } } } },
        responses: { 200: { description: 'Password set' }, 400: { description: 'Invalid or expired token' } },
      },
    },

    '/api/user/resetpassword': {
      post: {
        tags: ['Users'],
        summary: 'Reset a user password (admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userID', 'newPassword'],
                properties: {
                  userID: { type: 'string', format: 'uuid' },
                  newPassword: { type: 'string', format: 'password', minLength: 6 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Password updated, all refresh tokens revoked' },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
          404: { description: 'User not found' },
        },
      },
    },

    '/api/user/toggleadmin': {
      post: {
        tags: ['Users'],
        summary: 'Set admin status for a user (admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['userID', 'isAdmin'],
                properties: {
                  userID: { type: 'string', format: 'uuid' },
                  isAdmin: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Updated' },
          400: { description: 'Cannot change own admin status' },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
          404: { description: 'User not found' },
          409: { description: 'The last admin cannot be demoted' },
        },
      },
    },

    '/api/user/GetUserNameById': {
      get: {
        tags: ['Users'],
        summary: 'Get username by user ID',
        parameters: [{ name: 'id', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Username', content: { 'application/json': { schema: { type: 'object', properties: { userName: { type: 'string' } } } } } },
          401: { description: 'Not authenticated' },
          404: { description: 'User not found' },
        },
      },
    },

    '/api/user/KeyboardBindings': {
      get: {
        tags: ['Users'],
        summary: 'Get key bindings for current user',
        responses: {
          200: { description: 'Key bindings object', content: { 'application/json': { schema: { type: 'object', additionalProperties: { type: 'string' } } } } },
          401: { description: 'Not authenticated' },
        },
      },
      post: {
        tags: ['Users'],
        summary: 'Save key bindings for current user',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', additionalProperties: { type: 'string' } } } },
        },
        responses: {
          200: { description: 'Saved' },
          401: { description: 'Not authenticated' },
        },
      },
    },

    // ── INVITES ────────────────────────────────────────────────────────
    '/api/user/GenerateInvite': {
      get: {
        tags: ['Invites'],
        summary: 'Generate an invite code (admin)',
        parameters: [
          { name: 'hours', in: 'query', description: 'Validity in hours (1–720, default 24)', schema: { type: 'integer', default: 24 } },
          { name: 'uses', in: 'query', description: 'How many accounts the key can register (0 = unlimited, default 1)', schema: { type: 'integer', default: 1, minimum: 0, maximum: 10000 } },
        ],
        responses: {
          200: { description: 'Invite key', content: { 'application/json': { schema: { type: 'object', properties: { key: { type: 'string', format: 'uuid' } } } } } },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
        },
      },
    },

    '/api/user/invites': {
      get: {
        tags: ['Invites'],
        summary: 'List invite codes (admin)',
        parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', default: 1 } }],
        responses: {
          200: { description: 'Paginated invites', content: { 'application/json': { schema: { $ref: '#/components/schemas/PaginatedInvites' } } } },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
        },
      },
    },

    '/api/user/deleteinvite': {
      delete: {
        tags: ['Invites'],
        summary: 'Delete an invite code (admin)',
        parameters: [{ name: 'key', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Deleted' },
          401: { description: 'Not authenticated' },
          403: { description: 'Admin required' },
          404: { description: 'Invite not found' },
        },
      },
    },

    // ── GAME SESSIONS ──────────────────────────────────────────────────
    '/api/gamelist/getgames': {
      get: {
        tags: ['Game Sessions'],
        summary: 'List game sessions for current user',
        description: 'Returns sessions the user owns or has joined.',
        responses: {
          200: { description: 'Session list', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/GameSession' } } } } },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/api/gamelist/updategame': {
      post: {
        tags: ['Game Sessions'],
        summary: "Update a session's listed details",
        description: 'Sent by the GM backend when it starts the session, so the list players see stays current. Owner or admin only. The password is not changed; a detail left out is cleared.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sessionId', 'name'],
                properties: {
                  sessionId: { type: 'string', format: 'uuid' },
                  name: { type: 'string', maxLength: 200 },
                  summary: { type: 'string', maxLength: 500 },
                  description: { type: 'string', maxLength: 5000 },
                  image: { type: 'string', description: 'Cover image as a data URL. Over 2 MB it is ignored, the stored one stays, and the answer has a `warning`' },
                  isPublic: { type: 'boolean', default: false },
                  password: { type: 'string', maxLength: 128, description: 'Optional. Replaces the game password (and makes the game password-protected); left out, the stored one is kept.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Session updated', content: { 'application/json': { schema: { $ref: '#/components/schemas/GameSession' } } } },
          400: { description: 'Validation error' },
          401: { description: 'Not authenticated' },
          403: { description: 'Not the owner, public games are not allowed on this server, or the account may not make a game public ({ error, code })' },
          404: { description: 'Session not found' },
        },
      },
    },

    '/api/gamelist/addgame': {
      post: {
        tags: ['Game Sessions'],
        summary: 'Create a game session',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', maxLength: 200 },
                  summary: { type: 'string', maxLength: 500 },
                  description: { type: 'string', maxLength: 5000 },
                  image: { type: 'string', description: 'Cover image as a data URL. Over 2 MB it is left out, and the answer has a `warning`' },
                  passwordRequired: { type: 'boolean', default: false },
                  password: { type: 'string', format: 'password' },
                  isPublic: { type: 'boolean', default: false, description: 'List this session in the public game browser. Requires ALLOW_PUBLIC_GAMES to be enabled on the server.' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Session created', content: { 'application/json': { schema: { $ref: '#/components/schemas/GameSession' } } } },
          400: { description: 'Validation error' },
          401: { description: 'Not authenticated' },
          403: { description: 'Public games are not allowed on this server, or the account may not create games: { error, code }, code confirm_email, not_trusted or hosting_blocked' },
          409: { description: 'The account has MAX_GAMES_PER_ACCOUNT games (code too_many_games)' },
          429: { description: 'MAX_NEW_GAMES_PER_DAY reached (code too_many_new_games)' },
        },
      },
    },

    '/api/gamelist/publicgames': {
      get: {
        tags: ['Game Sessions'],
        summary: 'Browse public game sessions',
        description:
          'Returns paginated public sessions that have an active GM WebRTC channel. ' +
          'Each candidate is verified with a live ping to the GM backend before being included. ' +
          'Only available when `ALLOW_PUBLIC_GAMES=true` on the server (sessions can still be fetched even if the flag was later disabled).',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1, minimum: 1 }, description: 'Page number' },
          { name: 'count', in: 'query', schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 }, description: 'Results per page' },
        ],
        responses: {
          200: { description: 'Paginated public sessions', content: { 'application/json': { schema: { $ref: '#/components/schemas/PaginatedGameSessions' } } } },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/api/gamelist/signalingticket': {
      post: {
        tags: ['Game Sessions'],
        summary: 'Get a GM signaling ticket for a session',
        description: 'Sent by the GM backend when it starts the session. The ticket lets it authenticate to signaling as GM of this one session (as the `token` of `authenticate`) for as long as a refresh token lives, so its socket can reconnect after the access token expired. It is not an access token. Owner only.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sessionId'],
                properties: { sessionId: { type: 'string', format: 'uuid' } },
              },
            },
          },
        },
        responses: {
          200: { description: 'Ticket issued', content: { 'application/json': { schema: { type: 'object', properties: { ticket: { type: 'string' } } } } } },
          400: { description: 'Validation error' },
          401: { description: 'Not authenticated' },
          403: { description: 'Not the owner' },
          404: { description: 'Session not found' },
        },
      },
    },
    '/api/gamelist/join': {
      post: {
        tags: ['Game Sessions'],
        summary: 'Join a game session',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['gameID'],
                properties: {
                  gameID: { type: 'string', format: 'uuid' },
                  password: { type: 'string', format: 'password', description: 'Required if session is password-protected' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Joined' },
          400: { description: 'Already owner or password missing' },
          401: { description: 'Not authenticated or wrong password' },
          404: { description: 'Session not found' },
          409: { description: 'Already joined' },
        },
      },
    },

    '/api/gamelist/DeleteGame': {
      delete: {
        tags: ['Game Sessions'],
        summary: 'Delete a game session',
        description: 'Owner or admin only.',
        parameters: [{ name: 'gameId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Deleted' },
          401: { description: 'Not authenticated' },
          403: { description: 'Not the owner' },
          404: { description: 'Session not found' },
        },
      },
    },

    '/api/gamelist/GetFeaturedAddons': {
      get: {
        tags: ['Game Sessions'],
        summary: 'Get featured addons list',
        responses: {
          200: { description: 'Array of featured addons', content: { 'application/json': { schema: { type: 'array', items: {} } } } },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/api/gamelist/versioninfo': {
      get: {
        tags: ['Game Sessions'],
        summary: 'Get version info',
        responses: {
          200: {
            description: 'Version info',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    isUpdateAvailable: { type: 'boolean' },
                    currentVersion: { type: 'string' },
                    latestVersion: { type: 'string' },
                  },
                },
              },
            },
          },
          401: { description: 'Not authenticated' },
        },
      },
    },

    // ── WEBRTC ─────────────────────────────────────────────────────────
    '/api/ice-servers': {
      get: {
        tags: ['WebRTC'],
        summary: 'ICE servers for a WebRTC peer connection',
        description:
          'Returns an `RTCIceServer[]` usable as-is in `RTCPeerConnection`. When TURN is configured ' +
          '(`TURN_URLS` + `TURN_SECRET`), it includes a TURN entry with short-lived coturn ' +
          '`use-auth-secret` credentials (`username` = `<expiry>:<userId>`). `ttl` is the credential ' +
          'lifetime in seconds, or null without TURN.',
        responses: {
          200: {
            description: 'ICE configuration',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    iceServers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          urls: { type: 'array', items: { type: 'string' }, example: ['turn:turn.example.com:3478?transport=udp'] },
                          username: { type: 'string', example: '1767226200:3f1c…' },
                          credential: { type: 'string' },
                        },
                      },
                    },
                    ttl: { type: 'integer', nullable: true, example: 86400 },
                  },
                },
              },
            },
          },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/webrtc/sessions': {
      get: {
        tags: ['WebRTC'],
        summary: 'List active signaling sessions',
        description: 'Returns in-memory state of all currently connected WebRTC sessions.',
        responses: {
          200: {
            description: 'Active sessions',
            content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/SignalingSession' } } } },
          },
          401: { description: 'Not authenticated' },
        },
      },
    },

    '/webrtc/sessions/{sessionId}/peers': {
      get: {
        tags: ['WebRTC'],
        summary: 'List peers in a signaling session',
        parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: {
            description: 'Connected peers',
            content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/SignalingPeer' } } } },
          },
          401: { description: 'Not authenticated' },
          404: { description: 'No active signaling session found' },
        },
      },
    },
  },
};

module.exports = spec;
