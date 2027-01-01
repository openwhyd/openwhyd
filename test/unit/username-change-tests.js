// $ npx mocha test/unit/username-change-tests.js

const assert = require('node:assert');

process.appParams = process.appParams || { paths: {} };

const mongodb = require('../../app/models/mongodb.js');
const userModel = require('../../app/models/user.js');
const auth0Lib = require('../../app/lib/auth0');
const { makeAuthFeatures } = require('../../app/lib/auth0/features.js');

const USER_ID = '000000000000000000000001';
const TAKEN = 'The specified new username already exists';

describe('username change', function () {
  let originals;
  let patchError;
  let savedUpdates;
  let loggedTraces;
  let userExists;
  let deletedBeforeWrite;

  beforeEach(() => {
    originals = {
      Auth0Wrapper: auth0Lib.Auth0Wrapper,
      collections: mongodb.collections,
      trace: console.trace,
    };
    patchError = null;
    savedUpdates = [];
    loggedTraces = [];
    userExists = true;
    deletedBeforeWrite = false;
    auth0Lib.Auth0Wrapper = class {
      async patchUser() {
        if (patchError) throw new Error(patchError);
      }
    };
    mongodb.collections = {
      user: {
        findOne: (query, cb) =>
          cb(
            null,
            query._id && userExists
              ? { _id: USER_ID, name: 'test', pl: [] }
              : null,
          ),
        updateOne: (query, update, options, cb) => {
          if (deletedBeforeWrite) userExists = false;
          // like MongoDB: only writes a missing document if upsert is set
          if (userExists || options.upsert) {
            savedUpdates.push(update);
            userExists = true;
          }
          cb(null);
        },
      },
    };
    console.trace = (...args) => loggedTraces.push(args);
  });

  afterEach(() => {
    auth0Lib.Auth0Wrapper = originals.Auth0Wrapper;
    mongodb.collections = originals.collections;
    console.trace = originals.trace;
  });

  const setHandle = (username) =>
    new Promise((resolve) =>
      userModel.setHandle(
        { auth: makeAuthFeatures({}) },
        USER_ID,
        username,
        resolve,
      ),
    );

  it('should tell the user, without saving nor logging, when Auth0 says the username is taken', async () => {
    patchError = TAKEN;
    const result = await setHandle('john');
    assert.deepEqual(result, {
      error: 'This username is taken by another user',
    });
    assert.equal(savedUpdates.length, 0);
    assert.equal(loggedTraces.length, 0);
  });

  it('should save the username when Auth0 accepts it', async () => {
    const result = await setHandle('john');
    assert.equal(result.handle, 'john');
    assert.equal(savedUpdates.length, 1);
  });

  it('should only write the handle, to keep changes made in the meantime', async () => {
    await setHandle('john');
    assert.deepEqual(savedUpdates, [{ $set: { handle: 'john' } }]);
  });

  it('should not recreate an account deleted before the handle is written', async () => {
    deletedBeforeWrite = true;
    const result = await setHandle('john');
    assert.deepEqual(result, { error: 'user not found' });
    assert.equal(savedUpdates.length, 0);
  });

  it('should still save and log when Auth0 fails for another reason', async () => {
    patchError = 'Service unavailable';
    const result = await setHandle('john');
    assert.equal(result.handle, 'john');
    assert.equal(savedUpdates.length, 1);
    assert.equal(loggedTraces.length, 1);
  });
});
