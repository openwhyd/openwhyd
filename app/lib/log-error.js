// @ts-check

const { inspect } = require('node:util');

const MAX_LENGTH = 1000;

/**
 * Log an error on a single line, because each line written to stderr can trigger a notification.
 * @param {string} context - e.g. "[post] savePost, uId: 123"
 * @param {unknown} error
 */
exports.logError = (context, error) => {
  const details = inspect(error); // includes the stack of errors, and the properties of other objects
  // `context` may include values sent by clients => remove line breaks from it too
  const [safeContext, safeDetails] = [context, details].map((text) =>
    text.replace(/\s+/g, ' ').slice(0, MAX_LENGTH),
  );
  console.error(`${safeContext} ERROR: ${safeDetails}`);
};
