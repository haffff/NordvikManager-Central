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

function fmtDate(value) {
  if (!value) return '—';
  // SQLite's datetime('now') is UTC without a zone: read it as UTC.
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

// ── API ───────────────────────────────────────────────────────────────────────

function request(method, path, body) {
  const opts = { method, credentials: 'include', headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  return fetch(`/api/user/${path}`, opts);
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
}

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
