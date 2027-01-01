const { promisify } = require('node:util');
const assert = require('node:assert');

const { OpenwhydTestEnv } = require('../OpenwhydTestEnv.js');
const { ADMIN_USER, DUMMY_USER } = require('../fixtures.js');
const apiClient = require('../api-client.js');

const getRaw = promisify(apiClient.getRaw);
const postRaw = promisify(apiClient.postRaw);
const loginAs = promisify(apiClient.loginAs);

describe('security', function () {
  const openwhyd = new OpenwhydTestEnv({
    startWithEnv: process.env.START_WITH_ENV_FILE,
  });
  let URL_PREFIX;

  before(async () => {
    await openwhyd.setup();
    URL_PREFIX = openwhyd.getURL();
  });

  after(async () => {
    await openwhyd.release();
  });

  beforeEach(async () => {
    await openwhyd.reset(); // prevent side effects between tests by resetting db state
  });

  describe('Account deletion', () => {
    const userExists = async ({ id }) =>
      (await openwhyd.dumpCollection('user')).some(
        (user) => user._id.toString() === id,
      );

    for (const path of [
      '/api/user?action=delete',
      '/api/user?action[]=delete',
      `/api/user/${DUMMY_USER.id}/delete`,
    ]) {
      it(`should NOT delete the logged in user from GET ${path}`, async () => {
        const { jar } = await loginAs(DUMMY_USER);
        const { body } = await getRaw(jar, path);
        assert.deepEqual(JSON.parse(body), {
          error: 'Account deletion requires a POST request',
        });
        assert.equal(await userExists(DUMMY_USER), true);
      });
    }

    it('should delete the logged in user from POST /api/user', async () => {
      const { jar } = await loginAs(DUMMY_USER);
      const { body } = await postRaw(jar, '/api/user', { action: 'delete' });
      assert.equal(body.ok, 1);
      // the API responds before the user is actually deleted
      for (let i = 0; i < 20 && (await userExists(DUMMY_USER)); ++i)
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await userExists(DUMMY_USER), false);
    });

    for (const param of ['action', 'action[]']) {
      it(`should NOT let admins delete a user from GET /admin/users?${param}=delete`, async () => {
        const { jar } = await loginAs(ADMIN_USER);
        const { response } = await getRaw(
          jar,
          `/admin/users?${param}=delete&_id=${DUMMY_USER.id}`,
        );
        assert.equal(response.statusCode, 400);
        assert.equal(await userExists(DUMMY_USER), true);
      });
    }

    it('should let admins delete a user from POST /admin/users', async () => {
      const { jar } = await loginAs(ADMIN_USER);
      const { response } = await postRaw(jar, '/admin/users', {
        action: 'delete',
        _id: DUMMY_USER.id,
      });
      assert.equal(response.statusCode, 200);
      assert.equal(await userExists(DUMMY_USER), false);
    });
  });

  describe('Open Redirect from /login', () => {
    it('should allow redirect to /stream', async () => {
      const target = `/stream`;
      const { response } = await postRaw(null, `/login`, {
        action: 'login',
        email: ADMIN_USER.email,
        md5: ADMIN_USER.md5,
        redirect: target,
      });
      assert(
        response.body.includes(
          `window.location.href = '${URL_PREFIX}${target}'`,
        ) === true,
        `page body should include redirect to ${target}`,
      );
    });

    it('should NOT allow redirect to other domain', async () => {
      const target = `https://google.com`;
      const { response } = await postRaw(null, `/login`, {
        action: 'login',
        email: ADMIN_USER.email,
        md5: ADMIN_USER.md5,
        redirect: target,
      });
      assert(
        response.body.includes(`window.location.href="${target}"`) === false,
        `page body should NOT include redirect to ${target}`,
      );
    });

    it('should NOT allow javascript in redirect URL', async () => {
      const target = `javascript:alert()`;
      const { response } = await postRaw(null, `/login`, {
        action: 'login',
        email: ADMIN_USER.email,
        md5: ADMIN_USER.md5,
        redirect: target,
      });
      assert(
        response.body.includes(`window.location.href="${target}"`) === false,
        `page body should NOT include redirect to ${target}`,
      );
    });

    it('should NOT allow script element in redirect URL', async () => {
      const target = `<script>alert(document.cookie)</script>`;
      const { response } = await postRaw(null, `/login`, {
        action: 'login',
        email: ADMIN_USER.email,
        md5: ADMIN_USER.md5,
        redirect: target,
      });
      assert(
        response.body.includes(`window.location.href="${target}"`) === false,
        `page body should NOT include redirect to ${target}`,
      );
    });

    it('should NOT allow url-encoded script element appended to redirect URL', async () => {
      const target = `${URL_PREFIX}/%22%3E%3C/script%3E%3Cimg%20src=x%20onerror=alert(document.domain)%3E`;
      const { response } = await postRaw(null, `/login`, {
        action: 'login',
        email: ADMIN_USER.email,
        md5: ADMIN_USER.md5,
        redirect: target,
      });
      assert(
        response.body.includes(`window.location.href="${target}"`) === false,
        `page body should NOT include redirect to ${target}`,
      );
    });
  });

  describe('Open Redirect from /consent', () => {
    it('should allow redirect to /stream', async () => {
      const target = `/stream`;
      const { jar } = await loginAs(ADMIN_USER);
      const { response } = await postRaw(jar, `/consent`, {
        lang: 'en',
        redirect: target,
      });
      assert.equal(response.statusCode, 302);
      assert.equal(response.headers.location, target);
    });

    it(`should allow redirect to ${URL_PREFIX}/stream`, async () => {
      const target = `${URL_PREFIX}/stream`;
      const { jar } = await loginAs(ADMIN_USER);
      const { response } = await postRaw(jar, `/consent`, {
        lang: 'en',
        redirect: target,
      });
      assert.equal(response.statusCode, 302);
      assert.equal(response.headers.location, target);
    });

    it('should NOT allow redirect to other domain', async () => {
      const { jar } = await loginAs(ADMIN_USER);
      const { response } = await postRaw(jar, `/consent`, {
        lang: 'en',
        redirect: `http://google.com`,
      });
      assert.equal(response.statusCode, 403); // forbidden
    });

    it('should NOT allow redirect to a disguised domain', async () => {
      const { jar } = await loginAs(ADMIN_USER);
      const { response } = await postRaw(jar, `/consent`, {
        lang: 'en',
        redirect: `${URL_PREFIX}@google.com`,
      });
      assert.equal(response.statusCode, 403); // forbidden
    });
  });
});
