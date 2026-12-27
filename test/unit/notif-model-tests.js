// $ npx mocha test/unit/notif-model-tests.js

const assert = require('node:assert');

process.appParams = process.appParams || { paths: {} };

const mongodb = require('../../app/models/mongodb.js');
const notifModel = require('../../app/models/notif.js');

const USER_ID = '000000000000000000000001';
const AUTHORS = [
  { _id: '000000000000000000000002', name: 'Alice' },
  { _id: '000000000000000000000003', name: 'Bob' },
];
const UNKNOWN_AUTHOR_ID = '000000000000000000000004';

const makeNotif = (i, uIdLast) => ({
  _id: `${i}/reposts`,
  uId: [USER_ID],
  uIdLast,
  t: i,
  name: `track ${i}`,
});

describe('notif model: getUserNotifs()', () => {
  const collections = mongodb.collections;
  let originals;
  let storedNotifs;
  let queries;

  beforeEach(() => {
    originals = { notif: collections.notif, user: collections.user };
    queries = { notif: 0, user: 0 };
    collections.notif = {
      find: () => {
        queries.notif++;
        const results = [...storedNotifs];
        return {
          toArray: () => new Promise((r) => setImmediate(() => r(results))),
        };
      },
    };
    collections.user = {
      find: ({ _id }) => {
        queries.user++;
        const ids = new Set(_id.$in.map(String));
        return {
          toArray: async () => AUTHORS.filter((a) => ids.has(a._id)),
        };
      },
      findOne: async ({ _id }) => {
        queries.user++;
        return AUTHORS.find((a) => a._id === '' + _id) ?? null;
      },
    };
    notifModel.clearNotifsCache();
  });

  afterEach(() => {
    Object.assign(collections, originals);
    notifModel.clearNotifsCache();
  });

  it('returns the last author of each notification', async () => {
    storedNotifs = [
      makeNotif(1, AUTHORS[0]._id),
      makeNotif(2, AUTHORS[1]._id),
      makeNotif(3, AUTHORS[0]._id),
      makeNotif(4, UNKNOWN_AUTHOR_ID),
      makeNotif(5, undefined),
    ];
    const notifs = await notifModel.getUserNotifs(USER_ID);
    assert.deepEqual(
      notifs.map((n) => n.lastAuthor.name),
      ['Alice', 'Bob', 'Alice', undefined, undefined],
    );
    assert.equal(notifs[0].lastAuthor.id, AUTHORS[0]._id);
  });

  it('fetches all authors with a single query', async () => {
    storedNotifs = Array.from({ length: 1000 }, (_, i) =>
      makeNotif(i, AUTHORS[i % 2]._id),
    );
    const notifs = await notifModel.getUserNotifs(USER_ID);
    assert.equal(notifs.length, 1000);
    assert.deepEqual(queries, { notif: 1, user: 1 });
  });

  it('fetches notifications once for simultaneous requests, then uses the cache', async () => {
    storedNotifs = [makeNotif(1, AUTHORS[0]._id)];
    const responses = await Promise.all(
      [1, 2, 3].map(() => notifModel.getUserNotifs(USER_ID)),
    );
    responses.push(await notifModel.getUserNotifs(USER_ID));
    for (const notifs of responses) assert.equal(notifs.length, 1);
    assert.equal(queries.notif, 1);
  });

  it('does not cache nor share notifications that changed while they were being fetched', async () => {
    storedNotifs = [makeNotif(1, AUTHORS[0]._id)];
    const outdated = notifModel.getUserNotifs(USER_ID);
    storedNotifs = [];
    notifModel.clearNotifsCache();
    assert.equal((await notifModel.getUserNotifs(USER_ID)).length, 0);
    await outdated;
    assert.equal((await notifModel.getUserNotifs(USER_ID)).length, 0);
  });

  it('fetches again after an error', async () => {
    const { find } = collections.notif;
    collections.notif.find = () => ({
      toArray: async () => {
        throw new Error('db error');
      },
    });
    await assert.rejects(notifModel.getUserNotifs(USER_ID), /db error/);
    collections.notif.find = find;
    storedNotifs = [makeNotif(1, AUTHORS[0]._id)];
    assert.equal((await notifModel.getUserNotifs(USER_ID)).length, 1);
  });
});
