// @ts-check

/**
 * Helpers to test the endpoints of Openwhyd's API v2, without Auth0 nor database.
 *
 * @example
 * describe('addComment API', () => {
 *   const api = setupApiV2({ addComment });
 *
 *   beforeEach(() => {
 *     api.stub(commentModel, 'insert', async (data, callback) => callback(data)); // restored after each test
 *   });
 *
 *   itBehavesLikeAnApiV2Endpoint(api, {
 *     name: 'addComment',
 *     scope: 'comments:write',
 *     validBody: { pId: '507f1f77bcf86cd799439011', text: 'Hello!' },
 *     rateLimit: 6,
 *   });
 *
 *   it('rejects an empty text', async () => {
 *     await api
 *       .post('addComment', { scope: 'comments:write' })
 *       .send({ pId: '507f1f77bcf86cd799439011', text: '' })
 *       .expect(400);
 *   });
 * });
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const request = require('supertest');

const { injectOpenwhydAPIV2 } = require('../../../app/api-v2/OpenwhydApiV2.js');
const { UNEXPECTED_ERROR } = require('../../../app/api-v2/errors.js');
const {
  userCollection,
  UserNotFoundError,
} = require('../../../app/infrastructure/mongodb/UserCollection.js');
const User = require('../../../app/domain/user/User.js');

const URL_PREFIX = 'http://localhost';
const KEY_ID = 'test-key';

/** @typedef {{ scope?: string, permissions?: string[], aud?: string, sub?: string, exp?: number }} TokenClaims */
/** @typedef {Partial<Parameters<typeof injectOpenwhydAPIV2>[2]>} ApiV2Features */
/** @typedef {ReturnType<typeof setupApiV2>} ApiV2 */

/**
 * Minimal replacement of Auth0: publishes the key that verifies the tokens made by `makeToken()`.
 */
function makeAuthServer() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  let issuer = '';
  const app = express();
  app.get('/.well-known/openid-configuration', (req, res) =>
    res.json({ issuer, jwks_uri: `${issuer}jwks` }),
  );
  app.get('/jwks', (req, res) =>
    res.json({
      keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KEY_ID }],
    }),
  );
  const server = http.createServer(app);

  return {
    getIssuer: () => issuer,

    async start() {
      await /** @type {Promise<void>} */ (
        new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      );
      const address = server.address();
      assert(address && typeof address !== 'string');
      issuer = `http://127.0.0.1:${address.port}/`;
    },

    async stop() {
      await /** @type {Promise<void>} */ (
        new Promise((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        )
      );
    },

    /** @param {TokenClaims} claims */
    makeToken(claims) {
      /** @param {object} value */
      const encode = (value) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
      const header = encode({ alg: 'RS256', typ: 'JWT', kid: KEY_ID });
      const payload = encode({
        iss: issuer,
        aud: `${URL_PREFIX}/api/v2/`,
        sub: 'auth0|507f1f77bcf86cd799439000',
        exp: Math.floor(Date.now() / 1000) + 60,
        ...claims,
      });
      const input = `${header}.${payload}`;
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(input),
        privateKey,
      );
      return `${input}.${signature.toString('base64url')}`;
    },
  };
}

/**
 * To be called from a `describe()` block: registers the hooks that start a new API before
 * each test, for a user who exists, and that restore everything afterwards.
 * @param {ApiV2Features} features - implementation of the endpoints to be tested
 */
