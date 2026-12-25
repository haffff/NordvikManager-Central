'use strict';

// The account page (/profile). Modes:
//   /profile?userId=…      someone's public profile
//   /profile/reset#token=… choose a new password from a mailed link
//   /profile/confirm#token=… confirm an email from a mailed link
//   /profile               your own account, or the sign-in form
// No inline scripts or handlers (CSP): everything is wired up here.

const $ = (id) => document.getElementById(id);
const VIEWS = ['view-public', 'view-missing', 'view-login', 'view-reset', 'view-confirm', 'view-account'];

function show(view) {
  $('loading').hidden = true;
  for (const v of VIEWS) $(v).hidden = v !== view;
}

// SQLite's datetime('now') is UTC without a zone: read it as UTC.
const toDate = (value) => new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);

function fmtDate(value) {
  if (!value) return '—';
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

// ── API ───────────────────────────────────────────────────────────────────────

function request(method, path, body) {
  const opts = { method, credentials: 'include', headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  // A path of its own ("/api/gamelist/…"), or one under /api/user/.
  return fetch(path.startsWith('/') ? path : `/api/user/${path}`, opts);
}

// A 401 gets one refresh (the httpOnly refresh cookie) and one more try.
let refreshing = null;
function refreshSession() {
  refreshing ??= request('POST', 'refresh', { refreshMode: 'cookie' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function api(method, path, body) {
  const res = await request(method, path, body);
  if (res.status !== 401 || !signedIn) return res;
  if (!(await refreshSession())) return res;
  return request(method, path, body);
}

async function errorText(res, fallback = 'Something went wrong.') {
  if (res.status === 429) return 'Too many attempts. Please wait a while and try again.';
  const j = await res.json().catch(() => ({}));
  if (j.error) return j.error;
  if (Array.isArray(j.errors) && j.errors.length) return describeFieldError(j.errors[0]);
  return fallback;
}

function describeFieldError(e) {
  const field = {
    newPassword: 'The new password must be 6 to 128 characters.',
    email: 'That is not a valid email address.',
    nickname: 'The nickname can be at most 50 characters.',
    currentPassword: 'Enter your current password.',
    UserName: 'Enter your username.',
    password: 'Enter your password.',
    login: 'Enter your username or email.',
  }[e.path];
  return field || `${e.path}: ${e.msg}`;
}

// ── Form helpers ──────────────────────────────────────────────────────────────

function say(form, text, kind = 'err') {
  const msg = form.querySelector('.msg');
  msg.textContent = text;
  msg.className = `msg ${text ? kind : ''}`;
}

/** Runs `handler(values)` on submit with the button disabled; a thrown error is shown. */
function onSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const values = Object.fromEntries(new FormData(form).entries());
    say(form, '');
    button.disabled = true;
    try {
      await handler(values);
    } catch {
      say(form, 'Could not reach the server. Check your connection and try again.');
    } finally {
      button.disabled = false;
    }
  });
}

// ── Public profile ────────────────────────────────────────────────────────────

async function showPublic(userId) {
  const res = await request('GET', `profile?userId=${encodeURIComponent(userId)}`);
  if (!res.ok) { show('view-missing'); return; }
  const p = await res.json();
  document.title = `${p.userName} · NordvikManager`;
  $('public-name').textContent = p.userName;
  $('public-nickname').textContent = p.nickname || '';
  $('public-nickname').hidden = !p.nickname;
  $('public-since').textContent = fmtDate(p.createdAt);
  show('view-public');
}

// ── Sign in / forgot password ─────────────────────────────────────────────────

let signedIn = false;
let me = null;

async function showLogin() {
  document.title = 'Sign in · NordvikManager';
  const meta = await fetch('/api/meta').then((r) => r.json()).catch(() => ({}));
  $('forgot-toggle-wrap').hidden = !meta.passwordRecovery;
  show('view-login');
}

$('forgot-toggle').addEventListener('click', () => {
  const form = $('forgot-form');
  form.hidden = !form.hidden;
  if (!form.hidden) form.elements.login.focus();
});

onSubmit($('login-form'), async ({ UserName, password }) => {
  const form = $('login-form');
  if (!UserName.trim() || !password) { say(form, 'Enter your username and password.'); return; }
  const res = await request('POST', 'login', { UserName: UserName.trim(), password, refreshMode: 'cookie' });
  if (!res.ok) { say(form, await errorText(res, 'Sign in failed.')); return; }
  form.reset();
  // Sent here to sign in by the shared content page: back to it.
  if (new URLSearchParams(location.search).get('next') === 'content') { location.replace('/content'); return; }
  await showAccount();
});

onSubmit($('forgot-form'), async ({ login }) => {
  const form = $('forgot-form');
  if (!login.trim()) { say(form, 'Enter your username or email.'); return; }
  const res = await request('POST', 'forgotpassword', { login: login.trim() });
  if (!res.ok) { say(form, await errorText(res)); return; }
  const { message } = await res.json();
  say(form, message, 'ok');
});

// ── Reset from a mailed link ──────────────────────────────────────────────────

function showReset() {
  document.title = 'New password · NordvikManager';
  // The token is in the fragment, so it never reaches a server log or a Referer header.
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!token) {
    $('missing-text').textContent = 'This reset link is incomplete. Open the link from the mail again, or ask for a new one.';
    show('view-missing');
    return;
  }
  history.replaceState(null, '', location.pathname); // out of the address bar and history

  onSubmit($('reset-form'), async ({ newPassword, confirm }) => {
    const form = $('reset-form');
    if (newPassword.length < 6) { say(form, 'The new password must be at least 6 characters.'); return; }
    if (newPassword !== confirm) { say(form, 'The passwords do not match.'); return; }
    const res = await request('POST', 'resetpasswordtoken', { token, newPassword });
    if (!res.ok) { say(form, await errorText(res)); return; }
    form.hidden = true;
    $('reset-done').hidden = false;
  });
  show('view-reset');
}

// ── Confirm an email from a mailed link ───────────────────────────────────────

function showConfirm() {
  document.title = 'Confirm your email · NordvikManager';
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!token) {
    $('missing-text').textContent = 'This link is incomplete. Open the link from the mail again, or ask for a new one on your account page.';
    show('view-missing');
    return;
  }
  history.replaceState(null, '', location.pathname); // out of the address bar and history

  onSubmit($('confirm-form'), async () => {
    const form = $('confirm-form');
    const res = await request('POST', 'confirmemail', { token });
    if (!res.ok) { say(form, await errorText(res)); return; }
    const { userName, email } = await res.json();
    form.hidden = true;
    $('confirm-done').textContent = `${email} is now the email of ${userName}.`;
    $('confirm-done').hidden = false;
  });
  show('view-confirm');
}

