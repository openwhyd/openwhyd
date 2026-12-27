// $ npx mocha test/unit/auth0-signup-tests.js

const assert = require('assert');

process.appParams = process.appParams || { paths: {} };
process.appParams.genuineSignupSecret ??= 'dummy';
process.appParams.urlPrefix ??= 'http://localhost';
const config = require('../../app/models/config.js');
Object.assign(config, process.appParams);

const mongodb = require('../../app/models/mongodb.js');
const notifEmails = require('../../app/models/notifEmails.js');
const { makeAuthFeatures } = require('../../app/lib/auth0/features.js');
const registerCtr = require('../../app/controllers/private/register.js');

const USER_ID = '000000000000000000000001';
const USERNAME_CLAIM = 'https://openwhyd.org/username';

describe('signup from Auth0', function () {
  let originals;
  let savedUser;
  let takenHandles;
  let pictureUpdates;
  let avatarUrl;

  beforeEach(() => {
    originals = {
      collections: mongodb.collections,
      sendRegWelcomeAsync: notifEmails.sendRegWelcomeAsync,
      warn: console.warn,
    };
    console.warn = () => {};
    notifEmails.sendRegWelcomeAsync = () => {};
    savedUser = null;
    takenHandles = [];
    pictureUpdates = [];
    avatarUrl = `${config.urlPrefix}/img/u/${USER_ID}`; // urlPrefix depends on other test files
    mongodb.collections = {
      user: {
        findOne: (query, cb) => {
          if (query.handle)
            cb(null, takenHandles.includes(query.handle) ? { _id: '2' } : null);
          else cb(null, savedUser && { _id: USER_ID, ...savedUser });
        },
        updateOne: (criteria, update, options, cb) => {
          savedUser = update.$set;
          cb(null);
        },
      },
    };
  });

  afterEach(() => {
    mongodb.collections = originals.collections;
    notifEmails.sendRegWelcomeAsync = originals.sendRegWelcomeAsync;
    console.warn = originals.warn;
  });

  const signup = async (claims, { iat = Date.now() / 1000 } = {}) => {
    const auth = makeAuthFeatures({
      AUTH0_SECRET: 'x',
      AUTH0_CLIENT_ID: 'x',
      AUTH0_CLIENT_SECRET: 'x',
      AUTH0_ISSUER_BASE_URL: 'https://dummy.eu.auth0.com',
    });
    auth.setUserPicture = async (...args) => {
      pictureUpdates.push(args);
    };
    const request = {
      method: 'GET',
      logToConsole: () => {},
      oidc: {
        isAuthenticated: () => true,
        idTokenClaims: { iat }, // default: has just signed up
        user: {
          sub: `auth0|${USER_ID}`,
          name: 'john.doe@example.com',
          email: 'john.doe@example.com',
          picture: 'https://example.com/picture.png',
          ...claims,
        },
      },
    };
    let html;
    const response = { renderHTML: (_html) => (html = _html) };
    await registerCtr.controller(request, {}, response, { auth });
    assert(html, 'should redirect the user');
    return savedUser;
  };

  it('should save the username as handle', async () => {
    const user = await signup({ [USERNAME_CLAIM]: 'JohnDoe' });
    assert.equal(user.handle, 'johndoe');
    assert(!('username' in user));
  });

  it('should save the user without handle if Auth0 does not provide the username', async () => {
    const user = await signup({});
    assert.equal(user.email, 'john.doe@example.com');
    assert(!('handle' in user));
  });

  for (const [reason, username] of [
    ['is too short', 'jo'],
    ['is too long', 'j'.repeat(19)],
    ['contains special characters', '_auto_12'],
    ['is a number', '12345'],
    ['is reserved', 'playlist'],
    ['is not a string', { $ne: null }],
  ]) {
    it(`should save the user without handle if the username ${reason}`, async () => {
      const user = await signup({ [USERNAME_CLAIM]: username });
      assert.equal(user.email, 'john.doe@example.com');
      assert(!('handle' in user));
    });
  }

  it('should give the URL of the avatar to Auth0 when signing up', async () => {
    const user = await signup({});
    assert.equal(user.img, 'https://example.com/picture.png');
    assert.deepEqual(pictureUpdates, [[USER_ID, avatarUrl]]);
  });

  it('should give the URL of the avatar to Auth0 when an existing user logs in, only once', async () => {
    savedUser = { id: USER_ID, img: '/uAvatarImg/a.jpg' };
    await signup({});
    assert.deepEqual(pictureUpdates, [[USER_ID, avatarUrl]]);
    await signup({ picture: avatarUrl });
    assert.equal(pictureUpdates.length, 1);
    assert.equal(savedUser.img, '/uAvatarImg/a.jpg');
  });

  it('should not send the avatar again to Auth0 for an old session', async () => {
    savedUser = { id: USER_ID };
    await signup({}, { iat: Date.now() / 1000 - 24 * 60 * 60 });
    assert.deepEqual(pictureUpdates, []);
  });

  it('should not save an avatar that redirects to itself', async () => {
    const user = await signup({ picture: avatarUrl });
    assert.equal(user.img, '/images/blank_user.gif');
  });

  it('should save the user without handle if the username is taken', async () => {
    takenHandles = ['johndoe'];
    const user = await signup({ [USERNAME_CLAIM]: 'johndoe' });
    assert.equal(user.email, 'john.doe@example.com');
    assert(!('handle' in user));
  });
});