function setupApiV2(features) {
  const authServer = makeAuthServer();
  const user = new User('123', 'test user', [{ id: 1, name: 'Chill Vibes' }]);
  /** @type {Array<() => void>} */
  let restoreFunctions = [];
  /** @type {import('express').Express} */
  let app;
  const originalDisableRateLimit = process.env.DISABLE_RATE_LIMIT;

  /** @param {string} issuerBaseURL */
  function makeApp(issuerBaseURL) {
    /** @type {any} */
    const countedFeatures = { postTrack: async () => ({ url: '' }) };
    for (const [name, feature] of Object.entries(features)) {
      countedFeatures[name] = (/** @type {any[]} */ ...args) => {
        api.featureCalls++;
        return /** @type {Function} */ (feature)(...args);
      };
    }
    const newApp = express();
    newApp.use(express.json());
    injectOpenwhydAPIV2(
      newApp,
      { issuerBaseURL, urlPrefix: URL_PREFIX },
      countedFeatures,
    );
    return newApp;
  }

  const api = {
    /** The user who is authenticated by default. */
    user,
    /** Number of times that a user was searched in the database, since the beginning of the test. */
    userLookups: 0,
    /** Number of requests that reached the implementation of an endpoint, since the beginning of the test. */
    featureCalls: 0,

    /**
     * Prepare a request to an endpoint. Call `.send(body)` on the result.
     * @param {string} endpoint - e.g. "addComment"
     * @param {TokenClaims | null} claims - of the access token, or null to send no token
     */
    post(endpoint, claims) {
      const req = request(app).post(`/api/v2/${endpoint}`);
      return claims
        ? req.auth(authServer.makeToken(claims), { type: 'bearer' })
        : req;
    },

    /**
     * Replace a function or property until the end of the test.
     * @template {object} T
     * @template {keyof T} K
     * @param {T} object
     * @param {K} key
     * @param {any} replacement
     */
    stub(object, key, replacement) {
      const original = object[key];
      restoreFunctions.push(() => {
        object[key] = original;
      });
      object[key] = replacement;
    },

    /**
     * Authenticate following requests as another user.
     * @param {User} otherUser
     */
    loginAs(otherUser) {
      api.stub(userCollection, 'getByUserId', async () => {
        api.userLookups++;
        return otherUser;
      });
    },

    /**
     * Simulate a failure of the authentication service.
     * @param {'unreachable' | 'failing'} state
     */
    breakAuthServer(state) {
      app = makeApp(
        state === 'unreachable'
          ? 'http://127.0.0.1:1/'
          : `${authServer.getIssuer()}not-found/`,
      );
    },
  };

  before(() => authServer.start());

  after(() => authServer.stop());

  beforeEach(() => {
    delete process.env.DISABLE_RATE_LIMIT;
    api.userLookups = 0;
    api.featureCalls = 0;
    api.loginAs(user);
    app = makeApp(authServer.getIssuer()); // rate limits are reset too
  });

  afterEach(() => {
    for (const restore of restoreFunctions.reverse()) restore();
    restoreFunctions = [];
    if (originalDisableRateLimit === undefined)
      delete process.env.DISABLE_RATE_LIMIT;
    else process.env.DISABLE_RATE_LIMIT = originalDisableRateLimit;
  });

  return api;
}

exports.setupApiV2 = setupApiV2;

/**
 * Checks the rules that all the endpoints of the API v2 must follow: authentication, scope, rate limit and errors.
 * @param {ApiV2} api
 * @param {object} endpoint
 * @param {string} endpoint.name - e.g. "addComment"
 * @param {string} endpoint.scope - required to call the endpoint
 * @param {object} endpoint.validBody - of a request that succeeds
 * @param {number} endpoint.rateLimit - number of requests that are accepted in a row
 */