// ── Own account ───────────────────────────────────────────────────────────────

function renderAccount() {
  document.title = 'Your account · NordvikManager';
  $('acct-name').textContent = me.nickname ? `${me.userName} · ${me.nickname}` : me.userName;
  $('acct-since').textContent = fmtDate(me.createdAt);
  $('acct-badge').hidden = !me.admin;
  $('acct-admin-link').hidden = !me.admin;
  $('acct-public-link').href = `/profile?userId=${encodeURIComponent(me.id)}`;
  renderEmailState();
  $('nickname-form').elements.nickname.value = me.nickname || '';
  $('email-form').elements.email.value = me.pendingEmail || me.email || '';
}

function renderEmailState() {
  const waiting = me.pendingEmail && me.pendingEmail !== me.email;
  const unconfirmed = me.emailConfirmation && (me.pendingEmail || (me.email && !me.emailConfirmed));
  $('no-email-hint').hidden = !!(me.email || me.pendingEmail);
  $('confirm-email-hint').hidden = !unconfirmed;
  if (!unconfirmed) return;
  const until = me.email ? `Until then, ${me.email} stays in use.` : "Until then, it can't be used to reset your password.";
  $('confirm-email-text').textContent = waiting
    ? `${me.pendingEmail} is waiting for confirmation: open the link in the mail we sent there (look in spam too). ${until}`
    : `${me.email} is not confirmed yet. Confirm it, so a password reset surely reaches you.`;
}

