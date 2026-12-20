'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// The log file and the [mail] line at startup. Both depend on the environment at load, so
// each case runs in a process of its own.

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-log-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function run(code, env) {
  const base = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JWT_SECRET: 'x', REFRESH_TOKEN_SECRET: 'x', LOG_FILE: 'off' };
  // Empty, not left out: a developer's own .env must not fill them in.
  for (const name of ['SMTP_HOST', 'SMTP_USER', 'MAIL_FROM', 'PUBLIC_URL', 'LOG_LEVEL', 'NODE_ENV']) base[name] = '';
  return spawnSync(process.execPath, ['-e', code], { cwd: root, env: { ...base, ...env }, encoding: 'utf8' });
}
const mailLine = (env) => run("require('./services/mailer').check()", env).stdout.split('\n').find((l) => l.includes('[mail]'));

test('the log goes to the file too, its folder made when missing, and so does a crash', () => {
  const file = path.join(dir, 'new', 'central.log');
  const { status } = run("require('./logger').info('hello'); setTimeout(() => { throw new Error('boom') }, 200)", { LOG_FILE: file });

  assert.notEqual(status, 0);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\[info\] hello/);
  assert.match(text, /crashed: Error: boom/);
});

test("a log file that can't be written does not stop the server", () => {
  const inTheWay = path.join(dir, 'a-file');
  fs.writeFileSync(inTheWay, '');
  for (const LOG_FILE of [path.join(inTheWay, 'central.log'), dir]) {
    const { status, stdout } = run("require('./logger').info('still here'); setTimeout(() => {}, 100)", { LOG_FILE });
    assert.equal(status, 0);
    assert.match(stdout, /still here/);
  }
});

test('with mail off, the log names the settings that are missing', () => {
  assert.match(mailLine({}), /\[info\] \[mail\] off: SMTP_HOST, MAIL_FROM, PUBLIC_URL not set/);
  assert.match(mailLine({ SMTP_HOST: 'smtp.test', MAIL_FROM: 'a@b.c' }), /\[warn\] \[mail\] off: PUBLIC_URL not set/);
  assert.match(mailLine({ SMTP_USER: 'a@b.c' }), /\[warn\]/);
});
