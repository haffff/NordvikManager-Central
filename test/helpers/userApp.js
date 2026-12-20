'use strict';

// A test server with the API routes on an in-memory database (require ./setupEnv first),
// and small helpers to act as one user or another.

const { randomUUID } = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('../../db/database');
const runMigration = require('../../db/migrations/001_initial');
const authService = require('../../services/authService');
const mountRoutes = require('../../routes/index');
const errorHandler = require('../../middleware/errorHandler');

let ip = 0;

async function startApp() {
  runMigration();
  const app = express();
  // Each request gets its own address, so the per-IP limits stay out of the way.
  app.set('trust proxy', true);
  app.use(express.json({ limit: '10mb' }));
  app.use(cookieParser());
  mountRoutes(app);
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  /** fetch to /api/user/<path>; `as` is a user (bearer token) or a raw Cookie header. */
  function call(method, path, { body, token, cookie, sameIp } = {}) {
    const headers = { 'X-Forwarded-For': sameIp ?? `10.9.${Math.floor(++ip / 250)}.${ip % 250}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    if (cookie) headers.Cookie = cookie;
    return fetch(`${baseUrl}/api/user/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  return { server, baseUrl, call };
}

/** Adds a user with a real password hash; returns the row and a fresh access token. */
async function createUser(username, { password = 'secret-pw', isAdmin = false, email = null } = {}) {
  const id = randomUUID();
  db.prepare('INSERT INTO users (id, username, email, password_hash, is_admin) VALUES (?, ?, ?, ?, ?)')
    .run(id, username, email, await authService.hashPassword(password), isAdmin ? 1 : 0);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { ...row, token: authService.generateAccessToken(row) };
}

const cookiePair = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0];

module.exports = { startApp, createUser, cookiePair };
