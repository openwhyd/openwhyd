const { promisify } = require('node:util');
const assert = require('node:assert');

const { OpenwhydTestEnv } = require('../OpenwhydTestEnv.js');
const { ADMIN_USER, DUMMY_USER } = require('../fixtures.js');
const apiClient = require('../api-client.js');

const getRaw = promisify(apiClient.getRaw);
const loginAs = promisify(apiClient.loginAs);

describe('admin users console', function () {
  const openwhyd = new OpenwhydTestEnv({
    startWithEnv: process.env.START_WITH_ENV_FILE,
  });

  before(async () => {
    await openwhyd.setup();
  });

  after(async () => {
    await openwhyd.release();
  });

  beforeEach(async () => {
    await openwhyd.reset(); // prevent side effects between tests by resetting db state
  });

  const fetchPageAs = async (user, query = '') => {
    const { jar } = await loginAs(user);
    const { body } = await getRaw(jar, `/admin/users${query}`);
    return body;
  };

  const listUserIds = (body) =>
    [...body.matchAll(/name="_id" value="([^"]*)"/g)].map(([, id]) => id);

  it('lists users', async () => {
    const ids = listUserIds(await fetchPageAs(ADMIN_USER));
    assert.deepEqual(ids, [DUMMY_USER.id, ADMIN_USER.id]);
  });

  for (const [field, q] of [
    ['id', DUMMY_USER.id],
    ['email', DUMMY_USER.email],
    ['email (other case)', DUMMY_USER.email.toUpperCase()],
    ['handle', DUMMY_USER.handle],
  ]) {
    it(`finds a user by ${field}`, async () => {
      const body = await fetchPageAs(ADMIN_USER, `?q=${encodeURIComponent(q)}`);
      assert.deepEqual(listUserIds(body), [DUMMY_USER.id]);
    });
  }

  it('does not list any user, nor action, if none was found', async () => {
    const body = await fetchPageAs(ADMIN_USER, '?q=nobody');
    assert.deepEqual(listUserIds(body), []);
    assert.equal(body.includes('value="delete"'), false);
  });

  it('escapes the search query', async () => {
    const q = encodeURIComponent('"><script>alert(1)</script>');
    const body = await fetchPageAs(ADMIN_USER, `?q=${q}`);
    assert.equal(body.includes('<script>alert(1)'), false);
  });

  it('is not accessible to other users', async () => {
    const body = await fetchPageAs(DUMMY_USER, `?q=${ADMIN_USER.email}`);
    assert.equal(body, 'nice try! ;-)');
  });
});
