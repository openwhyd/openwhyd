// @ts-check

const assert = require('node:assert');

const {
  makeAuthenticationError,
  sendError,
  UNEXPECTED_ERROR,
} = require('../../app/api-v2/errors.js');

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

  it('does not consider a token as an outage because of the values it contains', () => {
    for (const message of [
      'Extension Header Parameter "request timed out" is not recognized',
      'Extension Header Parameter "connect ECONNREFUSED" is not recognized',
    ])
      assert.equal(
        makeAuthenticationError(invalidTokenError(message)).statusCode,
        401,
      );
  });

  it('does not consider a token without expiration date as expired', () => {
    const error = makeAuthenticationError(
      invalidTokenError('missing required "exp" claim'),
    );
    assert.equal(error.statusCode, 401);
    assert.doesNotMatch(error.message, /expired/);
  });

  it('does not disclose the reason if it is not a known one', () => {
    const error = makeAuthenticationError(
      invalidTokenError('Expected something else'),
    );
    assert.equal(error.statusCode, 401);
    assert.doesNotMatch(error.message, /something else/);
  });
});

describe('sendError', () => {
  it('logs the details of an unexpected error that is not an Error, without sending them', () => {
    const originalConsoleError = console.error;
    const logs = [];
    const sent = [];
    const response = {
      status: (code) => ({ json: (body) => sent.push([code, body]) }),
    };
    console.error = (...args) => logs.push(args.join(' '));
    try {
      // @ts-ignore
      sendError('/api/v2/dummy', response, { error: 'db failure' });
    } finally {
      console.error = originalConsoleError;
    }
    assert.deepEqual(sent, [[500, { error: UNEXPECTED_ERROR }]]);
    assert.deepEqual(logs, [
      "[api.v2] /api/v2/dummy ERROR: { error: 'db failure' }",
    ]);
  });
});
