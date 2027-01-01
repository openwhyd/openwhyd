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
    const logs = [];
    const originalConsoleError = console.error;
    console.error = (...args) => logs.push(args.join(' '));
    const rejections = [];
    const onRejection = (err) => rejections.push(err);
    process.on('unhandledRejection', onRejection);
    try {
      postModel.savePost(
        { uId: 'user1', eId: '/yt/abc', name: 'dummy' },
        (...args) => calls.push(args),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      console.error = originalConsoleError;
      process.off('unhandledRejection', onRejection);
    }
    assert.deepEqual(calls, [[]]);
    assert.equal(logs.length, 1);
    assert.match(
      logs[0],
      /^\[post\] savePost, uId: user1, eId: \/yt\/abc ERROR: Error: db error[^\n]*$/,
    );
    assert.deepEqual(rejections, []); // an unhandled rejection would stop the server
  });
});
