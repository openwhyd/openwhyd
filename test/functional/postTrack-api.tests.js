// @ts-check

// $ npx mocha test/functional/postTrack-api.tests.js

const express = require('express');
const request = require('supertest');
const crypto = require('crypto');
const http = require('http');
const { injectOpenwhydAPIV2 } = require('../../app/api-v2/OpenwhydApiV2.js');
const {
  userCollection,
} = require('../../app/infrastructure/mongodb/UserCollection.js');
const User = require('../../app/domain/user/User.js');
const assert = require('assert');

describe('postTrack API', () => {
  it('should return a 401 with a JSON error message when trying to post a track without token', async () => {
    const app = express();
    injectOpenwhydAPIV2(
      app,
      {
        issuerBaseURL:
          process.env.AUTH0_ISSUER_BASE_URL ?? 'https://dummy.eu.auth0.com', // identifier of the Auth0 account
        urlPrefix: `http://localhost`, // identifier of Openwhyd API v2, as set on Auth0
      },
      {
        postTrack: () => Promise.resolve({ url: 'dummy' }),
      },
    );

    const response = await request(app)
      .post('/api/v2/postTrack')
      .set('Accept', 'application/json')
      .send({})
      .expect('Content-Type', /json/)
      .expect(401); // thrown by checkAuthOrThrow()

    assert.equal(response.body.error, 'Unauthorized'); // thrown by checkAuthOrThrow()
  });

  describe('postTrack API scopes', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const user = new User('123', 'test user', []);
    const originalGetByUserId = userCollection.getByUserId;
    const audience = 'http://localhost/api/v2/';
    /** @type {string} */
    let issuer;
    /** @type {import('http').Server} */
    let server;
    /** @type {import('express').Express} */
    let app;
    /** @type {number} */
    let lookupCount;
    /** @type {number} */
    let postCount;

    before(async () => {
      const authServer = express();
      authServer.get('/.well-known/openid-configuration', (req, res) =>
        res.json({ issuer, jwks_uri: `${issuer}jwks` }),
      );
      authServer.get('/jwks', (req, res) =>
        res.json({
          keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-key' }],
        }),
      );
      server = http.createServer(authServer);
      await /** @type {Promise<void>} */ (
        new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      );
      const address = server.address();
      assert(address && typeof address !== 'string');
      issuer = `http://127.0.0.1:${address.port}/`;
    });

    after(async () => {
      await /** @type {Promise<void>} */ (
        new Promise((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        )
      );
    });

    beforeEach(() => {
      lookupCount = 0;
      postCount = 0;
      userCollection.getByUserId = async () => {
        lookupCount++;
        return user;
      };
      app = express();
      app.use(express.json());
      injectOpenwhydAPIV2(
        app,
        { issuerBaseURL: issuer, urlPrefix: 'http://localhost' },
        {
          postTrack: async () => {
            postCount++;
            return { url: 'http://localhost/track' };
          },
        },
      );
    });

    afterEach(() => {
      userCollection.getByUserId = originalGetByUserId;
    });

    /** @typedef {{ scope?: string, permissions?: string[], aud?: string }} TokenClaims */

    /** @param {TokenClaims} claims */
    function makeToken(claims) {
      /** @param {object} value */
      const encode = (value) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
      const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key' });
      const payload = encode({
        iss: issuer,
        aud: audience,
        sub: 'auth0|123',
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
    }

    /** @type {Array<[string, TokenClaims]>} */
    const rejectedClaims = [
      ['no scope', {}],
      ['an unrelated scope', { scope: 'read:tracks' }],
      ['a similar scope', { scope: 'post:track-extra' }],
      ['a permission but no scope', { permissions: ['post:track'] }],
    ];
    for (const [description, claims] of rejectedClaims) {
      it(`rejects a valid token with ${description}`, async () => {
        const response = await request(app)
          .post('/api/v2/postTrack')
          .auth(makeToken(claims), { type: 'bearer' })
          .send({ url: 'https://example.com/track', title: 'Track' })
          .expect(403);
        assert.equal(typeof response.body.error, 'string');
        assert.equal(lookupCount, 0);
        assert.equal(postCount, 0);
      });
    }

    it('accepts a token with post:track among other scopes', async () => {
      const response = await request(app)
        .post('/api/v2/postTrack')
        .auth(makeToken({ scope: 'openid post:track read:tracks' }), {
          type: 'bearer',
        })
        .send({ url: 'https://example.com/track', title: 'Track' })
        .expect(200);
      assert.deepEqual(response.body, { url: 'http://localhost/track' });
      assert.equal(lookupCount, 1);
      assert.equal(postCount, 1);
    });

    it('rejects a token with the scope but an invalid audience', async () => {
      await request(app)
        .post('/api/v2/postTrack')
        .auth(makeToken({ scope: 'post:track', aud: 'other-api' }), {
          type: 'bearer',
        })
        .send({ url: 'https://example.com/track', title: 'Track' })
        .expect(401);
      assert.equal(lookupCount, 0);
      assert.equal(postCount, 0);
    });
  });
});
