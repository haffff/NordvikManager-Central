'use strict';

// ── Helpers ──────────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

function toast(msg, type = 'ok') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `show ${type}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = ''; }, 3000);
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function request(method, path, body) {
  const opts = { method, credentials: 'include', headers: {} };
  if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  return fetch(path, opts);
}

// The access token lasts 15 minutes; the refresh token is an httpOnly cookie (login asks
// for refreshMode "cookie"). On a 401 the panel refreshes once and tries again, so it
// keeps working for as long as the refresh token does.
let refreshing = null;
function refreshSession() {
  refreshing ??= request('POST', '/api/user/refresh', { refreshMode: 'cookie' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function api(method, path, body) {
  const res = await request(method, path, body);
  if (res.status !== 401 || path.startsWith('/api/user/login') || path.startsWith('/api/user/refresh')) return res;
  if (!(await refreshSession())) return res;
  return request(method, path, body);
}

async function errorText(res, fallback) {
  const j = await res.json().catch(() => ({}));
  return j.error || (j.errors && j.errors[0] && `${j.errors[0].path}: ${j.errors[0].msg}`) || fallback;
}

// ── Auth / init ───────────────────────────────────────────────────────────────

let currentUser = null;

async function checkAuth() {
  const res = await api('GET', '/api/user/checklogin');
  if (!res.ok) return false;
  const info = await (await api('GET', '/api/user/userinfo')).json();
  currentUser = info;
  return info.admin;
}

async function init() {
  const isAdmin = await checkAuth();
  if (isAdmin) {
    showApp();
  } else {
    $('login-screen').style.display = 'flex';
  }
}

function showApp() {
  $('login-screen').style.display = 'none';
  $('app').style.display = 'flex';
  $('header-who').textContent = currentUser ? `Logged in as ${currentUser.userName}` : '';
  loadWaiting().then(() => loadUsers(1));
}

// ── Login ─────────────────────────────────────────────────────────────────────

$('login-btn').addEventListener('click', doLogin);
$('login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });

async function doLogin() {
  const user = $('login-user').value.trim();
  const pass = $('login-pass').value;
  $('login-error').textContent = '';
  if (!user || !pass) { $('login-error').textContent = 'Enter username and password.'; return; }

  $('login-btn').disabled = true;
  const res = await api('POST', '/api/user/login', { UserName: user, password: pass, refreshMode: 'cookie' });
  $('login-btn').disabled = false;

  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    $('login-error').textContent = j.error || 'Login failed.';
    return;
  }

  // verify admin
  const info = await (await api('GET', '/api/user/userinfo')).json();
  if (!info.admin) {
    $('login-error').textContent = 'Access denied — admin account required.';
    await api('POST', '/api/user/logout');
    return;
  }
  currentUser = info;
  showApp();
}

// ── Logout ────────────────────────────────────────────────────────────────────

$('logout-btn').addEventListener('click', async () => {
  await api('POST', '/api/user/logout');
  currentUser = null;
  $('app').style.display = 'none';
  $('login-screen').style.display = 'flex';
  $('login-pass').value = '';
});

// ── Tabs ──────────────────────────────────────────────────────────────────────

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    const panel = $(`tab-${btn.dataset.tab}`);
    panel.classList.add('active');
    if (btn.dataset.tab === 'users') loadUsers(1);
    if (btn.dataset.tab === 'invites') loadInvites(1);
    if (btn.dataset.tab === 'content') openContentTab();
  });
});

// ── Users ─────────────────────────────────────────────────────────────────────

let userPage = 1;
let userQuery = '';
const PAGE_SIZE = 10;
const isSelf = (id) => !!currentUser && currentUser.id === id;

async function loadUsers(page) {
  userPage = page;
  $('users-tbody').innerHTML = '<tr><td colspan="5" class="loading">Loading…</td></tr>';
  const q = userQuery ? `&q=${encodeURIComponent(userQuery)}` : '';
  const res = await api('GET', `/api/user/users?page=${page}${q}`);
  if (!res.ok) { $('users-tbody').innerHTML = '<tr><td colspan="5" class="loading">Failed to load.</td></tr>'; return; }
  const { data, total, newToday } = await res.json();
  $('users-new').textContent = newToday ? `${newToday} new in the last 24 hours` : '';
  // The last row of a later page was deleted: show the page before it.
  if (!data.length && page > 1) { loadUsers(page - 1); return; }
  renderUsers(data, total, page);
}

let searchTimer;
$('users-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    userQuery = $('users-search').value.trim();
    loadUsers(1);
  }, 250);
});

function renderUsers(users, total, page) {
  const tbody = $('users-tbody');
  if (!users.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="loading">No users found.</td></tr>';
    renderUsersPagination(total, page);
    return;
  }

  tbody.innerHTML = users.map((u) => `
    <tr data-id="${escHtml(u.id)}" data-name="${escHtml(u.userName)}">
      <td><strong>${escHtml(u.userName)}</strong>${isSelf(u.id) ? ' <span class="badge badge-dim">you</span>' : ''}${u.nickname ? `<br><span style="color:var(--text-dim); font-size:.8rem">${escHtml(u.nickname)}</span>` : ''}</td>
      <td>${emailCell(u)}</td>
      <td>
        ${u.admin
          ? '<span class="badge badge-gold">Admin</span>'
          : `<span class="badge badge-dim">User</span> ${trustBadge(u)}`}
      </td>
      <td style="color:var(--text-dim); font-size:.8rem">${fmtDate(u.createdAt)}</td>
      <td>
        <div style="display:flex;gap:.4rem;flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm edit-user-btn" data-id="${escHtml(u.id)}">
            Edit
          </button>
          <button class="btn btn-ghost btn-sm toggle-admin-btn"
            data-id="${escHtml(u.id)}" data-admin="${u.admin}"
            ${isSelf(u.id) ? 'disabled title="You cannot change your own role"' : ''}>
            ${u.admin ? 'Revoke Admin' : 'Make Admin'}
          </button>
          ${u.admin ? '' : `<button class="btn btn-ghost btn-sm trust-btn" data-id="${escHtml(u.id)}" data-trust="${!isTrusted(u)}">
            ${isTrusted(u) ? 'Block Hosting' : 'Trust'}
          </button>`}
          ${u.admin || contentUploads === 'off' ? '' : `<button class="btn btn-ghost btn-sm upload-btn" data-id="${escHtml(u.id)}" data-allow="${!mayUpload(u)}">
            ${mayUpload(u) ? 'Stop Uploads' : 'Allow Uploads'}
          </button>`}
          <button class="btn btn-ghost btn-sm games-btn" data-id="${escHtml(u.id)}">
            Games (${Number(u.games) || 0})
          </button>
          <button class="btn btn-ghost btn-sm reset-pw-btn"
            data-id="${escHtml(u.id)}" data-name="${escHtml(u.userName)}">
            Reset PW
          </button>
          <button class="btn btn-red btn-sm delete-user-btn"
            data-id="${escHtml(u.id)}" data-name="${escHtml(u.userName)}"
            ${isSelf(u.id) ? 'disabled title="Cannot delete yourself here"' : ''}>
            Delete
          </button>
        </div>
      </td>
    </tr>
  `).join('');

  // wire up buttons
  const byId = new Map(users.map((u) => [u.id, u]));
  tbody.querySelectorAll('.edit-user-btn').forEach((btn) => {
    btn.addEventListener('click', () => openEditModal(byId.get(btn.dataset.id)));
  });
  tbody.querySelectorAll('.toggle-admin-btn').forEach((btn) => {
    if (!btn.disabled) btn.addEventListener('click', () => toggleAdmin(btn.dataset.id, btn.dataset.admin === 'true'));
  });
  tbody.querySelectorAll('.trust-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTrusted(btn.dataset.id, btn.dataset.trust === 'true'));
  });
  tbody.querySelectorAll('.upload-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMayUpload(btn.dataset.id, btn.dataset.allow === 'true'));
  });
  tbody.querySelectorAll('.games-btn').forEach((btn) => {
    btn.addEventListener('click', () => openGamesModal(byId.get(btn.dataset.id)));
  });
  tbody.querySelectorAll('.reset-pw-btn').forEach((btn) => {
    btn.addEventListener('click', () => openResetModal(btn.dataset.id, btn.dataset.name));
  });
  tbody.querySelectorAll('.delete-user-btn').forEach((btn) => {
    if (!btn.disabled) btn.addEventListener('click', () => deleteUser(btn.dataset.id, btn.dataset.name));
  });

  renderUsersPagination(total, page);
}

// Trusted accounts may create games and use TURN for them (REQUIRE_TRUSTED_GM); one an
// admin blocked never may.
const isTrusted = (u) => u.trusted ?? u.emailConfirmed;

function trustBadge(u) {
  if (isTrusted(u)) return '<span class="badge badge-green" title="May create games">Trusted</span>';
  return u.trusted === false
    ? '<span class="badge badge-red" title="May not create games or use the relay">Hosting blocked</span>'
    : '<span class="badge badge-dim" title="May create games only while REQUIRE_TRUSTED_GM is off">Not trusted</span>';
}

async function setTrusted(id, trusted) {
  const res = await api('POST', '/api/user/settrusted', { userID: id, trusted });
  if (!res.ok) { toast(await errorText(res, 'Failed'), 'err'); return; }
  toast(trusted ? 'This account may create games.' : 'This account can no longer create games.', 'ok');
  loadUsers(userPage);
}

// Uploading shared content: an admin's decision, else what CONTENT_UPLOADS says for everyone.
const mayUpload = (u) => u.mayUpload ?? contentUploads === 'public';

async function setMayUpload(id, allow) {
  const res = await api('POST', '/api/content/setmayupload', { userID: id, mayUpload: allow });
  if (!res.ok) { toast(await errorText(res, 'Failed'), 'err'); return; }
  toast(allow ? 'This account may upload content.' : 'This account can no longer upload content.', 'ok');
  loadUsers(userPage);
}

// The address in use, then one waiting for its owner to open the mailed link.
function emailCell(u) {
  const dim = (text) => `<span style="color:var(--text-dim); font-size:.8rem">${text}</span>`;
  const lines = [];
  if (u.email) lines.push(escHtml(u.email) + (u.emailConfirmed ? '' : ` ${dim('not confirmed')}`));
  if (u.pendingEmail && u.pendingEmail !== u.email) lines.push(dim(`${escHtml(u.pendingEmail)} waiting`));
  return lines.join('<br>') || dim('—');
}

function renderUsersPagination(total, page) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  $('users-pagination').innerHTML =
    `<button class="btn btn-ghost btn-sm" ${page <= 1 ? 'disabled' : ''} id="uprev">← Prev</button>` +
    `<span>Page ${page} / ${pages} &nbsp;(${total} total)</span>` +
    `<button class="btn btn-ghost btn-sm" ${page >= pages ? 'disabled' : ''} id="unext">Next →</button>`;
  if (page > 1) $('uprev').addEventListener('click', () => loadUsers(page - 1));
  if (page < pages) $('unext').addEventListener('click', () => loadUsers(page + 1));
}

async function toggleAdmin(id, currentlyAdmin) {
  const res = await api('POST', '/api/user/toggleadmin', { userID: id, isAdmin: !currentlyAdmin });
  if (!res.ok) { toast(await errorText(res, 'Failed'), 'err'); return; }
  toast(currentlyAdmin ? 'Admin revoked.' : 'Admin granted.', 'ok');
  loadUsers(userPage);
}

async function deleteUser(id, name) {
  if (!confirm(`Delete user "${name}"? Their games and shared content go with them. This cannot be undone.`)) return;
  const res = await api('DELETE', `/api/user/deleteuser?userID=${encodeURIComponent(id)}`);
  if (!res.ok) { toast(await errorText(res, 'Failed'), 'err'); return; }
  toast('User deleted.', 'ok');
  loadUsers(userPage);
}

// ── Create user ───────────────────────────────────────────────────────────────

$('cu-btn').addEventListener('click', async () => {
  const userName = $('cu-username').value.trim();
  const email    = $('cu-email').value.trim();
  const password = $('cu-password').value;
  const isAdmin  = $('cu-admin').value === 'true';
  $('cu-error').textContent = '';

  if (!userName || !password) { $('cu-error').textContent = 'Username and password are required.'; return; }

  $('cu-btn').disabled = true;
  const res = await api('POST', '/api/user/createuser', { userName, email: email || undefined, password, isAdmin });
  $('cu-btn').disabled = false;

  if (!res.ok) {
    $('cu-error').textContent = await errorText(res, 'Failed to create user.');
    return;
  }
  toast('User created.', 'ok');
  $('cu-username').value = '';
  $('cu-email').value = '';
  $('cu-password').value = '';
  $('cu-admin').value = 'false';
  loadUsers(1);
});

// ── Edit user modal ───────────────────────────────────────────────────────────

let editTarget = null;

function openEditModal(user) {
  if (!user) return;
  editTarget = user;
  $('edit-username').value = user.userName || '';
  $('edit-email').value = user.email || '';
  $('edit-nickname').value = user.nickname || '';
  $('edit-error').textContent = '';
  $('edit-modal').classList.add('open');
  setTimeout(() => $('edit-username').focus(), 50);
}

const closeEditModal = () => $('edit-modal').classList.remove('open');
$('edit-cancel').addEventListener('click', closeEditModal);
$('edit-modal').addEventListener('click', (e) => { if (e.target === $('edit-modal')) closeEditModal(); });

$('edit-confirm').addEventListener('click', async () => {
  $('edit-error').textContent = '';
  // Only what changed is sent; an emptied email or nickname is cleared.
  const changes = { userID: editTarget.id };
  const userName = $('edit-username').value.trim();
  const email = $('edit-email').value.trim();
  const nickname = $('edit-nickname').value.trim();
  if (userName !== editTarget.userName) changes.userName = userName;
  if (email !== (editTarget.email || '')) changes.email = email;
  if (nickname !== (editTarget.nickname || '')) changes.nickname = nickname;
  if (Object.keys(changes).length === 1) { closeEditModal(); return; }

  $('edit-confirm').disabled = true;
  const res = await api('POST', '/api/user/updateuser', changes);
  $('edit-confirm').disabled = false;
  if (!res.ok) { $('edit-error').textContent = await errorText(res, 'Failed to save.'); return; }
  toast('User updated.', 'ok');
  closeEditModal();
  loadUsers(userPage);
});

// ── Reset password modal ──────────────────────────────────────────────────────

let resetTargetId = null;

function openResetModal(id, name) {
  resetTargetId = id;
  $('reset-username').textContent = name;
  $('reset-pw').value = '';
  $('reset-error').textContent = '';
  $('reset-modal').classList.add('open');
  setTimeout(() => $('reset-pw').focus(), 50);
}

$('reset-cancel').addEventListener('click', () => $('reset-modal').classList.remove('open'));
$('reset-modal').addEventListener('click', (e) => { if (e.target === $('reset-modal')) $('reset-modal').classList.remove('open'); });

$('reset-confirm').addEventListener('click', async () => {
  const pw = $('reset-pw').value;
  $('reset-error').textContent = '';
  if (!pw || pw.length < 6) { $('reset-error').textContent = 'Password must be at least 6 characters.'; return; }

  $('reset-confirm').disabled = true;
  const res = await api('POST', '/api/user/resetpassword', { userID: resetTargetId, newPassword: pw });
  $('reset-confirm').disabled = false;

  if (!res.ok) { $('reset-error').textContent = await errorText(res, 'Failed.'); return; }
  toast('Password reset.', 'ok');
  $('reset-modal').classList.remove('open');
});

// ── A user's games ────────────────────────────────────────────────────────────
// Every game the account has registered (GET /api/gamelist/registered), running or not:
// they all count toward its limit. Unlinking takes one off this server only.

let gamesOwner = null;
let unlinkTarget = null;

async function openGamesModal(user) {
  if (!user) return;
  gamesOwner = user;
  $('games-owner').textContent = user.userName;
  $('games-summary').textContent = '';
  $('games-error').textContent = '';
  $('games-list').innerHTML = '<li class="loading">Loading…</li>';
  $('games-modal').classList.add('open');
  await loadGames();
}

async function loadGames() {
  const res = await api('GET', `/api/gamelist/registered?userId=${encodeURIComponent(gamesOwner.id)}`);
  if (!res.ok) {
    $('games-list').innerHTML = '';
    $('games-error').textContent = await errorText(res, 'Failed to load the games.');
    return;
  }
  const { games, limit } = await res.json();
  $('games-summary').textContent = limit ? `${games.length} of ${limit} games` : `${games.length} games (no limit)`;
  if (!games.length) { $('games-list').innerHTML = '<li class="loading">No games.</li>'; return; }
  $('games-list').innerHTML = games.map((g) => `
    <li>
      <div>
        <strong>${escHtml(g.name)}</strong>${g.running ? ' <span class="badge badge-green">Running</span>' : ''}
        <div class="game-meta">Last started ${g.lastStartedAt ? fmtDate(g.lastStartedAt) : 'never'} · ${Number(g.players) || 0} players${g.isPublic ? ' · Public' : ''}${g.passwordRequired ? ' · Password' : ''}</div>
      </div>
      <button class="btn btn-red btn-sm unlink-btn" data-id="${escHtml(g.id)}"
        ${g.running ? 'disabled title="Running on its GM server, or was until a few minutes ago"' : ''}>Unlink</button>
    </li>`).join('');
  const byId = new Map(games.map((g) => [g.id, g]));
  $('games-list').querySelectorAll('.unlink-btn').forEach((btn) => {
    if (!btn.disabled) btn.addEventListener('click', () => openUnlinkModal(byId.get(btn.dataset.id)));
  });
}

const closeGamesModal = () => $('games-modal').classList.remove('open');
$('games-close').addEventListener('click', () => { closeGamesModal(); loadUsers(userPage); });
$('games-modal').addEventListener('click', (e) => { if (e.target === $('games-modal')) { closeGamesModal(); loadUsers(userPage); } });

function openUnlinkModal(game) {
  unlinkTarget = game;
  $('unlink-name').textContent = game.name;
  $('unlink-error').textContent = '';
  $('unlink-modal').classList.add('open');
  setTimeout(() => $('unlink-cancel').focus(), 50);
}

const closeUnlinkModal = () => $('unlink-modal').classList.remove('open');
$('unlink-cancel').addEventListener('click', closeUnlinkModal);
$('unlink-modal').addEventListener('click', (e) => { if (e.target === $('unlink-modal')) closeUnlinkModal(); });

$('unlink-confirm').addEventListener('click', async () => {
  $('unlink-confirm').disabled = true;
  const res = await api('POST', '/api/gamelist/unlink', { gameId: unlinkTarget.id });
  $('unlink-confirm').disabled = false;
  if (!res.ok && res.status !== 404) { $('unlink-error').textContent = await errorText(res, 'Failed to unlink.'); return; }
  toast(`"${unlinkTarget.name}" unlinked.`, 'ok');
  closeUnlinkModal();
  await loadGames();
});

// ── Invites ───────────────────────────────────────────────────────────────────

let invitePage = 1;

async function loadInvites(page) {
  invitePage = page;
  $('invites-tbody').innerHTML = '<tr><td colspan="6" class="loading">Loading…</td></tr>';
  const res = await api('GET', `/api/user/invites?page=${page}`);
  if (!res.ok) { $('invites-tbody').innerHTML = '<tr><td colspan="6" class="loading">Failed to load.</td></tr>'; return; }
  const { data, total } = await res.json();
  if (!data.length && page > 1) { loadInvites(page - 1); return; }
  renderInvites(data, total, page);
}

function renderInvites(invites, total, page) {
  const tbody = $('invites-tbody');
  if (!invites.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No invitations found.</td></tr>';
    renderInvitesPagination(total, page);
    return;
  }

  const now = new Date();
  tbody.innerHTML = invites.map((inv) => {
    const expired = new Date(inv.expires_at) < now;
    let statusBadge;
    if (inv.used) statusBadge = '<span class="badge badge-dim">Used</span>';
    else if (expired) statusBadge = '<span class="badge badge-red">Expired</span>';
    else statusBadge = '<span class="badge badge-green">Active</span>';

    return `
    <tr>
      <td>
        <span class="invite-key" title="Click to copy" style="cursor:pointer"
          data-key="${escHtml(inv.key)}">${escHtml(inv.key.slice(0, 8))}…</span>
      </td>
      <td style="color:var(--text-dim)">${inv.createdByName ? escHtml(inv.createdByName) : '<em>deleted user</em>'}</td>
      <td style="color:var(--text-dim); font-size:.8rem">${fmtDate(inv.expires_at)}</td>
      <td style="color:var(--text-dim)">${inv.use_count ?? (inv.used ? 1 : 0)} / ${inv.max_uses == null ? '∞' : inv.max_uses}</td>
      <td>${statusBadge}</td>
      <td>
        <div style="display:flex;gap:.4rem">
          <button class="btn btn-ghost btn-sm copy-inv-btn" data-key="${escHtml(inv.key)}">Copy</button>
          <button class="btn btn-red btn-sm del-inv-btn" data-key="${escHtml(inv.key)}">Delete</button>
        </div>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('.copy-inv-btn, .invite-key[data-key]').forEach((el) => {
    el.addEventListener('click', () => copyToClipboard(el.dataset.key));
  });
  tbody.querySelectorAll('.del-inv-btn').forEach((btn) => {
    btn.addEventListener('click', () => deleteInvite(btn.dataset.key));
  });

  renderInvitesPagination(total, page);
}

