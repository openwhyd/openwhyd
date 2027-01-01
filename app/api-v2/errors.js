// @ts-check

/**
 * Error responses of the API v2.
 *
 * Callers must be able to understand what went wrong and what to do about it,
 * without us disclosing technical details of the server (cf AGENTS.md):
 * - errors that the caller can act on are thrown as `ErrorWithStatusCode`,
 *   and their message is returned as is;
 * - any other error is logged, and replaced by a generic message.
 */

const { ErrorWithStatusCode } = require('../lib/ErrorWithStatusCode.js');

const UNEXPECTED_ERROR =
  'An unexpected error occurred on our side. Please try again later. If the problem persists, please report it on https://github.com/openwhyd/openwhyd/issues';
exports.UNEXPECTED_ERROR = UNEXPECTED_ERROR;

// The Auth0 library reports all failures as invalid tokens, including the ones that are
// caused by the authorization server => the only way to tell them apart is their message.
const AUTH_SERVER_FAILURE =
  /failed to (fetch|parse)|200 OK from|Key Set (malformed|members)|timed out|socket hang up|getaddrinfo|\bE(CONN|HOST|NET|PIPE|TIMEDOUT)|^$/i; // empty message = Node.js failed to connect to all the IP addresses of the host

// Details that help callers to fix their access token, and that are safe to disclose.
const TOKEN_ERROR_DETAILS =
  /^(Unexpected '\w+' value|signature verification failed|Invalid Compact JWS|no applicable key found in the JSON Web Key Set)$/;

/**
 * Convert an error from the `auth()` middleware of express-oauth2-jwt-bearer.
 * @param {Error} err
 * @returns {ErrorWithStatusCode}
 */
exports.makeAuthenticationError = (err) => {
  if (err.name !== 'InvalidTokenError')
    return new ErrorWithStatusCode(
      401,
      'Missing or malformed access token. Please provide it in the request headers, as "Authorization: Bearer <access token>".',
    );
  if (AUTH_SERVER_FAILURE.test(err.message)) {
    logUnexpectedError('access token verification', err);
    return new ErrorWithStatusCode(
      503,
      'Your access token could not be verified, because our authentication service is unavailable. Please try again later, with the same access token.',
    );
  }
  if (err.message.includes('"exp" claim'))
    return new ErrorWithStatusCode(
      401,
      'Your access token has expired. Please refresh it, or log in again.',
    );
  const details = TOKEN_ERROR_DETAILS.test(err.message)
    ? ` (${err.message})`
    : '';
  return new ErrorWithStatusCode(
    401,
    `Invalid access token${details}. Please request a new one, for the audience of this API.`,
  );
};

/**
 * Respond to a request that failed.
 * @param {string} endpoint
 * @param {import('express').Response} response
 * @param {unknown} err
 */
exports.sendError = (endpoint, response, err) => {
  if (err instanceof ErrorWithStatusCode) {
    console.warn(`${endpoint} responds ${err.statusCode}: ${err.message}`);
    response.status(err.statusCode).json({ error: err.message });
  } else {
    logUnexpectedError(endpoint, err);
    response.status(500).json({ error: UNEXPECTED_ERROR });
  }
};

/**
 * Log on a single line, because each line written to stderr can trigger a notification.
 * @param {string} context
 * @param {unknown} err
 */
function logUnexpectedError(context, err) {
  const details = err instanceof Error ? (err.stack ?? err.message) : err;
  console.error(
    `[api.v2] ${context} ERROR: ${String(details).replace(/\s+/g, ' ').slice(0, 1000)}`,
  );
}
