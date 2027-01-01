// @ts-check

const assert = require('node:assert');

const mongodb = require('../../app/models/mongodb.js');
const commentModel = require('../../app/models/comment.js');

describe('comment model', () => {
  const originalCollections = { ...mongodb.collections };
  const uId = '507f1f77bcf86cd799439000';
  const pId = '507f1f77bcf86cd799439011';
  let insertCount;

  beforeEach(() => {
    insertCount = 0;
    Object.assign(mongodb.collections, {
      user: { findOne: async () => ({ name: 'test user' }) },
      post: { findOne: async () => null }, // post not found => no notifications
      comment: {
        findOne: async () => null,
        insertOne: async () => {
          insertCount++;
          return { insertedId: 'dummy' };
        },
      },
    });
  });

  afterEach(() => {
    for (const name of ['user', 'post', 'comment'])
      delete mongodb.collections[name];
    Object.assign(mongodb.collections, originalCollections);
  });

  /** @param {string} text */
  const insert = (text) =>
    new Promise((resolve, reject) =>
      commentModel.insert({ uId, pId, text }, resolve).catch(reject),
    );

  it('accepts comments of 5000 characters, including emojis', async () => {
    await insert('🎵'.repeat(5000));
    assert.equal(insertCount, 1);
  });

  it('does not throw when notifying about a post that does not exist', async () => {
    const rejections = [];
    const onRejection = (err) => rejections.push(err);
    process.on('unhandledRejection', onRejection);
    try {
      await insert('hello');
      await new Promise((resolve) => setTimeout(resolve, 20)); // let notifyUsers() run in the background
    } finally {
      process.off('unhandledRejection', onRejection);
    }
    assert.deepEqual(rejections, []);
  });

  it('returns the inserted comment, even if the database fails right after insertion', async () => {
    // @ts-ignore
    mongodb.collections.comment.findOne = async (query) => {
      if (query._id) throw new Error('db error');
      return null;
    };
    const comment = await Promise.race([
      insert(' hello '),
      new Promise((resolve) => setTimeout(resolve, 100, 'no response')),
    ]);
    assert.deepEqual(comment, {
      _id: 'dummy',
      uId,
      uNm: 'test user',
      pId,
      text: 'hello',
    });
  });

  it('rejects comments of more than 5000 characters', async () => {
    const result = await insert('a'.repeat(5001));
    assert.match(result.error, /too long/);
    assert.equal(insertCount, 0);
  });
});