exports.itBehavesLikeAnApiV2Endpoint = (
  api,
  { name, scope, validBody, rateLimit },
) => {
  describe('follows the rules of API v2 endpoints', () => {
    it('rejects requests without access token', async () => {
      const response = await api
        .post(name, null)
        .send(validBody)
        .expect('Content-Type', /json/)
        .expect(401);

      assert.match(response.body.error, /Authorization: Bearer/);
      assert.equal(api.userLookups, 0);
      assert.equal(api.featureCalls, 0);
    });

    /** @type {Array<[string, TokenClaims, RegExp]>} */
    const invalidTokens = [
      ['expired', { scope, exp: 1 }, /has expired. Please refresh it/],
      [
        'made for another audience',
        { scope, aud: 'other-api' },
        /Unexpected 'aud' value/,
      ],
      [
        'not associated to an Openwhyd user',
        { scope, sub: 'app@clients' },
        /not found on Openwhyd/,
      ],
    ];
    for (const [description, claims, expectedError] of invalidTokens) {
      it(`rejects access tokens that are ${description}`, async () => {
        const response = await api
          .post(name, claims)
          .send(validBody)
          .expect(401);

        assert.match(response.body.error, expectedError);
        assert.equal(api.userLookups, 0);
        assert.equal(api.featureCalls, 0);
      });
    }

    /** @type {Array<[string, TokenClaims]>} */
    const insufficientClaims = [
      ['no scope', {}],
      ['an unrelated scope', { scope: 'read:tracks' }],
      ['a similar scope', { scope: `${scope}-extra` }],
      ['a permission but no scope', { permissions: [scope] }],
    ];
    for (const [description, claims] of insufficientClaims) {
      it(`rejects access tokens with ${description}`, async () => {
        const response = await api
          .post(name, claims)
          .send(validBody)
          .expect(403);

        assert.ok(response.body.error.includes(`lacks the "${scope}" scope`));
        assert.equal(api.userLookups, 0);
        assert.equal(api.featureCalls, 0);
      });
    }

    it(`accepts access tokens with ${scope} among other scopes`, async () => {
      await api
        .post(name, { scope: `openid ${scope} read:tracks` })
        .send(validBody)
        .expect(200);

      assert.equal(api.userLookups, 1);
      assert.equal(api.featureCalls, 1);
    });

    it('rejects users who do not exist', async () => {
      api.stub(userCollection, 'getByUserId', async () => {
        throw new UserNotFoundError();
      });

      const response = await api
        .post(name, { scope })
        .send(validBody)
        .expect(401);

      assert.match(response.body.error, /not found on Openwhyd/);
      assert.equal(api.featureCalls, 0);
    });

    it('rejects unknown fields', async () => {
      const response = await api
        .post(name, { scope })
        .send({ ...validBody, unknownField: 'dummy' })
        .expect(400);

      assert.match(response.body.error, /must NOT have additional properties/);
      assert.equal(api.featureCalls, 0);
    });

    it(`responds 429 after ${rateLimit} request(s) in a row`, async () => {
      for (let i = 0; i < rateLimit; i++)
        await api.post(name, { scope }).send(validBody).expect(200);

      const response = await api
        .post(name, { scope })
        .send(validBody)
        .expect('Content-Type', /json/)
        .expect('Retry-After', /^\d+$/)
        .expect(429);

      assert.match(response.body.error, /try again later/);
      assert.equal(api.featureCalls, rateLimit);
    });

    it('does not disclose database errors', async () => {
      api.stub(userCollection, 'getByUserId', async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.1:27017');
      });

      const response = await api
        .post(name, { scope })
        .send(validBody)
        .expect(500);

      assert.equal(response.body.error, UNEXPECTED_ERROR);
    });

    for (const state of /** @type {const} */ (['unreachable', 'failing'])) {
      it(`responds 503 without details when the authentication service is ${state}`, async () => {
        api.breakAuthServer(state);
        /** @type {string[]} */
        const logs = [];
        api.stub(console, 'error', (/** @type {any[]} */ ...args) =>
          logs.push(args.join(' ')),
        );

        const response = await api
          .post(name, { scope })
          .send(validBody)
          .expect(503);

        assert.match(response.body.error, /try again later/);
        assert.doesNotMatch(response.body.error, /fetch|ECONN|127\.0\.0\.1/);

        // logged once, on a single line, with the endpoint
        assert.equal(logs.length, 1);
        assert.ok(logs[0].startsWith(`[api.v2] /api/v2/${name} ERROR: `));
        assert.ok(!logs[0].includes('\n'));
      });
    }
  });
};