async function loadMe() {
  const res = await api('GET', 'userinfo');
  if (!res.ok) return null;
  return res.json();
}

async function showAccount() {
  signedIn = true;
  me = await loadMe();
  if (!me) { signedIn = false; await showLogin(); return; }
  renderAccount();
  show('view-account');
  loadGames();
  fetch('/api/meta').then((r) => r.json()).then((meta) => { $('nav-content').hidden = (meta.contentUploads ?? 'off') === 'off'; }).catch(() => {});
}

// ── Your games ────────────────────────────────────────────────────────────────

/** "today", "3 days ago", "2 months ago"… for when a game was last started. */
function ago(value) {
  if (!value) return null;
  const days = Math.floor((Date.now() - toDate(value).getTime()) / 86400000);
  if (Number.isNaN(days)) return null;
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 45) return `${days} days ago`;
  const months = Math.round(days / 30);
  return months < 12 ? `${months} months ago` : `over ${Math.floor(months / 12)} year${months >= 24 ? 's' : ''} ago`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function loadGames() {
  const msg = $('games-msg');
  msg.textContent = '';
  let res;
  try {
    res = await api('GET', '/api/gamelist/registered');
  } catch {
    res = null;
  }
  if (!res?.ok) {
    msg.textContent = res ? await errorText(res, 'Could not load your games.') : 'Could not reach the server.';
    msg.className = 'msg err';
    return;
  }
  renderGames(await res.json());
}

function renderGames({ games, limit }) {
  $('games-count').textContent = limit ? `${games.length} of ${limit}` : plural(games.length, 'game', 'games');
  const full = limit > 0 && games.length >= limit;
  $('games-full').hidden = !full;
  $('games-full').textContent = full
    ? `You have reached the limit of ${limit} games, so you can't create a new one. Unlink one you no longer run, or delete it in your GM app.`
    : '';
  $('games-empty').hidden = games.length > 0;

  const list = $('games-list');
  list.replaceChildren(...games.map((game) => {
    const item = document.createElement('li');
    item.className = 'game';

    const main = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'game__name';
    name.textContent = game.name;
    main.append(name);
    if (game.running) {
      const live = document.createElement('span');
      live.className = 'badge badge--live';
      live.textContent = 'Running';
      main.append(live);
    }
    const meta = document.createElement('p');
    meta.className = 'game__meta';
    const started = ago(game.lastStartedAt);
    meta.textContent = [
      started ? `Last started ${started}` : 'Never started',
      plural(game.players, 'player', 'players'),
      game.isPublic ? 'Public' : null,
      game.passwordRequired ? 'Password' : null,
    ].filter(Boolean).join(' · ');
    main.append(meta);

    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'btn btn--danger btn--sm';
    unlink.textContent = 'Unlink';
    if (game.running) {
      unlink.disabled = true;
      unlink.title = 'Running on its GM server, or was until a few minutes ago: stop it there first.';
    } else {
      unlink.addEventListener('click', () => openUnlink(game));
    }
    item.append(main, unlink);
    return item;
  }));
}

let unlinking = null;

function openUnlink(game) {
  unlinking = game;
  $('unlink-name').textContent = game.name;
  $('unlink-msg').textContent = '';
  $('unlink-confirm').disabled = false;
  $('unlink-dialog').showModal();
  $('unlink-cancel').focus(); // the safe choice first
}

$('unlink-cancel').addEventListener('click', () => $('unlink-dialog').close());

$('unlink-confirm').addEventListener('click', async () => {
  const button = $('unlink-confirm');
  const msg = $('unlink-msg');
  button.disabled = true;
  try {
    const res = await api('POST', '/api/gamelist/unlink', { gameId: unlinking.id });
    if (!res.ok && res.status !== 404) { // 404: already gone, which is what was asked
      msg.textContent = await errorText(res);
      msg.className = 'msg err';
      button.disabled = false;
      return;
    }
  } catch {
    msg.textContent = 'Could not reach the server. Check your connection and try again.';
    msg.className = 'msg err';
    button.disabled = false;
    return;
  }
  const name = unlinking.name;
  $('unlink-dialog').close();
  await loadGames();
  $('games-msg').textContent = `“${name}” was unlinked.`;
  $('games-msg').className = 'msg ok';
});