function renderInvitesPagination(total, page) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  $('invites-pagination').innerHTML =
    `<button class="btn btn-ghost btn-sm" ${page <= 1 ? 'disabled' : ''} id="iprev">← Prev</button>` +
    `<span>Page ${page} / ${pages} &nbsp;(${total} total)</span>` +
    `<button class="btn btn-ghost btn-sm" ${page >= pages ? 'disabled' : ''} id="inext">Next →</button>`;
  if (page > 1) $('iprev').addEventListener('click', () => loadInvites(page - 1));
  if (page < pages) $('inext').addEventListener('click', () => loadInvites(page + 1));
}

$('gen-invite-btn').addEventListener('click', async () => {
  const hours = parseInt($('inv-hours').value, 10) || 24;
  const parsedUses = parseInt($('inv-uses').value, 10);
  const uses = Number.isNaN(parsedUses) ? 1 : Math.max(0, parsedUses);
  $('gen-invite-btn').disabled = true;
  const res = await api('GET', `/api/user/GenerateInvite?hours=${hours}&uses=${uses}`);
  $('gen-invite-btn').disabled = false;
  if (!res.ok) { toast('Failed to generate invite.', 'err'); return; }
  const { key } = await res.json();
  $('new-invite-key').textContent = key;
  $('new-invite-box').style.display = 'block';
  $('new-invite-key').onclick = () => copyToClipboard(key);
  toast('Invite generated.', 'ok');
  loadInvites(1);
});

