// @ts-check

const assert = require('node:assert');
const { format } = require('node:util');

const mongodb = require('../../app/models/mongodb.js');
const notifModel = require('../../app/models/notif.js');
const postModel = require('../../app/models/post.js');
const searchModel = require('../../app/models/search.js');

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
        { uId: 'user1', eId: '/yt/abc?token=secret', name: 'dummy' },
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

  for (const action of ['insert', 'update']) {
    it(`only logs identifiers when savePost() succeeds to ${action} a post`, async () => {
      const pId = '507f1f77bcf86cd799439011';
      const post = {
        uId: 'user1',
        eId: '/fi/https://a.b/c\nd.mp3?token=secret',
        text: 'private note',
      };
      mongodb.collections['post'] = /** @type {any} */ ({
        insertOne: async () => ({ insertedId: pId }),
        updateOne: async () => ({}),
        findOne: async () => ({ _id: pId, ...post }),
      });
      const logs = [];
      const originals = {
        log: console.log,
        indexTyped: searchModel.indexTyped,
        notifPost: notifModel.post,
      };
      console.log = (...args) => logs.push(format(...args));
      searchModel.indexTyped = () => {};
      notifModel.post = () => {};
      try {
        await new Promise((resolve) =>
          postModel.savePost(
            action === 'update' ? { _id: pId, ...post } : { ...post },
            resolve,
          ),
        );
      } finally {
        console.log = originals.log;
        searchModel.indexTyped = originals.indexTyped;
        notifModel.post = originals.notifPost;
      }
      assert.deepEqual(logs, [
        String.raw`[post] savePost {"uId":"user1","eId":"/fi/https://a.b/c\nd.mp3","pId":"${pId}"}`,
      ]);
    });
  }
});
