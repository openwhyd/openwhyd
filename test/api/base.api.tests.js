const assert = require('node:assert');
const util = require('node:util');

const { OpenwhydTestEnv } = require('../OpenwhydTestEnv.js');
const api = require('../api-client.js');

describe('base api', function () {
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

  it("should return a 404 for URLs that don't exist", async () => {
    const { response } = await util.promisify(api.getRaw)(
      null,
      '//wp-content/dropdown.php',
    );
    assert.equal(response.statusCode, 404);
  });
});