async function deleteInvite(key) {
  if (!confirm('Delete this invitation?')) return;
  const res = await api('DELETE', `/api/user/deleteinvite?key=${encodeURIComponent(key)}`);
  if (!res.ok) { toast(await errorText(res, 'Failed'), 'err'); return; }
  toast('Invite deleted.', 'ok');
  loadInvites(invitePage);
}

// ── Shared content ────────────────────────────────────────────────────────────
// Images and property packs people share (/content): reported ones, ones waiting for approval, and the rest.

let contentUploads = 'off'; // CONTENT_UPLOADS
let contentOptions = null;
let contentPage = 1;
let contentRequest = 0;
const STATUS_BADGE = {
  draft: '<span class="badge badge-dim">Unfinished</span>',
  pending: '<span class="badge badge-gold">Waiting</span>',
  published: '<span class="badge badge-green">Shared</span>',
  hidden: '<span class="badge badge-red">Hidden</span>',
};

/** The number on the Content tab: what waits for an administrator. */
async function loadWaiting() {
  const res = await api('GET', '/api/content/options').catch(() => null);
  if (!res?.ok) return;
  contentOptions = await res.json();
  contentUploads = contentOptions.uploads;
  const { reported, pending } = contentOptions.waiting;
  $('content-waiting').textContent = reported + pending;
  $('content-waiting').title = `${reported} reported, ${pending} waiting for approval`;
  $('content-waiting').hidden = !(reported + pending);
}

