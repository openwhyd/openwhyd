//@ts-check

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ObjectId } = require('mongodb');
const { initMongoDb } = require('../mongodb-client'); // uses MONGODB_HOST, MONGODB_PORT, MONGODB_USER, MONGODB_PASS, MONGODB_DATABASE env vars
const { resetTestDb } = require('../fixtures.js');
const {
  makeDeleteUserAccount,
  UserNotFoundError,
} = require('../../app/features/deleteUserAccount.js');
const { exportUserData } = require('../../app/features/exportUserData.js');
const { ImageStorage } = require('../../app/infrastructure/ImageStorage.js');

const LEAVER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const THIRD = 'aaaaaaaaaaaaaaaaaaaaaaa3';

const LEAVER_POST = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const LEAVER_REPOST = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const OTHER_POST = 'ccccccccccccccccccccccc1';
const OTHER_REPOST = 'ccccccccccccccccccccccc2';
const THIRD_REPOST = 'ddddddddddddddddddddddd1';

const TEST_DATA = {
  user: [
    {
      _id: new ObjectId(LEAVER),
      name: 'leaver',
      email: 'Leaver@openwhyd.org',
      pwd: 'hash',
      img: '/uAvatarImg/legacy_name.jpg',
      cvrImg: '/uCoverImg/shared.jpg',
      pl: [{ id: 0, name: 'my playlist' }],
    },
    {
      _id: new ObjectId(OTHER),
      name: 'other',
      email: 'other@openwhyd.org',
      cvrImg: '/uCoverImg/shared.jpg',
    },
  ],
  email: [{ _id: 'leaver@openwhyd.org' }, { _id: 'other@openwhyd.org' }],
  post: [
    { _id: new ObjectId(LEAVER_POST), uId: LEAVER, name: 'a', lov: [OTHER] },
    {
      _id: new ObjectId(LEAVER_REPOST),
      uId: LEAVER,
      name: 'b',
      repost: { pId: OTHER_POST, uId: OTHER, uNm: 'other' },
    },
    {
      _id: new ObjectId(OTHER_POST),
      uId: OTHER,
      name: 'b',
      lov: [LEAVER, THIRD],
      nbR: 2,
    },
    {
      _id: new ObjectId(THIRD_REPOST),
      uId: THIRD,
      name: 'b',
      repost: { pId: OTHER_POST, uId: OTHER, uNm: 'other' },
    },
    {
      _id: new ObjectId(OTHER_REPOST),
      uId: OTHER,
      name: 'a',
      repost: { pId: LEAVER_POST, uId: LEAVER, uNm: 'leaver' },
    },
  ],
  comment: [
    { uId: LEAVER, uNm: 'leaver', pId: OTHER_POST, text: 'nice' },
    { uId: OTHER, uNm: 'other', pId: OTHER_POST, text: 'thanks' },
  ],
  follow: [
    { uId: LEAVER, tId: OTHER },
    { uId: OTHER, tId: LEAVER },
    { uId: OTHER, tId: THIRD },
  ],
  activity: [
    { id: LEAVER, like: { pId: OTHER_POST, id: OTHER } },
    { id: OTHER, like: { pId: LEAVER_POST, id: LEAVER } },
    { id: THIRD, like: { pId: OTHER_POST, id: OTHER } },
  ],
  invite: [
    { email: 'friend1@openwhyd.org', iBy: LEAVER },
    { email: 'friend2@openwhyd.org', iBy: OTHER },
    { email: 'leaver@openwhyd.org', iBy: THIRD },
  ],
  notif: [
    { _id: `/u/${LEAVER}`, name: 'leaver', uId: [OTHER] },
    {
      _id: `${OTHER_POST}/loves`,
      lov: [THIRD, LEAVER],
      n: 2,
      uIdLast: LEAVER,
      uId: [OTHER],
    },
    {
      _id: `${OTHER_REPOST}/loves`,
      lov: [LEAVER],
      n: 1,
      uIdLast: LEAVER,
      uId: [OTHER],
    },
    {
      _id: `${OTHER_POST}/reposts`,
      reposters: [LEAVER, THIRD],
      n: 2,
      uIdLast: THIRD,
      uId: [OTHER],
    },
    { _id: `${OTHER_POST}/comments`, img: `/img/u/${LEAVER}`, uId: [OTHER] },
    { _id: `${LEAVER_POST}/loves`, uIdLast: OTHER, uId: [LEAVER] },
    { _id: `${LEAVER_POST}/replies`, img: `/img/u/${OTHER}`, uId: [THIRD] },
    { _id: 'sent-track', href: `/c/${LEAVER_POST}`, uId: [THIRD] },
    { _id: 'sent-playlist', href: `/u/${LEAVER}/playlist/0`, uId: [THIRD] },
    { _id: `/u/${OTHER}`, name: 'other', uId: [LEAVER, THIRD] },
  ],
};

