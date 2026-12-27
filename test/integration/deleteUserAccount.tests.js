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
const { ImageStorage } = require('../../app/infrastructure/ImageStorage.js');

const LEAVER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const THIRD = 'aaaaaaaaaaaaaaaaaaaaaaa3';

const LEAVER_POST = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const LEAVER_REPOST = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const OTHER_POST = 'ccccccccccccccccccccccc1';
const OTHER_REPOST = 'ccccccccccccccccccccccc2';

const TEST_DATA = {
  user: [
    {
      _id: new ObjectId(LEAVER),
      name: 'leaver',
      email: 'leaver@openwhyd.org',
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
      [OTHER_POST, OTHER_REPOST],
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

  it('keeps a backup of the data, without secrets, for 30 days', async () => {
    await deleteUserAccount()(LEAVER);

    const backup = await dump('deletedUserData');
    const count = (col) => backup.filter((item) => item.col === col).length;
    assert.deepEqual(
      {
        user: count('user'),
        post: count('post'),
        comment: count('comment'),
        follow: count('follow'),
        activity: count('activity'),
        invite: count('invite'),
        'post.lov': count('post.lov'),
        'post.repost': count('post.repost'),
      },
      {
        user: 1,
        post: 2,
        comment: 1,
        follow: 2,
        activity: 2,
        invite: 1,
        'post.lov': 1,
        'post.repost': 1,
      },
    );
    assert(backup.every(({ uId }) => uId === LEAVER));
    assert(backup.every(({ deletedAt }) => deletedAt instanceof Date));

    const { doc } = backup.find(({ col }) => col === 'user');
    assert.equal(doc.email, 'leaver@openwhyd.org');
    assert.deepEqual(doc.pl, [{ id: 0, name: 'my playlist' }]);
    assert.equal('pwd' in doc, false);

    const indexes = await collections.deletedUserData.indexes();
    assert.equal(
      indexes.find(({ key }) => key.deletedAt).expireAfterSeconds,
      30 * 24 * 60 * 60,
    );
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

  it('can be retried after a failure, without losing the backup', async () => {
    const deleteFromSearchIndex = () => Promise.reject(new Error('timeout'));
    await assert.rejects(
      deleteUserAccount({ deleteFromSearchIndex })(LEAVER),
      /timeout/,
    );
    const nbBackups = await collections.deletedUserData.countDocuments();

    await deleteUserAccount()(LEAVER);

    const _id = new ObjectId(LEAVER);
    assert.equal(await collections.user.findOne({ _id }), null);
    assert.equal(await collections.deletedUserData.countDocuments(), nbBackups);
    const [post] = await dump('post');
    assert.equal(post.nbR, 1); // not decremented twice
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