/** Opens on what needs a decision first. */
async function openContentTab() {
  contentRequest++; // a list still on its way is no longer wanted
  $('content-list').innerHTML = '<li class="loading">Loading…</li>';
  await loadWaiting();
  const { reported = 0, pending = 0 } = contentOptions?.waiting ?? {};
  $('content-view').value = reported ? 'reports' : pending ? 'pending' : 'all';
  loadContent(1);
}

async function loadContent(page) {
  contentPage = page;
  const request_ = ++contentRequest;
  const view = $('content-view').value;
  const search = $('content-search').value.trim();
  $('content-search-group').style.display = view === 'reports' ? 'none' : '';
  $('content-list').innerHTML = '<li class="loading">Loading…</li>';
  const res = await api('GET', view === 'reports'
    ? `/api/content/reports?page=${page}`
    : `/api/content?status=${view}&page=${page}${search ? `&q=${encodeURIComponent(search)}` : ''}`);
  if (request_ !== contentRequest) return; // another view was chosen meanwhile
  if (!res.ok) {
    $('content-list').innerHTML = `<li class="loading">${escHtml(await errorText(res, 'Failed to load.'))}</li>`;
    $('content-pagination').innerHTML = '';
    return;
  }
  const { data, total, pageSize } = await res.json();
  if (!data.length && page > 1) { loadContent(page - 1); return; }
  renderContent(data);
  renderContentPagination(total, page, pageSize);
}

