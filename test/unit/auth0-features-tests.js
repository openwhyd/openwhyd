const assert = require('node:assert');
const { makeAuthFeatures } = require('../../app/lib/auth0/features.js');
const { Auth0Wrapper } = require('../../app/lib/auth0/index.js');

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
