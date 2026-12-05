'use strict';

// Runs in a worker thread (services/passwords.js): one bcrypt hash or check at a time, done
// synchronously here so the main thread's event loop never waits for it.

const { parentPort } = require('worker_threads');
const bcrypt = require('bcryptjs');

parentPort.on('message', ({ id, op, plaintext, rounds, hashed }) => {
  try {
    const result = op === 'hash' ? bcrypt.hashSync(plaintext, rounds) : compare(plaintext, hashed);
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});

/** False for a wrong password and for a stored hash that isn't one. */
function compare(plaintext, hashed) {
  try {
    return bcrypt.compareSync(plaintext, hashed);
  } catch {
    return false;
  }
}