const nameOf = (list, key) => contentOptions?.[list].find((x) => x.key === key)?.name ?? key;
// SQLite's dates are UTC without saying so.
const fmtUtc = (value) => fmtDate(`${value.replace(' ', 'T')}Z`);

function renderContent(items) {
  if (!items.length) { $('content-list').innerHTML = '<li class="loading">Nothing here.</li>'; return; }
  $('content-list').innerHTML = items.map((item) => `
    <li data-id="${escHtml(item.id)}">
      <a class="content-thumb" href="/api/content/${escHtml(item.id)}/file" target="_blank" rel="noopener" title="Open full size">
        ${item.type === 'property_pack' ? `Property pack: open the file (${item.entries} cards)` : `<img src="/api/content/${escHtml(item.id)}/thumbnail" alt="${escHtml(item.title ?? 'Untitled')}" loading="lazy" />`}
      </a>
      <div class="content-info">
        <div><strong>${escHtml(item.title ?? 'Untitled')}</strong> ${STATUS_BADGE[item.status] ?? ''}</div>
        <div class="game-meta">
          ${escHtml([item.type === 'property_pack' ? `property pack for ${item.template}` : item.type, item.width && `${item.width} × ${item.height}`, item.licence && nameOf('licences', item.licence), item.author && `by ${item.author}`].filter(Boolean).join(' · '))}
        </div>
        <div class="game-meta">
          Uploaded by <button class="link-btn owner-btn" title="Show this account">${escHtml(item.owner.userName)}</button>, ${fmtUtc(item.createdAt)}
          ${item.sourceUrl ? `· <a href="${escHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer nofollow">Source</a>` : ''}
        </div>
        ${item.link ? `<div class="game-meta">The file stays at ${escHtml(item.link.url)} (${escHtml({ ok: 'there', unreachable: 'not reachable', changed: 'changed since it was shared' }[item.link.state] ?? item.link.state)}, looked at ${fmtUtc(item.link.checkedAt)})</div>` : ''}
        ${item.description ? `<div style="white-space:pre-wrap">${escHtml(item.description)}</div>` : ''}
        ${item.tags.length ? `<div class="game-meta">Tags: ${escHtml(item.tags.join(', '))}</div>` : ''}
        ${item.statusReason ? `<div class="game-meta">Hidden because: ${escHtml(item.statusReason)}</div>` : ''}
        ${item.reports?.length ? `<ul class="content-reports">${item.reports.map((r) => `
          <li><strong>${escHtml(nameOf('reportReasons', r.reason))}</strong>${r.text ? `<div style="white-space:pre-wrap">${escHtml(r.text)}</div>` : ''}
            <div class="game-meta">${r.reporter ? escHtml(r.reporter) : 'deleted user'}, ${fmtUtc(r.createdAt)}</div></li>`).join('')}</ul>` : ''}
        <div class="content-actions">${contentActions(item)}</div>
      </div>
    </li>`).join('');

  const byId = new Map(items.map((i) => [i.id, i]));
  $('content-list').querySelectorAll('li[data-id]').forEach((row) => {
    const item = byId.get(row.dataset.id);
    row.querySelector('.owner-btn').addEventListener('click', () => showAccount(item.owner.userName));
    row.querySelector('.show-btn')?.addEventListener('click', (e) => showContent(item, e.target));
    row.querySelector('.hide-btn')?.addEventListener('click', () => openContentModal(item, 'hide'));
    row.querySelector('.delete-btn').addEventListener('click', () => openContentModal(item, 'delete'));
  });
}

