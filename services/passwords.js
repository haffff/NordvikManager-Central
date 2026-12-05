'use strict';

const path = require('path');
const { Worker } = require('worker_threads');
const logger = require('../logger');

// Every password hash and check (accounts and game passwords) goes through here.
//
// They run in worker threads (services/passwordWorker.js), one at a time per worker, so
// the main thread — signaling for running games, every other request — never waits for
// bcrypt. (bcryptjs's own async mode runs on the main thread in 100 ms slices: with four
// hashes at once, each turn of the event loop took about 400 ms.)
//
// There are MAX_RUNNING workers. With all of them busy, a new check is refused straight
// away (PasswordBusyError, a 503 for the client) instead of queueing: a flood of logins
// then fails fast rather than piling up CPU work.
const MAX_RUNNING = Math.max(1, parseInt(process.env.PASSWORD_CHECKS_MAX || '4', 10) || 4);

const WORKER_FILE = path.join(__dirname, 'passwordWorker.js');

class PasswordBusyError extends Error {
  constructor() {
    super('The server is busy, please try again in a moment');
    this.name = 'PasswordBusyError';
    this.status = 503;
    this.expose = true;
    this.retryAfter = 5;
  }
}

const isBusy = (err) => err instanceof PasswordBusyError;

// Each slot: its worker (made on first use, made again if it dies) and the job it runs.
const slots = Array.from({ length: MAX_RUNNING }, () => ({ worker: null, job: null }));
let nextJobId = 0;

function startWorker(slot) {
  const worker = new Worker(WORKER_FILE);
  worker.on('message', ({ id, result, error }) => {
    const job = slot.job;
    if (!job || job.id !== id) return;
    finish(slot);
    if (error) job.reject(new Error(`Password ${job.op} failed: ${error}`));
    else job.resolve(result);
  });
  // A worker that crashes takes its job with it; the slot gets a new worker next time.
  const lost = (reason) => {
    if (slot.worker !== worker) return;
    slot.worker = null;
    const job = slot.job;
    if (job) {
      finish(slot);
      job.reject(new Error(`Password ${job.op} failed: the worker ${reason}`));
    }
  };
  worker.on('error', (err) => {
    logger.error(`[passwords] worker failed: ${err.message}`);
    lost(`failed (${err.message})`);
  });
  worker.on('exit', (code) => lost(`exited (code ${code})`));
  // An idle worker doesn't keep the process alive; one with a job does (see run).
  worker.unref();
  slot.worker = worker;
  return worker;
}

function finish(slot) {
  slot.job = null;
  slot.worker?.unref();
}

/** Runs one job on a free worker; rejects at once with PasswordBusyError if there's none. */
function run(op, message) {
  const slot = slots.find((s) => !s.job);
  if (!slot) return Promise.reject(new PasswordBusyError());
  const worker = slot.worker ?? startWorker(slot);
  return new Promise((resolve, reject) => {
    const id = ++nextJobId;
    slot.job = { id, op, resolve, reject };
    worker.ref();
    worker.postMessage({ id, op, ...message });
  });
}

/** Resolves to the hash; rejects with PasswordBusyError while too many run. */
function hash(plaintext, rounds) {
  return run('hash', { plaintext: String(plaintext), rounds });
}

/** Resolves to true or false (also false for a stored hash that isn't one). */
function compare(plaintext, hashed) {
  if (typeof plaintext !== 'string' || typeof hashed !== 'string') return Promise.resolve(false);
  return run('check', { plaintext, hashed });
}

module.exports = { hash, compare, isBusy, PasswordBusyError, MAX_RUNNING };
