// @ts-check

// $ npx mocha test/functional/addComment-api.tests.js --exit

const assert = require('node:assert');

const {
  setupApiV2,
  itBehavesLikeAnApiV2Endpoint,
} = require('./helpers/apiV2.js');
const User = require('../../app/domain/user/User.js');
const { UNEXPECTED_ERROR } = require('../../app/api-v2/errors.js');
const postModel = require('../../app/models/post.js');
const commentModel = require('../../app/models/comment.js');
const {
  addComment,
} = require('../../app/api-v2/provisional-features/addComment.js');

describe('addComment API', () => {
  const scope = 'comments:write';
  const postId = '507f1f77bcf86cd799439011';
  const validBody = { pId: postId, text: 'Hello!' };

  const api = setupApiV2({ addComment });

  /** @type {string[]} */
  let fetchedPostIds;
  /** @type {object[]} */
  let insertedComments;

  beforeEach(() => {
    fetchedPostIds = [];
    insertedComments = [];

    api.stub(postModel, 'fetchPostById', (id, callback) => {
      fetchedPostIds.push(id);
      callback({ _id: id });
    });

    api.stub(commentModel, 'insert', async (data, callback) => {
      insertedComments.push(data);
      callback({ _id: 'comment123', ...data });
    });
  });

  /** @param {object} body */
  const postComment = (body) => api.post('addComment', { scope }).send(body);

  itBehavesLikeAnApiV2Endpoint(api, {
    name: 'addComment',
    scope,
    validBody,
    rateLimit: 6,
  });

  it('inserts and returns the comment', async () => {
    const response = await postComment(validBody).expect(200);

    const comment = { uId: api.user.id, pId: postId, text: 'Hello!' };
    assert.deepEqual(response.body, { _id: 'comment123', ...comment });
    assert.deepEqual(fetchedPostIds, [postId]);
    assert.deepEqual(insertedComments, [comment]);
  });

  it('normalizes uppercase post IDs before inserting comments', async () => {
    const response = await postComment({
      pId: postId.toUpperCase(),
      text: 'Hello!',
    }).expect(200);

    const comment = { uId: api.user.id, pId: postId, text: 'Hello!' };
    assert.deepEqual(response.body, { _id: 'comment123', ...comment });
    assert.deepEqual(fetchedPostIds, [postId]);
    assert.deepEqual(insertedComments, [comment]);
  });

  it('accepts a text of 5000 characters', async () => {
    await postComment({ pId: postId, text: 'a'.repeat(5000) }).expect(200);

    assert.equal(insertedComments.length, 1);
  });

  /** @type {Array<[string, object, RegExp]>} */
  const invalidBodies = [
    ['a missing text', { pId: postId }, /must have required property 'text'/],
    ['an empty text', { pId: postId, text: ' ' }, /text is empty/],
    [
      'a text of more than 5000 characters',
      { pId: postId, text: 'a'.repeat(5001) },
      /5000 characters/,
    ],
    [
      'an invalid post ID',
      { pId: 'invalid-id', text: 'Hello!' },
      /^invalid parameter: pId$/,
    ],
  ];
  for (const [description, body, expectedError] of invalidBodies) {
    it(`rejects ${description}`, async () => {
      const response = await postComment(body).expect(400);

      assert.match(response.body.error, expectedError);
      assert.deepEqual(fetchedPostIds, []);
      assert.deepEqual(insertedComments, []);
    });
  }

  it('returns 404 when the post does not exist', async () => {
    api.stub(postModel, 'fetchPostById', (id, callback) => callback(null));

    const response = await postComment(validBody).expect(404);

    assert.equal(response.body.error, 'post not found');
    assert.deepEqual(insertedComments, []);
  });

  it('returns 500 instead of 404 when the post cannot be fetched from the database', async () => {
    api.stub(postModel, 'fetchPostById', (id, callback) => callback(undefined));

    const response = await postComment(validBody).expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
    assert.deepEqual(insertedComments, []);
  });

  it('limits the rate of requests per user, not per IP address', async () => {
    for (let i = 0; i < 6; i++) await postComment(validBody).expect(200);
    await postComment(validBody).expect(429);

    api.loginAs(new User('456', 'other user', []));
    await postComment(validBody).expect(200);
  });

  it('does not limit the rate of requests if DISABLE_RATE_LIMIT is true', async () => {
    process.env.DISABLE_RATE_LIMIT = 'true';

    for (let i = 0; i < 7; i++) await postComment(validBody).expect(200);

    assert.equal(insertedComments.length, 7);
  });

  it('returns 429 when the comment model rejects a comment posted too quickly', async () => {
    api.stub(commentModel, 'insert', async (data, callback) =>
      callback({ error: commentModel.TOO_QUICK_ERROR }),
    );

    const response = await postComment(validBody).expect(429);

    assert.equal(response.body.error, commentModel.TOO_QUICK_ERROR);
  });

  it('returns 500 without details when comment insertion fails', async () => {
    api.stub(commentModel, 'insert', async (data, callback) =>
      callback({ error: 'comment insertion failed' }),
    );

    const response = await postComment(validBody).expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });

  it('returns 500 without details when comment insertion is rejected asynchronously', async () => {
    api.stub(commentModel, 'insert', async () => {
      throw new Error('username lookup failed');
    });

    const response = await postComment(validBody).expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });
});
