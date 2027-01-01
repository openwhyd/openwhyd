// @ts-check
// $ npx mocha test/functional/legacy-post-api.tests.js --exit

const assert = require('node:assert');
const express = require('express');
const request = require('supertest');

describe('legacy post API', () => {
  const uId = '507f1f77bcf86cd799439000';
  const postId = '507f1f77bcf86cd799439011';
  const track = { action: 'insert', eId: '/yt/0Py06HxGqdk', name: 'dummy' };

  /** @type {any} */
  let postModel;
  /** @type {any} */
  let originalPostModel;
  /** @type {any[]} */
  let savedPosts;
  /** @type {import('express').Express} */
  let app;

  before(() => {
    process.env.LAST_FM_API_KEY ??= 'dummy'; // required when loading the controller
    process.env.LAST_FM_API_SECRET ??= 'dummy';
    postModel = require('../../app/models/post.js');
    const { controller } = require('../../app/controllers/api/post.js');

    app = express();
    app.use(express.json());
    app.post('/api/post', async (req, res) => {
      Object.assign(req, {
        logToConsole: () => {},
        getUser: async () => ({ id: uId, name: 'test user' }),
      });
      Object.assign(res, {
        legacyRender: (
          /** @type {any} */ body,
          /** @type {any} */ _data,
          /** @type {any} */ _headers,
          /** @type {number} */ statusCode,
        ) => res.status(statusCode).json(body),
      });
      await controller(req, {}, res, /** @type {any} */ ({}));
    });
  });

  beforeEach(() => {
    savedPosts = [];
    originalPostModel = { ...postModel };
    postModel.fetchPostById = (id, callback) => callback({ _id: id, uId });
    postModel.savePost = (post, callback) => {
      savedPosts.push(post);
      callback(post);
    };
  });

  afterEach(() => {
    Object.assign(postModel, originalPostModel);
  });

  /** @param {object} params */
  const insert = (params) =>
    request(app)
      .post('/api/post')
      .send({ ...track, ...params })
      .timeout(1000);

  it('updates an existing post', async () => {
    await insert({ _id: postId }).expect(200);

    assert.equal(savedPosts.length, 1);
    assert.equal(savedPosts[0]._id, postId);
  });

  it('rejects the update of a post that does not exist', async () => {
    postModel.fetchPostById = (id, callback) => callback(null);

    const response = await insert({ _id: postId }).expect(400);

    assert.deepEqual(response.body, { error: 'post not found' });
    assert.deepEqual(savedPosts, []);
  });

  it('rejects the update of a post that cannot be fetched from the database', async () => {
    postModel.fetchPostById = (id, callback) => callback(undefined);

    const response = await insert({ _id: postId }).expect(400);

    assert.match(response.body.error, /unexpected error/);
    assert.deepEqual(savedPosts, []);
  });

  it("rejects the update of another user's post", async () => {
    postModel.fetchPostById = (id, callback) =>
      callback({ _id: id, uId: 'other user' });

    const response = await insert({ _id: postId }).expect(400);

    assert.match(response.body.error, /another user's post/);
    assert.deepEqual(savedPosts, []);
  });

  for (const param of ['_id', 'pId']) {
    it(`rejects an invalid ${param}`, async () => {
      const response = await insert({ [param]: 'invalid-id' }).expect(400);

      assert.deepEqual(response.body, { error: `invalid parameter: ${param}` });
      assert.deepEqual(savedPosts, []);
    });
  }
});