describe('deleteUserAccount', function () {
  let collections;
  let calls;

  const deleteUserAccount = (overrides = {}) =>
    makeDeleteUserAccount({
      collections,
      deleteFromSearchIndex: async (...args) => {
        calls.push(['search', ...args]);
      },
      deleteImages: async (...args) => {
        calls.push(['images', ...args]);
      },
      clearNotifsCache: () => {
        calls.push(['clearNotifsCache']);
      },
      deleteAuthUser: async (...args) => {
        calls.push(['auth', ...args]);
      },
      ...overrides,
    });

  const dump = async (collection) =>
    collections[collection].find().sort({ _id: 1 }).toArray();

  before(async () => {
    ({ collections } = await initMongoDb({ silent: true }));
  });

  beforeEach(async () => {
    calls = [];
    await resetTestDb({ env: process.env, silent: true });
    for (const [collection, docs] of Object.entries(TEST_DATA)) {
      await collections[collection].deleteMany({});
      // clone documents, because insertMany() adds an _id to them
      await collections[collection].insertMany(docs.map((d) => ({ ...d })));
    }
  });

  // leave a clean db to the next tests
  after(() => resetTestDb({ env: process.env, silent: true }));

  it('deletes all the data owned by the user, and only that', async () => {
    await deleteUserAccount()(LEAVER);

    assert.deepEqual(
      (await dump('user')).map(({ name }) => name),
      ['other'],
    );
    assert.deepEqual(await dump('email'), [{ _id: 'other@openwhyd.org' }]);
    assert.deepEqual(
      (await dump('post')).map(({ _id }) => _id.toString()),
      [OTHER_POST, OTHER_REPOST, THIRD_REPOST],
    );
    assert.deepEqual(
      (await dump('comment')).map(({ uId }) => uId),
      [OTHER],
    );
    assert.deepEqual(
      (await dump('follow')).map(({ uId, tId }) => ({ uId, tId })),
      [{ uId: OTHER, tId: THIRD }],
    );
    assert.deepEqual(
      (await dump('activity')).map(({ id }) => id),
      [THIRD],
    );
    assert.deepEqual(
      (await dump('invite')).map(({ iBy }) => iBy),
      [OTHER],
    );
  });

  it("removes references to the user from other users' data", async () => {
    await deleteUserAccount()(LEAVER);

    const [post, repost] = await dump('post');
    assert.deepEqual(post.lov, [THIRD]);
    assert.equal(post.nbR, 1);
    assert.equal(repost.name, 'a');
    assert.equal(repost.repost, undefined);
    assert.deepEqual(await dump('notif'), [
      { _id: `/u/${OTHER}`, name: 'other', uId: [THIRD] },
      {
        _id: `${OTHER_POST}/loves`,
        lov: [THIRD],
        n: 1,
        uIdLast: THIRD,
        uId: [OTHER],
      },
      {
        _id: `${OTHER_POST}/reposts`,
        reposters: [THIRD],
        n: 1,
        uIdLast: THIRD,
        uId: [OTHER],
      },
    ]);
  });

  it('cleans up the identity provider, search index, images and cache', async () => {
    await deleteUserAccount()(LEAVER);

    assert.deepEqual(calls, [
      ['auth', LEAVER],
      ['clearNotifsCache'],
      ['search', LEAVER, [0]],
      ['images', LEAVER, ['/uAvatarImg/legacy_name.jpg']], // not the cover, because another user has the same one
    ]);
  });

  it('can export the data beforehand, without secrets', async () => {
    const data = JSON.parse(
      JSON.stringify(await exportUserData(collections, LEAVER)),
    );
    assert.equal(data.profile.email, 'Leaver@openwhyd.org');
    assert.equal('pwd' in data.profile, false);
    assert.deepEqual(data.playlists, [{ id: 0, name: 'my playlist' }]);
    const ids = (docs) => docs.map(({ _id }) => _id).sort();
    assert.deepEqual(ids(data.tracks), [LEAVER_POST, LEAVER_REPOST]);
    assert.deepEqual(ids(data.likedTracks), [OTHER_POST]);
    assert.deepEqual(
      data.comments.map(({ text }) => text),
      ['nice'],
    );
    assert.deepEqual(
      data.subscriptions.map(({ tId }) => tId),
      [OTHER],
    );
    assert.deepEqual(
      data.subscribers.map(({ uId }) => uId),
      [OTHER],
    );
    assert.deepEqual(
      data.likesGiven.map(({ like }) => like.pId),
      [OTHER_POST],
    );
    assert.deepEqual(
      data.likesReceived.map(({ id }) => id),
      [OTHER],
    );
    // without _id, because it's a code that allows to sign up
    assert.deepEqual(data.invites, [
      { email: 'friend1@openwhyd.org', iBy: LEAVER },
    ]);
  });

  it('does not delete any data if the identity provider fails', async () => {
    const before = { user: await dump('user'), post: await dump('post') };
    const deleteAuthUser = () =>
      Promise.reject(new Error('insufficient scope'));

    await assert.rejects(
      deleteUserAccount({ deleteAuthUser })(LEAVER),
      /insufficient scope/,
    );
    assert.deepEqual(
      { user: await dump('user'), post: await dump('post') },
      before,
    );
  });

  it('can be retried after a failure', async () => {
    const deleteFromSearchIndex = () => Promise.reject(new Error('timeout'));
    await assert.rejects(
      deleteUserAccount({ deleteFromSearchIndex })(LEAVER),
      /timeout/,
    );
    await deleteUserAccount()(LEAVER);

    const _id = new ObjectId(LEAVER);
    assert.equal(await collections.user.findOne({ _id }), null);
    const [post] = await dump('post');
    assert.equal(post.nbR, 1); // not decremented twice
  });

  it('keeps likes that other users add while deleting', async () => {
    const _id = `${OTHER_POST}/loves`;
    // simulates a like that happens between the read and the write of the notification
    const notif = Object.create(collections.notif, {
      findOne: {
        value: async (query) => {
          const doc = await collections.notif.findOne(query);
          if (doc?._id === _id && doc.lov.length === 2)
            await collections.notif.updateOne(
              { _id },
              {
                $push: { lov: OTHER },
                $inc: { n: 1 },
                $set: { uIdLast: OTHER },
              },
            );
          return doc;
        },
      },
    });
    await deleteUserAccount({ collections: { ...collections, notif } })(LEAVER);
    const { lov, n, uIdLast } = await collections.notif.findOne({ _id });
    assert.deepEqual(
      { lov, n, uIdLast },
      { lov: [THIRD, OTHER], n: 2, uIdLast: OTHER },
    );
  });

  it('deletes what the user has added while their data was being deleted', async () => {
    const deleteImages = async () => {
      await collections.post.insertOne({ uId: LEAVER, name: 'late track' });
    };
    await deleteUserAccount({ deleteImages })(LEAVER);
    assert.equal(await collections.post.countDocuments({ uId: LEAVER }), 0);
  });

  it('rejects if the user does not exist', async () => {
    await assert.rejects(deleteUserAccount()(THIRD), UserNotFoundError);
    assert.deepEqual(calls, []);
  });
});

