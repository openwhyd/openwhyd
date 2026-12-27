const assert = require('node:assert');
const { makeAuthFeatures } = require('../../app/lib/auth0/features.js');
const {
  Auth0Wrapper,
  hasJustLoggedIn,
} = require('../../app/lib/auth0/index.js');

process.appParams = {
  ...process.appParams,
  genuineSignupSecret: 'secret',
  urlPrefix: 'http://localhost:8080',
  paths: { whydPath: `${__dirname}/../..` },
};
const userModel = require('../../app/models/user.js');
const register = require('../../app/controllers/private/register.js');

describe('auth0 features: deleteUser', () => {
  const originalDeleteUser = Auth0Wrapper.prototype.deleteUser;
  const features = makeAuthFeatures({
    AUTH0_SECRET: 'secret',
    AUTH0_CLIENT_ID: 'client-id',
    AUTH0_CLIENT_SECRET: 'client-secret',
    AUTH0_ISSUER_BASE_URL: 'https://openwhyd.example.com',
  });

  const failWith = (statusCode) => {
    Auth0Wrapper.prototype.deleteUser = () =>
      Promise.reject(Object.assign(new Error('auth0 error'), { statusCode }));
  };

  afterEach(() => {
    Auth0Wrapper.prototype.deleteUser = originalDeleteUser;
  });

  it('resolves if the user was already deleted', async () => {
    failWith(404);
    await features.deleteUser('user-id');
  });

  it('rejects if the user could not be deleted', async () => {
    failWith(403);
    await assert.rejects(features.deleteUser('user-id'), /auth0 error/);
  });
});

describe('auth0: hasJustLoggedIn', () => {
  const requestWithTokenIssued = (secondsAgo) => ({
    oidc: {
      idTokenClaims: { iat: Math.floor(Date.now() / 1000) - secondsAgo },
    },
  });

  it('is true right after logging in', () => {
    assert.equal(hasJustLoggedIn(requestWithTokenIssued(5)), true);
  });

  it('is false for older sessions, or without session', () => {
    assert.equal(hasJustLoggedIn(requestWithTokenIssued(3600)), false);
    assert.equal(hasJustLoggedIn({}), false);
  });
});

describe('register, with Auth0', () => {
  it('does not re-create a deleted profile from an old session', async () => {
    const redirects = [];
    let saved = false;
    const original = { fetchByUid: userModel.fetchByUid, save: userModel.save };
    userModel.fetchByUid = (_, cb) => cb(null);
    userModel.save = () => {
      saved = true;
    };
    try {
      await register.controller(
        { method: 'GET', logToConsole: () => {} },
        {},
        { renderHTML: (html) => redirects.push(html) },
        {
          auth: {
            getAuthenticatedUser: () => ({ id: 'user-id' }),
            hasJustLoggedIn: () => false,
          },
        },
      );
    } finally {
      Object.assign(userModel, original);
    }
    assert.equal(saved, false);
    assert.match(redirects[0], /\/login/);
  });
});
