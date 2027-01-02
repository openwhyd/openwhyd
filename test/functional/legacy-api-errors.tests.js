// @ts-check
// $ npx mocha test/functional/legacy-api-errors.tests.js --exit

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');

const genuine = require('../../app/genuine.js');
const rateLimiters = require('../../app/lib/rate-limiting.js');
const mongodb = require('../../app/models/mongodb.js');

const uId = '507f1f77bcf86cd799439000';
const otherUId = '507f1f77bcf86cd799439001';
const postId = '507f1f77bcf86cd799439011';

const dbError = async () => {
  throw new Error('db error');
};

/** Simulates a collection whose find() query returns `results`, or is rejected if it's a function. */
const findResults = (results) => ({
  find: () => ({
    project: () => ({
      toArray: typeof results === 'function' ? results : async () => results,
    }),
  }),
});

describe('legacy API endpoints, when something goes wrong', () => {
  const originalConsole = { error: console.error, log: console.log };
  const originalCollections = { ...mongodb.collections };
  /** @type {any} */
  let notifModel;
  /** @type {any} */
  let notifEmails;
  /** @type {any} */
  let searchModel;
  /** @type {any} */
  let originalNotifModel;
  /** @type {string} */
  let appDir;
  /** @type {import('express').Express} */
  let app;
  /** @type {string[]} */
  let errors;
  /** @type {any} */
  const features = {};

  before(() => {
    process.env.LAST_FM_API_KEY ??= 'dummy'; // required when loading the controller
    process.env.LAST_FM_API_SECRET ??= 'dummy';
    const appParams = /** @type {any} */ ({
      genuineSignupSecret: 'dummy',
      urlPrefix: 'http://localhost',
      paths: {},
    });
    process.appParams = { ...appParams, ...process.appParams };
    // config.js copied appParams already, if it was loaded by another test file
    Object.assign(require('../../app/models/config.js'), process.appParams);
    require('../../app/models/logging.js'); // adds renderJSON(), badRequest()...
    notifModel = require('../../app/models/notif.js');
    notifEmails = require('../../app/models/notifEmails.js');
    searchModel = require('../../app/models/search.js');
    const {
      Application,
    } = require('../../app/lib/my-http-wrapper/http/Application.js');

    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-test-'));
    fs.symlinkSync(
      path.resolve(__dirname, '../../app'),
      path.join(appDir, 'app'),
    );
    fs.mkdirSync(path.join(appDir, 'config'));
    fs.writeFileSync(
      path.join(appDir, 'config/app.route'),
      ['GET', 'POST']
        .map((method) => `${method} /api/{_subCtr} -> controllers.subdir`)
        .concat([
          'GET /search -> controllers.private.search',
          'GET /recent -> controllers.recentActivity',
          'GET /u/{id}/activity -> controllers.userLibrary',
          'GET /u/{id}/subscribers -> controllers.userLibrary',
          'GET /u/{id}/subscriptions -> controllers.userLibrary',
          'GET /u/{id} -> controllers.userLibrary',
          'GET /stream -> controllers.userLibrary',
          'GET /digest -> controllers.private.digest',
          'GET /u/{uId}/playlist/{plId}/edit -> controllers.private.playlistOrder',
          'POST /register -> controllers.private.register',
        ])
        .join('\n'),
    );
    app = new Application({
      appDir,
      features,
      uploadSettings: { uploadDir: appDir },
      // simulates a logged in user
      sessionMiddleware: (req, res, next) => {
        const user = { _id: uId, id: uId, name: 'test user' };
        Object.assign(req, {
          logToConsole: () => {},
          getUid: () => uId,
          getUser: async () => user,
          checkLogin: async () => user,
        });
        next();
      },
    }).getExpressApp();
  });

  after(() => {
    fs.rmSync(appDir, { recursive: true });
  });

  beforeEach(() => {
    // rate limiters are shared with the other test files
    for (const limiter of Object.values(rateLimiters))
      for (const ip of ['127.0.0.1', '::ffff:127.0.0.1'])
        /** @type {any} */ (limiter).resetKey?.(ip);
    originalNotifModel = { ...notifModel };
    errors = [];
    console.error = (message) => errors.push(message);
    console.log = () => {};
  });

  afterEach(() => {
    delete features.auth;
    Object.assign(console, originalConsole);
    Object.assign(notifModel, originalNotifModel);
    for (const name of Object.keys(mongodb.collections))
      delete mongodb.collections[name];
    Object.assign(mongodb.collections, originalCollections);
  });

  /** @param {object} collections */
  const setCollections = (collections) =>
    Object.assign(mongodb.collections, collections);

  /** @param {string} url */
  const get = (url) => request(app).get(url).timeout(1000);

  /** @param {string} url @param {object} body */
  const post = (url, body) =>
    request(app).post(url).type('form').send(body).timeout(1000);

  /** @param {import('supertest').Response} response @param {RegExp} context */
  const assertGenericError = (response, context) => {
    assert.match(response.body.error, /unexpected error/);
    assert.equal(errors.length, 1);
    assert.match(errors[0], context);
    assert.match(errors[0], /db error/);
  };

  describe('/api/follow', () => {
    it('responds when the user to follow does not exist', async () => {
      setCollections({
        user: { findOne: (query, callback) => callback(null, null) },
      });
      const response = await get(
        `/api/follow?action=insert&tId=${otherUId}`,
      ).expect(200);
      assert.deepEqual(response.body, { error: 'user not found' });
    });

    it('responds and logs the error when the notification fails', async () => {
      notifModel.subscribedToUser = dbError;
      setCollections({
        user: {
          findOne: (query, callback) =>
            callback(null, { _id: otherUId, name: 'other user' }),
        },
        follow: {
          updateOne: async () => ({}),
          findOne: async () => ({ _id: 'dummy' }),
        },
      });
      const response = await get(
        `/api/follow?action=insert&tId=${otherUId}`,
      ).expect(200);
      assert.deepEqual(response.body, { _id: 'dummy' });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^\[api\.follow\] subscribedToUser.*db error/);
    });

    for (const action of ['fetchFollowers', 'fetchFollowing']) {
      it(`responds 500 when the database fails during ${action}`, async () => {
        setCollections({ follow: findResults(dbError) });
        const response = await get(
          `/api/follow?action=${action}&id=${otherUId}`,
        ).expect(500);
        assertGenericError(response, /^\[http\] GET \/api\/follow ERROR/);
      });
    }

    it('tells which followers are followed by the logged in user', async () => {
      const queries = [];
      const results = [
        [
          { uId: otherUId, uNm: 'followed' },
          { uId: postId, uNm: 'not followed' },
        ],
        [{ uId, tId: otherUId }],
      ];
      setCollections({
        follow: {
          find: (query) => {
            queries.push(query);
            return findResults(results[queries.length - 1]).find();
          },
        },
      });
      const response = await get(
        `/api/follow?action=fetchFollowers&id=${uId}&isSubscr=true`,
      ).expect(200);
      assert.deepEqual(response.body, [
        { uId: otherUId, uNm: 'followed', isSubscribing: true },
        { uId: postId, uNm: 'not followed' },
      ]);
      assert.deepEqual(queries[1], {
        uId,
        tId: { $in: [otherUId, postId] },
      });
    });
  });

  describe('/api/notif', () => {
    it('logs errors on a single line, even if the client sent line breaks', async () => {
      notifModel.clearUserNotifsForPost = dbError;
      await post('/api/notif', { action: 'delete', pId: 'a\nb' }).expect(200);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /pId: a b ERROR: Error: db error/);
      assert.doesNotMatch(errors[0], /\n/);
    });

    it('responds 500 when notifications cannot be fetched', async () => {
      notifModel.getUserNotifs = dbError;
      const response = await get('/api/notif').expect(500);
      assertGenericError(response, /^\[http\] GET \/api\/notif ERROR/);
    });

    it('responds to unknown actions', async () => {
      await post('/api/notif', { action: 'unknown' }).expect(400);
    });

    it('responds to the "test" action, even if no notification is sent', async () => {
      notifModel.subscribedToUser = async () => {}; // does not call back if a user is not found
      await post('/api/notif', { action: 'test' }).expect(200, { ok: true });
    });

    for (const [action, method] of [
      ['deleteAll', 'clearUserNotifs'],
      ['delete', 'clearUserNotifsForPost'],
    ]) {
      it(`logs the error when the "${action}" action fails in the background`, async () => {
        notifModel[method] = dbError;
        await post('/api/notif', { action, pId: postId }).expect(200, {
          ok: true,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /^\[api\.notif\] delete.*db error/);
      });
    }
  });

  describe('/api/post', () => {
    const dbPost = { _id: postId, uId: otherUId, lov: [otherUId, uId] };

    it('returns the lovers of a post', async () => {
      setCollections({
        post: { findOne: async () => dbPost },
        follow: findResults([{ uId, tId: otherUId }]),
        user: findResults([{ _id: otherUId, name: 'other user', bio: 'hi' }]),
      });
      const response = await get(
        `/api/post?action=lovers&pId=${postId}`,
      ).expect(200);
      assert.deepEqual(response.body, [
        { id: otherUId, subscribed: true, name: 'other user', bio: 'hi' },
        { id: uId, subscribed: false },
      ]);
    });

    it('returns an empty list of lovers when the post does not exist', async () => {
      setCollections({
        post: { findOne: async () => null },
        follow: findResults([]),
      });
      await get(`/api/post?action=lovers&pId=${postId}`).expect(200, []);
    });

    it('returns the reposts of a post', async () => {
      setCollections({
        post: findResults([{ uId: otherUId }]),
        follow: findResults([]),
        user: findResults([{ _id: otherUId, name: 'other user', bio: 'hi' }]),
      });
      const response = await get(
        `/api/post?action=reposts&pId=${postId}`,
      ).expect(200);
      assert.deepEqual(response.body, [
        { id: otherUId, subscribed: false, name: 'other user', bio: 'hi' },
      ]);
    });

    for (const [action, failingCollection] of [
      ['lovers', 'follow'],
      ['lovers', 'user'],
      ['reposts', 'follow'],
      ['reposts', 'user'],
    ]) {
      it(`responds 500 to "${action}" when the "${failingCollection}" collection fails`, async () => {
        setCollections({
          post: {
            findOne: async () => dbPost,
            ...findResults([{ uId: otherUId }]),
          },
          follow: findResults([]),
          user: findResults([]),
          [failingCollection]: findResults(dbError),
        });
        const response = await get(
          `/api/post?action=${action}&pId=${postId}`,
        ).expect(500);
        assertGenericError(response, /^\[http\] GET \/api\/post ERROR/);
      });
    }

    describe('"incrPlayCounter" action', () => {
      const playedPost = {
        ...dbPost,
        eId: '/yt/abc',
        name: 'some artist - some title',
      };
      /** @type {any} */
      let analytics;
      /** @type {any} */
      let snip;
      /** @type {any} */
      let originalAddPlay;
      /** @type {any} */
      let originalHttpRequestJSON;
      /** @type {any[]} */
      let plays;
      /** @type {any[]} */
      let updates;
      /** @type {Promise<any>} */
      let nowPlaying;

      beforeEach(() => {
        // loaded here because they depend on the env vars that are set in before()
        analytics = require('../../app/models/analytics.js');
        snip = require('../../app/snip.js');
        originalAddPlay = analytics.addPlay;
        originalHttpRequestJSON = snip.httpRequestJSON;
        plays = [];
        updates = [];
        analytics.addPlay = (play) => plays.push(play);
        nowPlaying = new Promise((resolve) => {
          snip.httpRequestJSON = (url, { body }) =>
            resolve({ url, params: new URLSearchParams(body) });
        });
        setCollections({
          post: {
            findOne: async () => ({ ...playedPost }),
            updateOne: async (...args) => updates.push(args),
          },
          user: {
            findOne: async () => ({ _id: uId, lastFm: { sk: 'session key' } }),
          },
        });
      });

      afterEach(() => {
        analytics.addPlay = originalAddPlay;
        snip.httpRequestJSON = originalHttpRequestJSON;
      });

      it('returns the post, logs the play and updates "now playing" on Last.fm', async () => {
        const response = await post('/api/post', {
          action: 'incrPlayCounter',
          pId: postId,
          duration: 123,
        }).expect(200);
        assert.deepEqual(response.body, { result: playedPost });
        assert.equal(updates.length, 1);
        assert.deepEqual(updates[0][1], { $inc: { nbP: 1 } });
        assert.equal(plays.length, 1);
        const { eId, pId, uId: playerId, own } = plays[0];
        assert.deepEqual(
          { eId, pId, playerId, own },
          { eId: '/yt/abc', pId: postId, playerId: uId, own: false },
        );
        const { url, params } = await nowPlaying;
        assert.match(url, /^https:/); // the session key must be encrypted
        assert.equal(params.get('method'), 'track.updateNowPlaying');
        assert.equal(params.get('sk'), 'session key');
        assert.equal(params.get('artist'), 'some artist');
        assert.equal(params.get('track'), 'some title');
        assert.equal(params.get('duration'), '123');
        assert.deepEqual(errors, []);
      });

      it('logs the play without counting it, when the track could not be played', async () => {
        await request(app)
          .post('/api/post')
          .send({
            action: 'incrPlayCounter',
            pId: postId,
            logData: { err: { code: 150 } },
          })
          .timeout(1000)
          .expect(200, { result: playedPost });
        assert.equal(updates.length, 0);
        assert.equal(plays.length, 1);
        assert.deepEqual(plays[0].err, { code: 150 });
      });

      it('does not log any play when the post does not exist', async () => {
        mongodb.collections.post.findOne = async () => null;
        await post('/api/post', {
          action: 'incrPlayCounter',
          pId: postId,
        }).expect(200, { result: null });
        assert.equal(plays.length, 0);
      });

      it('responds 500 without details when the database fails', async () => {
        mongodb.collections.post.updateOne = dbError;
        const response = await post('/api/post', {
          action: 'incrPlayCounter',
          pId: postId,
        }).expect(500);
        assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
        assert.equal(plays.length, 0);
      });
    });

    for (const [action, lov] of [
      ['loving', []],
      ['unloving', [uId]],
    ]) {
      it(`responds 500 when the database fails while ${action} a post`, async () => {
        setCollections({
          post: {
            findOne: async () => ({ ...dbPost, lov }),
            updateOne: dbError,
          },
        });
        const response = await post('/api/post', {
          action: 'toggleLovePost',
          pId: postId,
        }).expect(500);
        assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
      });
    }

    it('responds to "toggleLovePost", even if the activity cannot be saved', async () => {
      notifModel.love = async () => {};
      setCollections({
        post: {
          findOne: async () => ({ ...dbPost, lov: [] }),
          updateOne: async () => ({}),
        },
        user: { findOne: async () => ({ name: 'test user' }) },
        activity: { insertOne: dbError },
      });
      const response = await post('/api/post', {
        action: 'toggleLovePost',
        pId: postId,
      }).expect(200);
      assert.equal(response.body.loved, true);
      assert.equal(response.body.lovers, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(errors.length, 1);
      assert.match(errors[0], /updateLikeActivity.*db error/);
    });

    for (const { name, params } of [
      { name: 'posting', params: { eId: '/yt/abc', name: 'track' } },
      {
        name: 'editing',
        params: { _id: postId, eId: '/yt/abc', name: 'track' },
      },
      { name: 'reposting', params: { pId: postId } },
    ]) {
      it(`responds with a generic error when ${name} a track fails`, async () => {
        setCollections({
          post: {
            findOne: async () => ({ ...dbPost, uId }),
            insertOne: dbError,
            updateOne: dbError,
          },
        });
        const response = await request(app)
          .post('/api/post')
          .send({ action: 'insert', ...params })
          .timeout(1000)
          .expect(400);
        assertGenericError(response, /^\[post\] (savePost|rePost), /);
      });
    }

    it('responds 500 when a post cannot be deleted', async () => {
      setCollections({
        post: {
          findOne: async () => ({ ...dbPost, uId }),
          deleteOne: dbError,
        },
      });
      const response = await post('/api/post', {
        action: 'delete',
        _id: postId,
      }).expect(500);
      assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
    });

    for (const { endpoint, params } of [
      { endpoint: '/api/post', params: { pId: postId } },
      { endpoint: '/api/playlist', params: { plId: `${uId}_0` } },
    ]) {
      it(`responds 500 without details when ${endpoint} cannot send to users`, async () => {
        setCollections({ notif: { insertOne: dbError } });
        const response = await request(app)
          .post(endpoint)
          .send({ action: 'sendToUsers', uidList: [otherUId], ...params })
          .timeout(1000)
          .expect(500);
        assertGenericError(response, /^\[http\] POST .* ERROR/);
      });
    }

    it('responds 500 to "scrobble" when the user cannot be fetched', async () => {
      setCollections({
        post: { findOne: async () => ({ ...dbPost, name: 'artist - title' }) },
        user: { findOne: dbError },
      });
      const response = await post('/api/post', {
        action: 'scrobble',
        pId: postId,
      }).expect(500);
      assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
    });

    it('responds 500 without details when a comment cannot be inserted', async () => {
      setCollections({
        user: { findOne: async () => ({ name: 'test user' }) },
        comment: { findOne: async () => null, insertOne: dbError },
      });
      const response = await post('/api/post', {
        action: 'addComment',
        pId: postId,
        text: 'hello',
      }).expect(500);
      assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
    });

    it('responds 500 without details when a comment cannot be deleted', async () => {
      setCollections({
        post: { findOne: async () => dbPost },
        comment: {
          findOne: async () => ({ _id: postId, pId: postId, uId }),
          deleteOne: dbError,
        },
      });
      const response = await post('/api/post', {
        action: 'deleteComment',
        _id: postId,
      }).expect(500);
      assertGenericError(response, /^\[http\] POST \/api\/post ERROR/);
    });
  });

  /** Simulates findOne(), which is called with or without callback. */
  const findOneUser = (query, callback) => {
    const user = { _id: uId, name: 'test user', pl: [] };
    return typeof callback === 'function'
      ? callback(null, user)
      : Promise.resolve(user);
  };

  const failingAggregate = () => ({ toArray: dbError });
  const emptyAggregate = () => ({ toArray: async () => [] });

  describe('/api/user', () => {
    /** Simulates a collection whose queries depend on the field they filter on. */
    const findSubscriptions = ({ subscriptions, subscribers }) => ({
      find: (query) => ({
        project: () => ({
          toArray: async () => ('uId' in query ? subscriptions : subscribers),
        }),
      }),
    });

    it('returns the subscribers of a user, and tells which ones are followed by that user', async () => {
      const thirdUId = '507f1f77bcf86cd799439002';
      setCollections({
        follow: findSubscriptions({
          subscriptions: [{ uId, tId: otherUId, tNm: 'other user' }],
          subscribers: [
            { uId: otherUId, uNm: 'other user', tId: uId },
            { uId: thirdUId, uNm: 'third user', tId: uId },
          ],
        }),
        user: findResults([{ _id: otherUId, name: 'renamed', bio: 'hi' }]),
      });
      const { body } = await get(
        `/api/user?id=${uId}&action=subscribers`,
      ).expect(200);
      assert.deepEqual(body, [
        { id: otherUId, name: 'renamed', bio: 'hi', subscribed: true },
        { id: thirdUId, name: 'third user' },
      ]);
    });

    for (const { failing, action } of [
      { failing: 'follow', action: 'subscriptions' },
      { failing: 'user', action: 'subscriptions' },
      { failing: 'follow', action: 'subscribers' },
      { failing: 'user', action: 'subscribers' },
    ]) {
      it(`responds with a generic error to "${action}" when the "${failing}" collection fails`, async () => {
        setCollections({
          follow: findResults(async () => [{ uId: otherUId, tId: otherUId }]),
          user: findResults([]),
          [failing]: findResults(dbError),
        });
        const response = await get(
          `/api/user?id=${otherUId}&action=${action}`,
        ).expect(200);
        assertGenericError(response, /^\[api\.user\.controller\] ERROR/);
      });
    }

    it('responds with a generic error when the data of a user cannot be fetched', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: failingAggregate },
      });
      for (const url of ['/api/user', `/api/user?id=${uId}`]) {
        errors.length = 0;
        const response = await get(url).expect(200);
        assertGenericError(response, /^\[api\.user\.controller\] ERROR/);
      }
    });

    it('responds with a generic error when the name cannot be updated', async () => {
      setCollections({ user: { findOne: dbError } });
      const response = await post('/api/user', { name: 'new name' }).expect(
        200,
      );
      assertGenericError(response, /^\[api\.user\.controller\] ERROR/);
    });

    it('responds with a generic error when Auth0 fails to send the password email', async () => {
      features.auth = { sendPasswordChangeRequest: dbError };
      setCollections({ user: { findOne: findOneUser } });
      const response = await post('/api/user', { pwd: 'dummy' }).expect(200);
      assertGenericError(response, /^\[api\.user\.controller\] ERROR/);
    });

    for (const field of ['img', 'cvrImg', 'pwd']) {
      it(`responds to the update of "${field}", even if the user is not found`, async () => {
        setCollections({
          user: { findOne: (query, callback) => callback(null, null) },
        });
        const response = await post('/api/user', { [field]: 'dummy' });
        assert.deepEqual(response.body, { error: 'user not found' });
      });
    }

    it('ignores actions that are inherited from Object', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: emptyAggregate },
      });
      const response = await get('/api/user?action=constructor').expect(200);
      assert.equal(response.body.id, uId);
      assert.equal(response.body.loggedUser, undefined);
    });
  });

  describe('/api/playlist', () => {
    const user = { _id: uId, name: 'test user', pl: [{ id: 2, name: 'pop' }] };

    it('returns the playlists in the requested order, with their number of tracks', async () => {
      setCollections({
        user: findResults([user]),
        post: { countDocuments: async (query) => query['pl.id'] * 10 },
      });
      const response = await get(
        `/api/playlist?id[]=${uId}_2&id[]=${uId}_1`,
      ).expect(200);
      const common = { uId, uNm: 'test user' };
      assert.deepEqual(response.body, [
        { id: `${uId}_2`, name: 'pop', ...common, plId: '2', nbTracks: 20 },
        { id: `${uId}_1`, ...common, plId: '1', nbTracks: 10 },
      ]);
    });

    for (const failing of ['user', 'post']) {
      it(`responds 500 when the "${failing}" collection fails`, async () => {
        setCollections({
          user: findResults(failing === 'user' ? dbError : [user]),
          post: { countDocuments: dbError },
        });
        const response = await get(`/api/playlist?id=${uId}_2`).expect(500);
        assertGenericError(response, /^\[http\] GET \/api\/playlist ERROR/);
      });
    }
  });

  describe('/post (postEdit)', () => {
    const url = '/api/postEdit'; // same controller as /post/{pId}/edit, and others

    it('renders the dialog to repost a track', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: {
          aggregate: emptyAggregate,
          findOne: async () => ({ _id: postId, eId: '/yt/a', name: 'a track' }),
        },
      });
      const response = await get(`${url}?pId=${postId}`).expect(200);
      assert.match(response.text, /a track/);
    });

    it('renders the dialog to add a track', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: emptyAggregate, ...findResults([]) },
      });
      const response = await get(`${url}?eId=/yt/a&title=a+track`).expect(200);
      assert.match(response.text, /a track/);
    });

    it('responds when the id of the post is not valid', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: emptyAggregate },
      });
      const response = await get(`${url}?pId=invalid`).expect(200);
      assert.match(response.text, /can't find that post/);
    });

    it('responds 500 when the post cannot be fetched', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: emptyAggregate, findOne: dbError },
      });
      const response = await get(`${url}?pId=${postId}`).expect(500);
      assert.match(response.text, /unexpected error/);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^\[post\] fetchPostById, .*db error/);
    });

    it('responds 500 when playlists cannot be fetched', async () => {
      setCollections({
        user: { findOne: findOneUser },
        post: { aggregate: failingAggregate },
      });
      const response = await get(`${url}?pId=${postId}`).expect(500);
      assertGenericError(response, /^\[http\] GET \/api\/postEdit ERROR/);
    });

    it('responds 500 when the user cannot be fetched', async () => {
      setCollections({
        user: { findOne: (query, callback) => callback(null, null) },
      });
      const response = await get(`${url}?pId=${postId}`).expect(500);
      assert.match(response.text, /unexpected error/);
    });
  });

  it('responds with a generic error when /api/follow fails to update a subscription', async () => {
    setCollections({ follow: { deleteOne: dbError } });
    const response = await get(`/api/follow?action=delete&tId=${otherUId}`);
    assertGenericError(response, /^\[api\.follow\] ERROR/);
  });

  it('does not disclose database errors when subscribers cannot be counted', async () => {
    setCollections({
      user: { findOne: findOneUser },
      post: { aggregate: emptyAggregate },
      follow: { countDocuments: dbError },
    });
    const response = await get('/api/user?includeSubscr=true').expect(200);
    assert.equal(response.body.id, uId);
    assert.equal(response.body.nbSubscribers, undefined);
    assert.equal(response.body.nbSubscriptions, undefined);
    assert.equal(errors.length, 2);
  });

  for (const pl of [[], [{ id: 1, name: 'pop' }]]) {
    it(`responds when updating the image of an unknown playlist, for a user with ${pl.length} playlist(s)`, async () => {
      setCollections({
        user: {
          findOne: async () => ({ _id: uId, name: 'test user', pl }),
        },
      });
      mongodb.collections.user.findOne = /** @type {any} */ (
        (query, callback) => callback(null, { _id: uId, pl })
      );
      const response = await post('/api/playlist', {
        action: 'update',
        id: '2',
        img: '/images/blank_album.png',
      }).expect(200);
      assert.deepEqual(response.body, { error: 'playlist not found' });
    });
  }

  describe('/search', () => {
    let originalQuery;

    beforeEach(() => {
      originalQuery = searchModel.query;
      searchModel.query = ({ _type, q }, callback) => {
        const hits = [
          { _type: 'post', _id: postId, name: 'a track' },
          { _type: 'user', _id: otherUId, name: 'other user' },
          { _type: 'playlist', _id: `${otherUId}_2`, name: 'a playlist' },
        ];
        callback({ q, hits: hits.filter((h) => !_type || h._type === _type) });
      };
      const track = { ...dbTrack };
      setCollections({
        post: {
          ...findResults([track]),
          find: () => ({
            project: () => ({ toArray: async () => [{ ...track }] }),
            sort: () => ({
              hasNext: async () => false,
              close: async () => {},
            }),
          }),
          countDocuments: async () => 3,
        },
        follow: findResults([{ tId: otherUId }]),
        user: {
          findOne: async () => ({ _id: otherUId, name: 'other user' }),
        },
      });
    });

    afterEach(() => {
      searchModel.query = originalQuery;
    });

    const dbTrack = {
      _id: postId,
      eId: '/yt/abc',
      name: 'a track',
      uId: otherUId,
      uNm: 'other user',
    };

    it('returns posts, playlists with their author, and users', async () => {
      const { body } = await get('/search?q=a&format=json').expect(200);
      assert.equal(body.q, 'a');
      assert.deepEqual(Object.keys(body.results), [
        'posts',
        'playlists',
        'users',
      ]);
      assert.equal(body.results.posts[0].name, 'a track');
      assert.equal(body.results.posts[0].isSubscribed, true);
      const [playlist] = body.results.playlists;
      assert.equal(playlist.name, 'a playlist');
      assert.equal(playlist._id, '2');
      assert.equal(playlist.nbTracks, 3);
      assert.equal(playlist.lastPosts.length, 1);
      assert.deepEqual(playlist.author, { _id: otherUId, name: 'other user' });
      assert.equal(body.results.users[0].name, 'other user');
    });

    it('returns tracks and mentions', async () => {
      const track = { id: postId, name: 'a track', score: 10 };
      const addTrack = await get('/search?q=a&context=addTrack').expect(200);
      assert.equal(addTrack.body.length, 1);
      const { id, name, score } = addTrack.body[0];
      assert.deepEqual({ id, name, score }, track);
      const quick = await get('/search?q=a&context=quick').expect(200);
      assert.equal(quick.body.results.myPosts[0].score, 0);
      assert.equal(quick.body.results.theirPosts[0].score, 10);
      const mention = await get('/search?q=a&context=mention').expect(200);
      assert.deepEqual(
        mention.body.hits.map(({ _id }) => _id),
        [otherUId],
      );
    });

    for (const { failing, params } of [
      { failing: 'follow', params: 'format=json' },
      { failing: 'user', params: 'format=json' },
      { failing: 'post', params: 'format=json' },
      { failing: 'follow', params: 'context=mention' },
      { failing: 'follow', params: 'context=addTrack' },
      { failing: 'follow', params: 'context=quick' },
    ]) {
      it(`responds 500 to "${params}" when the "${failing}" collection fails`, async () => {
        Object.assign(
          mongodb.collections[failing],
          {
            follow: findResults(dbError),
            user: { findOne: dbError },
            post: { countDocuments: dbError },
          }[failing],
        );
        const response = await get(`/search?q=a&${params}`).expect(500);
        assertGenericError(response, /^\[http\] GET \/search ERROR/);
      });
    }
  });

  describe('/digest', () => {
    it('tells who liked and reposted tracks, and who subscribed', async () => {
      setCollections({
        activity: {
          find: () => ({
            toArray: async () => [
              { id: otherUId, name: 'liker', like: { pId: postId } },
            ],
          }),
        },
        post: {
          find: (query) => ({
            project: () => ({
              toArray: async () =>
                query['repost.uId']
                  ? [
                      {
                        _id: postId,
                        eId: '/yt/b',
                        name: 'reposted track',
                        uId: otherUId,
                        uNm: 'reposter',
                        repost: { pId: postId },
                      },
                    ]
                  : [{ _id: postId, eId: '/yt/a', name: 'liked track' }],
            }),
          }),
        },
        follow: findResults([{ uId: otherUId, uNm: 'follower', tId: uId }]),
      });
      const { text } = await get('/digest').expect(200);
      for (const expected of [
        'liked track',
        'liker',
        'reposted track',
        'reposter',
        'follower',
      ])
        assert.ok(text.includes(expected), `"${expected}" not found`);
    });

    it('responds 500 when the database fails', async () => {
      setCollections({
        activity: { find: () => ({ toArray: dbError }) },
        post: findResults([]),
        follow: findResults([]),
      });
      const response = await get('/digest').expect(500);
      assertGenericError(response, /^\[http\] GET \/digest ERROR/);
    });
  });

  it('renders the page to re-order the tracks of a playlist', async () => {
    setCollections({
      post: findResults([
        {
          _id: mongodb.ObjectId(postId),
          eId: '/yt/a',
          name: 'a track',
          uId,
          uNm: 'test user',
        },
      ]),
      comment: findResults([]),
      user: { find: () => ({ toArray: async () => [] }) },
    });
    const { text } = await get(`/u/${uId}/playlist/1/edit`).expect(200);
    assert.ok(text.includes('a track'));
  });

  describe('/register', () => {
    /** @param {object} params */
    const register = (params = {}) => {
      const ip = '1.2.3.4';
      return request(app)
        .post('/register')
        .set('x-real-ip', ip)
        .send({
          ajax: 'true',
          name: 'new user',
          email: 'new-user@openwhyd.org',
          password: 'dummy password',
          sTk: genuine.makeSignupToken(process.appParams.genuineSignupSecret, {
            connection: { remoteAddress: ip },
          }),
          ...params,
        })
        .timeout(1000);
    };
    const newUser = {
      _id: otherUId,
      name: 'new user',
      email: 'new-user@openwhyd.org',
    };
    let originalSendRegWelcomeAsync;

    beforeEach(() => {
      originalSendRegWelcomeAsync = notifEmails.sendRegWelcomeAsync;
      notifEmails.sendRegWelcomeAsync = () => {};
      let saved = false;
      setCollections({
        user: {
          findOne: (query, callback) => {
            if (typeof callback !== 'function') return dbError(); // e.g. when fetching the inviter
            callback(null, saved || query._id ? { ...newUser } : null);
          },
          updateOne: (query, update, options, callback) => {
            saved = true;
            callback(null);
          },
        },
        invite: {
          findOne: (query, callback) => callback(null, { _id: postId }),
          deleteOne: (query, callback) => callback(null),
        },
        post: { countDocuments: async () => 0 },
        follow: { countDocuments: async () => 0 },
      });
    });

    afterEach(() => {
      notifEmails.sendRegWelcomeAsync = originalSendRegWelcomeAsync;
    });

    it('registers a user', async () => {
      const response = await register({ includeUser: true }).expect(200);
      const { redirect, uId: newUId, user } = response.body;
      assert.deepEqual(
        { redirect, newUId, name: user.name },
        { redirect: '/', newUId: otherUId, name: 'new user' },
      );
      assert.deepEqual(errors, []);
    });

    it('registers an invited user, even if their inviter cannot be fetched', async () => {
      const response = await register({ iBy: uId, inviteCode: postId });
      assert.deepEqual(response.body, { redirect: '/', uId: otherUId });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^\[register\] connectWithInviter, .*db error/);
    });
  });

  describe('pages that depend on subscriptions', () => {
    beforeEach(() => {
      setCollections({
        user: { findOne: findOneUser, ...findResults([]) },
        post: {
          aggregate: emptyAggregate,
          countDocuments: async () => 0,
          find: () => ({
            project: () => ({ toArray: async () => [] }),
            sort: () => ({ hasNext: async () => false, close: async () => {} }),
          }),
        },
        activity: { find: () => ({ toArray: async () => [] }) },
        follow: {
          ...findResults(async () => [
            {
              _id: mongodb.ObjectId(postId),
              uId,
              uNm: 'test user',
              tId: otherUId,
              tNm: 'bob',
            },
          ]),
          countDocuments: async () => 0,
          findOne: async () => null,
        },
      });
    });

    for (const url of [
      '/recent',
      '/stream',
      `/u/${uId}`,
      `/u/${uId}/activity`,
      `/u/${uId}/subscribers`,
      `/u/${uId}/subscriptions`,
    ]) {
      it(`${url} renders the page`, async () => {
        const { text } = await get(url).expect(200);
        assert.match(text, /<html/);
        assert.deepEqual(errors, []);
      });

      it(`${url} responds 500 when subscriptions cannot be fetched`, async () => {
        Object.assign(mongodb.collections.follow, findResults(dbError));
        const response = await get(url).expect(500);
        assertGenericError(response, /^\[http\] GET \/.* ERROR/);
      });
    }
  });
});
