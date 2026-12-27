//@ts-check

const assert = require('node:assert');
const { ObjectId } = require('mongodb');
const { initMongoDb } = require('../mongodb-client'); // uses MONGODB_HOST, MONGODB_PORT, MONGODB_USER, MONGODB_PASS, MONGODB_DATABASE env vars
const { resetTestDb } = require('../fixtures.js');
const {
  removeLegacyPasswords,
} = require('../../scripts/auth0/remove-legacy-passwords.js');

const MIGRATED = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const NOT_MIGRATED = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const SIGNED_UP_ON_AUTH0 = 'aaaaaaaaaaaaaaaaaaaaaaa3';

const USERS = [
  { _id: new ObjectId(MIGRATED), name: 'migrated', pwd: 'hash1' },
  { _id: new ObjectId(NOT_MIGRATED), name: 'not migrated', pwd: 'hash2' },
  { _id: new ObjectId(SIGNED_UP_ON_AUTH0), name: 'signed up on auth0' },
];

describe('remove-legacy-passwords: removeLegacyPasswords()', () => {
  let userCollection;
  const auth0UserIds = new Set([MIGRATED, SIGNED_UP_ON_AUTH0]);

  before(async () => {
    const mongodb = await initMongoDb({ silent: true });
    userCollection = mongodb.collections['user'];
  });

  beforeEach(async () => {
    await userCollection.deleteMany({});
    await userCollection.insertMany(USERS);
  });

  after(() => resetTestDb({ env: process.env, silent: true }));

  const fetchUsers = () => userCollection.find().sort({ _id: 1 }).toArray();

  it('does not change anything by default', async () => {
    const { toRemove, toKeep, removed } = await removeLegacyPasswords({
      userCollection,
      auth0UserIds,
      apply: false,
    });
    assert.deepEqual(toRemove.map(String), [MIGRATED]);
    assert.deepEqual(toKeep.map(String), [NOT_MIGRATED]);
    assert.equal(removed, 0);
    assert.deepEqual(await fetchUsers(), USERS);
  });

  it('only removes the passwords of users who exist on Auth0', async () => {
    const { removed } = await removeLegacyPasswords({
      userCollection,
      auth0UserIds,
      apply: true,
    });
    assert.equal(removed, 1);
    const { pwd, ...migratedUser } = USERS[0];
    assert.equal(pwd, 'hash1');
    assert.deepEqual(await fetchUsers(), [migratedUser, USERS[1], USERS[2]]);
  });
});
