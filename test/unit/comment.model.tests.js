// @ts-check

const assert = require('node:assert');

const mongodb = require('../../app/models/mongodb.js');
const commentModel = require('../../app/models/comment.js');
const notifModel = require('../../app/models/notif.js');
const notifEmails = require('../../app/models/notifEmails.js');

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

  it('notifies each concerned user once, even if a notification fails', async () => {
    const [mentioned, author, commenter] = [1, 2, 3].map(
      (i) => `507f1f77bcf86cd79943900${i}`,
    );
    Object.assign(mongodb.collections.post, {
      findOne: async () => ({ _id: pId, uId: author, name: 'track' }),
    });
    Object.assign(mongodb.collections.comment, {
      find: () => ({
        project: () => ({
          toArray: async () =>
            [author, commenter, commenter, mentioned].map((uId) => ({ uId })),
        }),
      }),
    });
    const calls = [];
    const errors = [];
    const originalNotifModel = { ...notifModel };
    const originalConsoleError = console.error;
    Object.assign(notifModel, {
      mention: async (post, comment, uId) => {
        calls.push(['mention', uId]);
        throw new Error('db error');
      },
      comment: async (post) => {
        calls.push(['comment', post.uId]);
        throw new Error('db error');
      },
      commentReply: async (post, comment, uId, cb) => {
        calls.push(['commentReply', uId]);
        cb();
      },
    });
    console.error = (message) => errors.push(message);
    try {
      await insert(`hello @[Someone](user:${mentioned})`);
      await new Promise((resolve) => setTimeout(resolve, 50)); // let notifyUsers() run in the background
    } finally {
      console.error = originalConsoleError;
      Object.assign(notifModel, originalNotifModel);
    }
    assert.deepEqual(calls, [
      ['mention', mentioned],
      ['comment', author],
      ['commentReply', commenter],
    ]);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /notify mentioned user.*db error/);
    assert.match(errors[1], /notify post author.*db error/);
  });

  it('notifies the next users, even if the email to the author of the post fails', async () => {
    const [author, commenter] = [1, 2].map(
      (i) => `507f1f77bcf86cd79943900${i}`,
    );
    Object.assign(mongodb.collections.post, {
      findOne: async () => ({ _id: pId, uId: author, name: 'track' }),
    });
    Object.assign(mongodb.collections.comment, {
      find: () => ({
        project: () => ({ toArray: async () => [{ uId: commenter }] }),
      }),
    });
    mongodb.collections.notif = /** @type {any} */ ({
      updateOne: async () => ({}),
    });
    const calls = [];
    const errors = [];
    const originalNotifEmails = { ...notifEmails };
    const originalConsoleError = console.error;
    Object.assign(notifEmails, {
      sendComment: async (post) => {
        calls.push(['sendComment', post.uId]);
        throw new Error('email error');
      },
      sendCommentReply: async (post, comment, uId, cb) => {
        calls.push(['sendCommentReply', uId]);
        cb();
      },
    });
    console.error = (message) => errors.push(message);
    try {
      await insert('hello');
      await new Promise((resolve) => setTimeout(resolve, 50)); // let notifyUsers() run in the background
    } finally {
      console.error = originalConsoleError;
      Object.assign(notifEmails, originalNotifEmails);
      delete mongodb.collections.notif;
    }
    assert.deepEqual(calls, [
      ['sendComment', author],
      ['sendCommentReply', commenter],
    ]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /notify post author.*email error/);
  });

  it('rejects comments of more than 5000 characters', async () => {
    const result = await insert('a'.repeat(5001));
    assert.match(result.error, /too long/);
    assert.equal(insertCount, 0);
  });
});