function contentActions({ status, reports }) {
  const show = { pending: 'Approve', hidden: 'Show Again', published: reports?.length ? 'Keep' : null }[status];
  const hide = { pending: 'Hide', published: 'Hide', hidden: reports?.length ? 'Keep Hidden' : null }[status];
  return [
    show && `<button class="btn btn-gold btn-sm show-btn">${show}</button>`,
    hide && `<button class="btn btn-ghost btn-sm hide-btn">${hide}</button>`,
    '<button class="btn btn-red btn-sm delete-btn">Delete</button>',
  ].filter(Boolean).join('');
}

function showAccount(userName) {
  $('users-search').value = userQuery = userName;
  document.querySelector('.tab-btn[data-tab="users"]').click();
}

async function showContent(item, button) {
  button.disabled = true;
  const res = await api('POST', `/api/content/${item.id}/status`, { status: 'published', sha256: item.sha256, updatedAt: item.updatedAt });
  button.disabled = false;
  if (!res.ok) {
    toast(await errorText(res, 'Failed'), 'err');
    if (res.status === 409) refreshContent(); // its owner changed it: shows what it is now
    return;
  }
  toast(`"${item.title}" is shared.`, 'ok');
  refreshContent();
}

function refreshContent() {
  loadWaiting();
  loadContent(contentPage);
}

