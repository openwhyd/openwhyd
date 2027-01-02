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
      await postModel.savePost(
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

  describe('when something goes wrong', () => {
    const pId = '507f1f77bcf86cd799439011';
    const newId = '507f1f77bcf86cd799439012';
    const [author, user, mentioned1, mentioned2] = [0, 1, 2, 3].map(
      (i) => `507f1f77bcf86cd79943900${i}`,
    );
    const post = { uId: author, uNm: 'author', eId: '/yt/abc', name: 'track' };
    const originals = {
      console: { log: console.log, error: console.error },
      notifModel: { ...notifModel },
      searchModel: { ...searchModel },
    };
    /** @type {string[]} */
    let errors;
    /** @type {any[]} */
    let results;
    const handler = (...args) => results.push(args);
    const dbError = async () => {
      throw new Error('db error');
    };
    const runBackgroundTasks = () =>
      new Promise((resolve) => setTimeout(resolve, 20));
    /** @param {object} collection */
    const setPostCollection = (collection) => {
      mongodb.collections['post'] = /** @type {any} */ (collection);
    };

    beforeEach(() => {
      errors = [];
      results = [];
      console.log = () => {};
      console.error = (message) => errors.push(message);
      searchModel.indexTyped = () => {};
      notifModel.post = () => {};
    });

    afterEach(() => {
      Object.assign(console, originals.console);
      Object.assign(notifModel, originals.notifModel);
      Object.assign(searchModel, originals.searchModel);
    });

    it('notifies all mentioned users, even if a notification fails', async () => {
      const calls = [];
      notifModel.mention = async (post, comment, uId) => {
        calls.push(uId);
        if (uId === mentioned1) throw new Error('notif error');
      };
      const text = `@[A](user:${mentioned1}) @[B](user:${mentioned2})`;
      setPostCollection({
        insertOne: async () => ({ insertedId: newId }),
        findOne: async () => ({ _id: newId, ...post, text }),
      });
      await postModel.savePost({ ...post, text }, handler);
      await runBackgroundTasks();
      assert.equal(results.length, 1);
      assert.deepEqual(calls, [mentioned1, mentioned2]);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /notify mentioned user.*notif error/);
    });

    it('returns the inserted post, even if it cannot be fetched from the database', async () => {
      setPostCollection({
        insertOne: async () => ({ insertedId: newId }),
        findOne: dbError,
      });
      await postModel.savePost({ ...post }, handler);
      assert.deepEqual(results, [[{ _id: newId, ...post, isNew: true }]]);
      assert.equal(errors.length, 1);
    });

    it('calls back without post when an update fails, instead of returning the previous version', async () => {
      setPostCollection({
        updateOne: dbError,
        findOne: async () => ({ _id: pId, ...post }),
      });
      await postModel.savePost({ _id: pId, ...post }, handler);
      assert.deepEqual(results, [[]]);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^\[post\] savePost, .*db error/);
    });

    it('returns the repost, even if the notification and the counter of reposts fail', async () => {
      notifModel.repost = async () => {
        throw new Error('notif error');
      };
      setPostCollection({
        insertOne: async () => ({ insertedId: newId }),
        findOne: async ({ _id }) => ({ _id, ...post }),
        updateOne: dbError,
      });
      await postModel.rePost(pId, { uId: user }, handler);
      await runBackgroundTasks();
      assert.equal(results.length, 1);
      assert.equal(String(results[0][0]._id), newId);
      assert.equal(errors.length, 2);
      assert.match(errors.join(), /notif\.repost.*notif error/);
      assert.match(errors.join(), /incrRepostCounter.*db error/);
    });

    it('keeps a post in the search index when it could not be deleted', async () => {
      let deletedDocs = 0;
      searchModel.deleteDoc = () => {
        deletedDocs++;
      };
      setPostCollection({
        findOne: async () => ({ _id: pId, ...post }),
        deleteOne: dbError,
      });
      await assert.rejects(
        async () => postModel.deletePost(pId, author, handler),
        /db error/,
      );
      assert.deepEqual(results, []);
      assert.equal(deletedDocs, 0);
    });
  });
});