onSubmit($('nickname-form'), async ({ nickname }) => {
  const form = $('nickname-form');
  const res = await api('POST', 'account/nickname', { nickname: nickname.trim() });
  if (!res.ok) { say(form, await errorText(res)); return; }
  me.nickname = (await res.json()).nickname;
  renderAccount();
  say(form, me.nickname ? 'Nickname saved.' : 'Nickname removed.', 'ok');
});

onSubmit($('email-form'), async ({ email, currentPassword }) => {
  const form = $('email-form');
  if (!currentPassword) { say(form, 'Enter your current password to change the email.'); return; }
  const res = await api('POST', 'account/email', { email: email.trim(), currentPassword });
  if (!res.ok) { say(form, await errorText(res)); return; }
  const { mailSent, ...state } = await res.json();
  Object.assign(me, state);
  form.elements.currentPassword.value = '';
  renderAccount();
  if (mailSent === false) say(form, 'Saved, but no more confirmation mails can be sent today. Use "Send the mail again" tomorrow.');
  else if (me.pendingEmail) say(form, `We sent a mail to ${me.pendingEmail}. Open its link to confirm the address.`, 'ok');
  else say(form, me.email ? 'Email saved.' : 'Email removed.', 'ok');
});

onSubmit($('resend-form'), async () => {
  const form = $('resend-form');
  const res = await api('POST', 'account/email/resend');
  if (!res.ok) {
    // The reason differs from the usual "too many attempts": say it as it came.
    const body = await res.json().catch(() => ({}));
    say(form, body.error || 'Something went wrong.');
    return;
  }
  Object.assign(me, await res.json());
  say(form, `Sent to ${me.pendingEmail}.`, 'ok');
});

onSubmit($('password-form'), async ({ currentPassword, newPassword, confirm }) => {
  const form = $('password-form');
  if (!currentPassword) { say(form, 'Enter your current password.'); return; }
  if (newPassword.length < 6) { say(form, 'The new password must be at least 6 characters.'); return; }
  if (newPassword !== confirm) { say(form, 'The new passwords do not match.'); return; }
  const res = await api('POST', 'account/password', { currentPassword, newPassword, refreshMode: 'cookie' });
  if (!res.ok) { say(form, await errorText(res)); return; }
  form.reset();
  say(form, 'Password changed. Other devices were signed out.', 'ok');
});

onSubmit($('delete-form'), async ({ confirmName, currentPassword }) => {
  const form = $('delete-form');
  if (confirmName.trim().toLowerCase() !== me.userName.toLowerCase()) {
    say(form, 'Type your username exactly to confirm.');
    return;
  }
  if (!currentPassword) { say(form, 'Enter your current password.'); return; }
  const res = await api('POST', 'account/delete', { currentPassword });
  if (!res.ok) { say(form, await errorText(res)); return; }
  signedIn = false;
  me = null;
  $('missing-text').textContent = 'Your account was deleted.';
  show('view-missing');
});

$('logout-btn').addEventListener('click', async () => {
  await request('POST', 'logout').catch(() => {});
  signedIn = false;
  me = null;
  await showLogin();
});

// ── Start ─────────────────────────────────────────────────────────────────────

async function start() {
  const path = location.pathname.replace(/\/+$/, '');
  const userId = new URLSearchParams(location.search).get('userId');
  if (path === '/profile/reset') return showReset();
  if (path === '/profile/confirm') return showConfirm();
  if (userId) return showPublic(userId);

  $('nav-account').setAttribute('aria-current', 'page');
  // Signed in if the access token works, or a refresh brings a new one.
  let res = await request('GET', 'checklogin');
  if (res.status === 401 && (await refreshSession())) res = await request('GET', 'checklogin');
  if (res.ok) return showAccount();
  return showLogin();
}

start().catch(() => {
  $('missing-text').textContent = 'Could not reach the server. Try again in a moment.';
  show('view-missing');
});
