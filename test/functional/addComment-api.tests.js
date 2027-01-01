// @ts-check

const express = require('express');
const request = require('supertest');
const crypto = require('node:crypto');
const http = require('node:http');
const assert = require('node:assert');

const { injectOpenwhydAPIV2 } = require('../../app/api-v2/OpenwhydApiV2.js');
const {
  userCollection,
  UserNotFoundError,
} = require('../../app/infrastructure/mongodb/UserCollection.js');
const User = require('../../app/domain/user/User.js');

const { UNEXPECTED_ERROR } = require('../../app/api-v2/errors.js');
const postModel = require('../../app/models/post.js');
const commentModel = require('../../app/models/comment.js');
const {
  addComment,
} = require('../../app/api-v2/provisional-features/addComment.js');

describe('addComment API', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const user = new User('123', 'test user', []);
  const audience = 'http://localhost/api/v2/';
  const postId = '507f1f77bcf86cd799439011';

  const originalGetByUserId = userCollection.getByUserId;
  const originalFetchPostById = postModel.fetchPostById;
  const originalInsert = commentModel.insert;
  const originalDisableRateLimit = process.env.DISABLE_RATE_LIMIT;

  let issuer;
  let server;
  let app;
  let lookupCount;
  let postLookupCount;
  let insertCount;
  let insertedCommentData;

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

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    const address = server.address();
    assert(address && typeof address !== 'string');

    issuer = `http://127.0.0.1:${address.port}/`;
  });

  after(async () => {
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  beforeEach(() => {
    delete process.env.DISABLE_RATE_LIMIT;
    lookupCount = 0;
    postLookupCount = 0;
    insertCount = 0;
    insertedCommentData = null;

    userCollection.getByUserId = async () => {
      lookupCount++;
      return user;
    };

    postModel.fetchPostById = (id, callback) => {
      postLookupCount++;
      callback({ _id: id });
    };

    commentModel.insert = (data, callback) => {
      insertCount++;
      insertedCommentData = data;
      callback({ _id: 'comment123', ...data });
      return Promise.resolve();
    };

    app = express();
    app.use(express.json());

    injectOpenwhydAPIV2(
      app,
      { issuerBaseURL: issuer, urlPrefix: 'http://localhost' },
      {
        postTrack: async () => ({ url: 'http://localhost/track' }),
        addComment,
      },
    );
  });

  afterEach(() => {
    userCollection.getByUserId = originalGetByUserId;
    postModel.fetchPostById = originalFetchPostById;
    commentModel.insert = originalInsert;
    if (originalDisableRateLimit === undefined)
      delete process.env.DISABLE_RATE_LIMIT;
    else process.env.DISABLE_RATE_LIMIT = originalDisableRateLimit;
  });

  function makeToken(claims) {
    const encode = (value) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');

    const header = encode({
      alg: 'RS256',
      typ: 'JWT',
      kid: 'test-key',
    });

    const payload = encode({
      iss: issuer,
      aud: audience,
      sub: 'auth0|507f1f77bcf86cd799439000',
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    });

    const input = `${header}.${payload}`;

    const signature = crypto.sign('RSA-SHA256', Buffer.from(input), privateKey);

    return `${input}.${signature.toString('base64url')}`;
  }

  function authenticatedRequest() {
    return request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'comments:write' }), {
        type: 'bearer',
      });
  }

  it('returns 401 without a token', async () => {
    const response = await request(app)
      .post('/api/v2/addComment')
      .send({ pId: postId, text: 'Hello!' })
      .expect('Content-Type', /json/)
      .expect(401);

    assert.match(response.body.error, /Authorization: Bearer/);
    assert.equal(lookupCount, 0);
    assert.equal(insertCount, 0);
  });

  it('rejects a token without comments:write scope', async () => {
    const response = await request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'read:tracks' }), { type: 'bearer' })
      .send({ pId: postId, text: 'Hello!' })
      .expect(403);

    assert.match(response.body.error, /lacks the "comments:write" scope/);
    assert.equal(lookupCount, 0);
    assert.equal(insertCount, 0);
  });

  it('accepts comments:write among other scopes', async () => {
    const response = await request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'openid comments:write read:tracks' }), {
        type: 'bearer',
      })
      .send({ pId: postId, text: 'Hello!' })
      .expect(200);

    assert.equal(response.body._id, 'comment123');
    assert.equal(response.body.uId, user.id);
    assert.equal(response.body.pId, postId);
    assert.equal(response.body.text, 'Hello!');

    assert.equal(lookupCount, 1);
    assert.equal(postLookupCount, 1);
    assert.equal(insertCount, 1);

    assert.deepEqual(insertedCommentData, {
      uId: user.id,
      pId: postId,
      text: 'Hello!',
    });
  });

  it('normalizes uppercase post IDs before inserting comments', async () => {
    const uppercasePostId = postId.toUpperCase();

    const response = await authenticatedRequest()
      .send({ pId: uppercasePostId, text: 'Hello!' })
      .expect(200);

    assert.equal(response.body.pId, postId);
    assert.equal(response.body.text, 'Hello!');

    assert.equal(lookupCount, 1);
    assert.equal(postLookupCount, 1);
    assert.equal(insertCount, 1);

    assert.deepEqual(insertedCommentData, {
      uId: user.id,
      pId: postId,
      text: 'Hello!',
    });
  });

  it('rejects a missing text field', async () => {
    const response = await authenticatedRequest()
      .send({ pId: postId })
      .expect(400);

    assert.equal(typeof response.body.error, 'string');
    assert.equal(insertCount, 0);
  });

  it('accepts a text of 5000 characters', async () => {
    await authenticatedRequest()
      .send({ pId: postId, text: 'a'.repeat(5000) })
      .expect(200);

    assert.equal(insertCount, 1);
  });

  it('rejects a text of more than 5000 characters', async () => {
    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'a'.repeat(5001) })
      .expect(400);

    assert.match(response.body.error, /5000 characters/);
    assert.equal(postLookupCount, 0);
    assert.equal(insertCount, 0);
  });

  it('returns 429 after 6 requests per minute from the same user', async () => {
    for (let i = 0; i < 6; i++) {
      await authenticatedRequest()
        .send({ pId: postId, text: 'Hello!' })
        .expect(200);
    }

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect('Content-Type', /json/)
      .expect('Retry-After', /^\d+$/)
      .expect(429);

    assert.equal(
      response.body.error,
      'Too many comments, please try again later',
    );
    assert.equal(insertCount, 6);

    // other users are not affected, even from the same IP address
    userCollection.getByUserId = async () => new User('456', 'other user', []);
    await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(200);
  });

  it('does not limit the rate of requests if DISABLE_RATE_LIMIT is true', async () => {
    process.env.DISABLE_RATE_LIMIT = 'true';

    for (let i = 0; i < 7; i++) {
      await authenticatedRequest()
        .send({ pId: postId, text: 'Hello!' })
        .expect(200);
    }

    assert.equal(insertCount, 7);
  });

  it('returns 429 when the comment model rejects a comment posted too quickly', async () => {
    commentModel.insert = (data, callback) => {
      callback({ error: commentModel.TOO_QUICK_ERROR });
      return Promise.resolve();
    };

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(429);

    assert.equal(response.body.error, commentModel.TOO_QUICK_ERROR);
  });

  it('rejects an empty text', async () => {
    const response = await authenticatedRequest()
      .send({ pId: postId, text: ' ' })
      .expect(400);

    assert.equal(response.body.error, 'invalid parameter: text is empty');
    assert.equal(insertCount, 0);
  });

  it('returns 500 instead of 404 when the post cannot be fetched from the database', async () => {
    postModel.fetchPostById = (id, callback) => callback(undefined);

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });

  it('tells when the access token has expired', async () => {
    const response = await request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'comments:write', exp: 1 }), { type: 'bearer' })
      .send({ pId: postId, text: 'Hello!' })
      .expect(401);

    assert.match(response.body.error, /has expired. Please refresh it/);
  });

  it('tells why the access token is invalid', async () => {
    const response = await request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'comments:write', aud: 'other-api' }), {
        type: 'bearer',
      })
      .send({ pId: postId, text: 'Hello!' })
      .expect(401);

    assert.match(response.body.error, /Unexpected 'aud' value/);
  });

  /** @type {Array<[string, () => string]>} */
  const brokenAuthServers = [
    ['unreachable', () => 'http://127.0.0.1:1/'],
    ['failing', () => `${issuer}not-found/`],
  ];
  for (const [description, url] of brokenAuthServers) {
    it(`returns 503 without details when the authentication service is ${description}`, async () => {
      const appWithoutAuth = express();
      injectOpenwhydAPIV2(
        appWithoutAuth,
        { issuerBaseURL: url(), urlPrefix: 'http://localhost' },
        { postTrack: async () => ({ url: '' }), addComment },
      );

      const originalConsoleError = console.error;
      const logs = [];
      console.error = (...args) => logs.push(args.join(' '));
      let response;
      try {
        response = await request(appWithoutAuth)
          .post('/api/v2/addComment')
          .auth(makeToken({ scope: 'comments:write' }), { type: 'bearer' })
          .expect(503);
      } finally {
        console.error = originalConsoleError;
      }

      assert.equal(logs.length, 1); // logged once, on a single line, with the endpoint
      assert.match(
        logs[0],
        /^\[api\.v2\] \/api\/v2\/addComment ERROR: [^\n]+$/,
      );

      assert.match(response.body.error, /try again later/);
      assert.doesNotMatch(response.body.error, /fetch|ECONN|127\.0\.0\.1/);
    });
  }

  it('returns 401 when the user does not exist', async () => {
    userCollection.getByUserId = async () => {
      throw new UserNotFoundError();
    };

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(401);

    assert.match(response.body.error, /not found on Openwhyd/);
  });

  it('returns 401 when the token does not belong to an Openwhyd user', async () => {
    await request(app)
      .post('/api/v2/addComment')
      .auth(makeToken({ scope: 'comments:write', sub: 'app@clients' }), {
        type: 'bearer',
      })
      .send({ pId: postId, text: 'Hello!' })
      .expect(401);

    assert.equal(lookupCount, 0);
  });

  it('does not disclose database errors', async () => {
    userCollection.getByUserId = async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1:27017');
    };

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });

  it('rejects an invalid post ID', async () => {
    const response = await authenticatedRequest()
      .send({ pId: 'invalid-id', text: 'Hello!' })
      .expect(400);

    assert.equal(response.body.error, 'invalid parameter: pId');
    assert.equal(postLookupCount, 0);
    assert.equal(insertCount, 0);
  });

  it('returns 404 when the post does not exist', async () => {
    postModel.fetchPostById = (id, callback) => callback(null);

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(404);

    assert.equal(response.body.error, 'post not found');
    assert.equal(insertCount, 0);
  });

  it('returns an error when comment insertion fails', async () => {
    commentModel.insert = (data, callback) => {
      insertCount++;
      callback({ error: 'comment insertion failed' });
      return Promise.resolve();
    };

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
    assert.equal(insertCount, 1);
  });

  it('handles an asynchronous comment insertion rejection', async () => {
    commentModel.insert = () => {
      insertCount++;
      return Promise.reject(new Error('username lookup failed'));
    };

    const response = await authenticatedRequest()
      .send({ pId: postId, text: 'Hello!' })
      .expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
    assert.equal(insertCount, 1);
  });
});
