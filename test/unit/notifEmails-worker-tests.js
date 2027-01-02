// $ npx mocha test/unit/notifEmails-worker-tests.js

const assert = require('node:assert');

process.appParams = process.appParams || { paths: {} };

const userModel = require('../../app/models/user.js');
const digest = require('../../app/controllers/private/digest.js');
const { worker } = require('../../app/workers/notifEmails.js');

describe('digest worker', () => {
  const originals = {
    console: { ...console },
    fetchEmailNotifsToSend: userModel.fetchEmailNotifsToSend,
    setPref: userModel.setPref,
    fetchAndGenerateNotifDigest: digest.fetchAndGenerateNotifDigest,
  };
  let errors;
  let updatedUsers;
  let nbCallbacks;

  const runWorker = () =>
    worker(() => {
      nbCallbacks++;
    });

  beforeEach(() => {
    errors = [];
    updatedUsers = [];
    nbCallbacks = 0;
    for (const method of ['log', 'time', 'timeEnd']) console[method] = () => {};
    console.error = (message) => errors.push(message);
    userModel.fetchEmailNotifsToSend = async () =>
      ['user1', 'user2'].map((_id) => ({ _id, pref: { emLik: 7 } }));
    userModel.setPref = (uId, pref, callback) => {
      updatedUsers.push(uId);
      callback({});
    };
  });

  afterEach(() => {
    const {
      console: originalConsole,
      fetchAndGenerateNotifDigest,
      ...model
    } = originals;
    Object.assign(console, originalConsole);
    Object.assign(userModel, model);
    digest.fetchAndGenerateNotifDigest = fetchAndGenerateNotifDigest;
  });

  it('processes the next users, when the digest of a user fails', async () => {
    digest.fetchAndGenerateNotifDigest = async ({ _id }) => {
      if (_id === 'user1') throw new Error('db error');
    };
    await runWorker();
    assert.deepEqual(updatedUsers, ['user2']); // user1 will be processed again next time
    assert.equal(nbCallbacks, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^\[notif\] digest, uId: user1 .*db error/);
  });

  it('calls back when users cannot be fetched, so that it can run again later', async () => {
    userModel.fetchEmailNotifsToSend = async () => {
      throw new Error('db error');
    };
    await runWorker();
    assert.equal(nbCallbacks, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^\[notif\] notifEmails\.worker .*db error/);
  });
});
