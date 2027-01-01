// @ts-check

const assert = require('node:assert');

const { makeAuthenticationError } = require('../../app/api-v2/errors.js');

/** @param {string} message */
const invalidTokenError = (message) =>
  Object.assign(new Error(message), { name: 'InvalidTokenError' });

describe('makeAuthenticationError', () => {
  for (const message of [
    '', // e.g. AggregateError from Node.js
    'Failed to fetch authorization server metadata',
    'Expected 200 OK from the JSON Web Key Set HTTP response',
    'JSON Web Key Set malformed',
    'request timed out',
    'connect ECONNREFUSED 127.0.0.1:443',
    'getaddrinfo ENOTFOUND openwhyd.eu.auth0.com',
  ]) {
    it(`considers "${message}" as a failure of the authentication service`, () => {
      assert.equal(
        makeAuthenticationError(invalidTokenError(message)).statusCode,
        503,
      );
    });
  }

  for (const message of [
    "Unexpected 'aud' value",
    'signature verification failed',
    'no applicable key found in the JSON Web Key Set',
  ]) {
    it(`considers "${message}" as an invalid token, and gives the reason`, () => {
      const error = makeAuthenticationError(invalidTokenError(message));
      assert.equal(error.statusCode, 401);
      assert.ok(error.message.includes(message));
    });
  }

  it('does not disclose the reason if it is not a known one', () => {
    const error = makeAuthenticationError(
      invalidTokenError('Expected something else'),
    );
    assert.equal(error.statusCode, 401);
    assert.doesNotMatch(error.message, /something else/);
  });
});