let contentTarget = null; // { item, action: 'hide' | 'delete' }

function openContentModal(item, action) {
  contentTarget = { item, action };
  const hide = action === 'hide';
  $('content-modal-title').textContent = `${hide ? 'Hide' : 'Delete'} "${item.title ?? 'Untitled'}"?`;
  $('content-reason-group').style.display = hide ? '' : 'none';
  $('content-block-group').style.display = hide ? 'none' : '';
  $('content-reason').value = '';
  $('content-block').checked = false;
  $('content-modal-note').textContent = hide
    ? 'Others no longer see it. Its owner still does, with the reason.'
    : 'It is gone for good, for its owner too. Games that already added it keep their copy.';
  $('content-modal-confirm').textContent = hide ? 'Hide' : 'Delete';
  $('content-modal-error').textContent = '';
  $('content-modal').classList.add('open');
  setTimeout(() => $(hide ? 'content-reason' : 'content-modal-cancel').focus(), 50);
}

const closeContentModal = () => $('content-modal').classList.remove('open');
$('content-modal-cancel').addEventListener('click', closeContentModal);
$('content-modal').addEventListener('click', (e) => { if (e.target === $('content-modal')) closeContentModal(); });

$('content-modal-confirm').addEventListener('click', async () => {
  const { item, action } = contentTarget;
  $('content-modal-confirm').disabled = true;
  const res = action === 'hide'
    ? await api('POST', `/api/content/${item.id}/status`, { status: 'hidden', reason: $('content-reason').value.trim() })
    : await api('DELETE', `/api/content/${item.id}${$('content-block').checked ? '?block=true' : ''}`);
  $('content-modal-confirm').disabled = false;
  if (!res.ok) { $('content-modal-error').textContent = await errorText(res, 'Failed.'); return; }
  toast(action === 'hide' ? 'Hidden.' : 'Deleted.', 'ok');
  closeContentModal();
  refreshContent();
});

$('content-view').addEventListener('change', () => loadContent(1));
let contentSearchTimer;
$('content-search').addEventListener('input', () => {
  clearTimeout(contentSearchTimer);
  contentSearchTimer = setTimeout(() => loadContent(1), 250);
});

function renderContentPagination(total, page, pageSize) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  $('content-pagination').innerHTML =
    `<button class="btn btn-ghost btn-sm" ${page <= 1 ? 'disabled' : ''} id="cprev">← Prev</button>` +
    `<span>Page ${page} / ${pages} &nbsp;(${total} total)</span>` +
    `<button class="btn btn-ghost btn-sm" ${page >= pages ? 'disabled' : ''} id="cnext">Next →</button>`;
  if (page > 1) $('cprev').addEventListener('click', () => loadContent(page - 1));
  if (page < pages) $('cnext').addEventListener('click', () => loadContent(page + 1));
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(
    () => toast('Copied to clipboard.', 'ok'),
    () => toast('Copy failed.', 'err'),
  );
}

function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Start ─────────────────────────────────────────────────────────────────────
init();
