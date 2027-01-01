// @ts-check

/**
 * Custom error class to include status codes.
 */
class ErrorWithStatusCode extends Error {
  /**
   * @param {number} statusCode
   * @param {string} message
   * @param {{ cause?: unknown }} [options] e.g. the original error, to be logged but not sent to the client
   */
  constructor(statusCode, message, options = {}) {
    super(message);
    this.statusCode = statusCode;
    this.cause = options.cause;
  }
}

exports.ErrorWithStatusCode = ErrorWithStatusCode;
