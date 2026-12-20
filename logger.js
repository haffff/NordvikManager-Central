'use strict';

const fs = require('fs');
const { createLogger, format, transports } = require('winston');
const config = require('./config/config');

const logger = createLogger({
  level: config.logLevel ?? (config.isProduction ? 'info' : 'debug'),
  format: format.combine(
    format.timestamp(),
    format.errors({ stack: true }),
    config.isProduction
      ? format.json()
      : format.printf(({ timestamp, level, message, stack }) =>
          stack
            ? `${timestamp} [${level}] ${message}\n${stack}`
            : `${timestamp} [${level}] ${message}`
        )
  ),
  transports: [new transports.Console()],
});

// Some hosts throw the console output away (LiteSpeed), so the log is kept in a file too. A
// folder that can't be written to must not stop the server: the console still has it all.
if (config.logFile) {
  try {
    const file = new transports.File({
      filename: config.logFile,
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5,
      tailable: true, // the newest is always the name without a number
      options: { flags: 'a', mode: 0o600 },
    });
    let failed = false;
    file.on('error', (err) => {
      if (failed) return;
      failed = true;
      console.error(`[log] can't write ${config.logFile}: ${err.message}`);
    });
    logger.add(file);
    // The process is about to die of it, so written at once. Node still prints it and exits.
    process.on('uncaughtExceptionMonitor', (err) => {
      try { fs.appendFileSync(config.logFile, `${new Date().toISOString()} [error] crashed: ${err?.stack || err}\n`); } catch { /* nowhere to write */ }
    });
  } catch (err) {
    logger.warn(`[log] can't write ${config.logFile}: ${err.message}. The log goes to the console only.`);
  }
}

module.exports = logger;
