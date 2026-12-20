'use strict';

const config = require('../../config/config');
const authService = require('../../services/authService');

// The cookies Central's auth lives in, and how a client is handed new tokens. Shared by
// the session routes (login, refresh, logout, register) and the account routes (a
// password change signs the client in again, deleting the account signs it out).

// Access token: read by middleware/auth.js on every path. Lives as long as the token.
const ACCESS_COOKIE = 'Authorization';
const accessCookieOptions = () => ({
  httpOnly: true,
  sameSite: config.isProduction ? 'None' : 'Lax',
  secure: config.isProduction,
  path: '/',
});

// Refresh token as an httpOnly cookie, for the player client and the Central pages
// (refreshMode "cookie"): page scripts never see it. Scoped to /api/user (refresh + logout).
const REFRESH_COOKIE = 'nm_refresh';
const refreshCookieOptions = () => ({
  httpOnly: true,
  sameSite: config.isProduction ? 'None' : 'Lax',
  secure: config.isProduction,
  path: '/api/user',
});

function setAccessCookie(res, token) {
  res.cookie(ACCESS_COOKIE, token, { ...accessCookieOptions(), maxAge: authService.accessTokenMaxAgeMs() });
}

/**
 * Clears both cookies. With the attributes they were set with: a cross-site response
 * can only overwrite a SameSite=None; Secure cookie with one that says the same.
 */
function clearAuthCookies(res) {
  res.clearCookie(ACCESS_COOKIE, accessCookieOptions());
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
}

// Hands the client its new tokens. Cookie mode keeps the refresh token out of the
// body; body mode (the GM backend's server-to-server refresh, frozen player builds)
// still returns it. `extra`: more fields for the body.
function sendTokens(req, res, status, accessToken, refreshToken, { cookieMode = req.body?.refreshMode === 'cookie', extra = {} } = {}) {
  setAccessCookie(res, accessToken);
  if (cookieMode) {
    res.cookie(REFRESH_COOKIE, refreshToken, { ...refreshCookieOptions(), maxAge: authService.refreshTokenMaxAgeMs() });
    return res.status(status).json({ accessToken, ...extra });
  }
  return res.status(status).json({ refreshToken, accessToken, ...extra });
}

/** Signs `user` (a users row) in: a new access and refresh token, sent as sendTokens does. */
function signIn(req, res, status, user, options) {
  const accessToken = authService.generateAccessToken(user);
  const refreshToken = authService.generateRefreshToken(user.id);
  return sendTokens(req, res, status, accessToken, refreshToken, options);
}

module.exports = {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  refreshCookieOptions,
  clearAuthCookies,
  sendTokens,
  signIn,
};
