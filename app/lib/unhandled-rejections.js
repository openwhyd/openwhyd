// @ts-check

const { logError } = require('./log-error.js');

/**
 * By default, Node.js stops the process when the rejection of a promise is not handled, which
 * interrupts the requests of all users. As our legacy code does not handle the rejection of many
 * promises, log them instead.
 *
 * This is a safety net: the request that caused the rejection may never get a response
 * => each of these errors must be investigated and fixed.
 */
exports.logUnhandledRejections = () => {
  process.on('unhandledRejection', (reason) =>
    logError('[app] unhandled rejection', reason),
  );
};
