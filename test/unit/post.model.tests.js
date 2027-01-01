// @ts-check

const assert = require('node:assert');

const mongodb = require('../../app/models/mongodb.js');
const postModel = require('../../app/models/post.js');

describe('post model', () => {
  const originalPostCollection = mongodb.collections['post'];

  afterEach(() => {
    mongodb.collections['post'] = originalPostCollection;
  });

  it('calls back once, without post, when savePost() fails to insert it', async () => {
    // @ts-ignore
    mongodb.collections['post'] = {
      insertOne: async () => {
        throw new Error('db error');
      },
      findOne: async () => null,
    };
    const calls = [];
    const rejections = [];
    const onRejection = (err) => rejections.push(err);
    process.on('unhandledRejection', onRejection);
    try {
      postModel.savePost({ name: 'dummy' }, (...args) => calls.push(args));
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('unhandledRejection', onRejection);
    }
    assert.deepEqual(calls, [[]]);
    assert.deepEqual(rejections, []); // an unhandled rejection would stop the server
  });
});
