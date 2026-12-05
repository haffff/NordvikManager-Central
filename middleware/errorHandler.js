'use strict';

const { randomUUID } = require('crypto');
const logger = require('../logger');

// The last stop for an error a route threw (or passed on). Every answer is
// { error: "<what went wrong, in words>" }: a client's own mistake says what to fix, a
// fault of the server says so and carries a reference that is also in the log.

// body-parser's errors, said for people.
function bodyParserMessage(err) {
  switch (err.type) {
    case 'entity.parse.failed':
      return 'The request body is not valid JSON.';
    case 'entity.too.large':
      return `The request body is too large (at most ${Math.floor(err.limit / 1024)} KB here).`;
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return 'The request body must be UTF-8 JSON.';
    case 'request.aborted':
      return 'The request was cut off before its body arrived.';
    default:
      return null;
  }
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));

  // Errors meant for the client (body-parser's, the password checks' 503, a service's
  // UserError) keep their message.
  if (status < 500 || err.expose) {
    const message = bodyParserMessage(err) ?? err.message;
    logger.warn(`${req.method} ${req.originalUrl} → ${status}: ${message}`);
    return res.status(status).json({ error: message });
  }

  // A fault of the server: logged in full with a reference the user can quote.
  const reference = randomUUID().slice(0, 8);
  logger.error(`[${reference}] ${req.method} ${req.originalUrl} failed: ${err.stack || err.message}`);
  const detail = process.env.NODE_ENV !== 'production' ? ` (${err.message})` : '';
  res.status(status).json({
    error: `Something went wrong on the server${detail}. Please try again; if it keeps happening, report it with reference ${reference}.`,
    reference,
  });
}

module.exports = errorHandler;