describe('ImageStorage.deleteUserImages', () => {
  const cwd = process.cwd();
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-'));
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true });
  });

  it("deletes the user's images only, even if a directory is missing", async () => {
    fs.mkdirSync('uAvatarImg');
    fs.mkdirSync('uPlaylistImg');
    for (const file of [
      `uAvatarImg/${LEAVER}_abc_180x.jpg`,
      `uAvatarImg/${OTHER}_abc_180x.jpg`,
      'uAvatarImg/legacy_name.jpg',
      'uAvatarImg/legacy_other.jpg',
      `uPlaylistImg/${LEAVER}_0`,
      `uPlaylistImg/${OTHER}_0`,
      'secret.txt',
    ])
      fs.writeFileSync(file, '');

    await new ImageStorage().deleteUserImages(LEAVER, [
      '/uAvatarImg/legacy_name.jpg',
      '/uAvatarImg/../secret.txt',
      'https://example.com/avatar.jpg',
    ]);

    assert.deepEqual(fs.readdirSync('uAvatarImg').sort(), [
      `${OTHER}_abc_180x.jpg`,
      'legacy_other.jpg',
    ]);
    assert.deepEqual(fs.readdirSync('uPlaylistImg'), [`${OTHER}_0`]);
    assert.equal(fs.existsSync('secret.txt'), true);
  });
});
