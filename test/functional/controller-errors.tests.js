// @ts-check
// $ npx mocha test/functional/controller-errors.tests.js --exit

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');

describe('errors thrown by legacy controllers', () => {
  const originalConsoleError = console.error;
  /** @type {string} */
  let appDir;
  /** @type {import('express').Express} */
  let app;
  /** @type {string[]} */
  let logs;

  before(() => {
    process.env.LAST_FM_API_KEY ??= 'dummy'; // required when loading api/post.js
    process.env.LAST_FM_API_SECRET ??= 'dummy';
    const appParams = /** @type {any} */ ({
      genuineSignupSecret: 'dummy',
      urlPrefix: 'http://localhost',
      paths: {},
    });
    process.appParams = { ...appParams, ...process.appParams };
    const {
      Application,
    } = require('../../app/lib/my-http-wrapper/http/Application.js');

    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-errors-'));
    fs.mkdirSync(path.join(appDir, 'config'));
    fs.mkdirSync(path.join(appDir, 'app'));
    /** @type {Record<string, string>} */
    const controllers = {
      sync: `() => { throw new Error('secret'); }`,
      async: `async () => { throw new Error('secret'); }`,
      subdir: `require(${JSON.stringify(path.resolve(__dirname, '../../app/controllers/subdir.js'))}).controller`,
      late: `async (req, params, res) => { res.send('OK'); throw new Error('secret'); }`,
    };
    for (const [name, code] of Object.entries(controllers))
      fs.writeFileSync(
        path.join(appDir, `app/${name}.js`),
        `exports.controller = ${code};`,
      );
    fs.writeFileSync(
      path.join(appDir, 'config/app.route'),
      Object.keys(controllers)
        .map((name) => `GET /${name} -> ${name}`)
        .concat('GET /api/{_subCtr} -> subdir')
        .join('\n'),
    );
    app = new Application({
      appDir,
      urlPrefix: 'http://localhost',
      uploadSettings: { uploadDir: appDir, keepExtensions: true },
      features: {},
    }).getExpressApp();
  });

  after(() => fs.rmSync(appDir, { recursive: true }));

  beforeEach(() => {
    logs = [];
    console.error = (...args) => logs.push(args.join(' '));
  });

  afterEach(() => {
    console.error = originalConsoleError;
  });

  for (const name of ['sync', 'async']) {
    it(`responds 500 without details to ${name} errors, and logs them`, async () => {
      const response = await request(app).get(`/${name}`).expect(500);

      assert.match(response.body.error, /unexpected error/);
      assert.doesNotMatch(response.text, /secret/);
      assert.equal(logs.length, 1);
      assert.match(logs[0], /^\[http\] GET \/\w+ ERROR: Error: secret[^\n]*$/);
    });
  }

  it('responds 500 to errors of controllers that are called through subdir.js, e.g. /api/post', async () => {
    const postController = require('../../app/controllers/api/post.js');
    const originalController = postController.controller;
    postController.controller = async () => {
      throw new Error('secret');
    };
    try {
      const response = await request(app).get('/api/post').expect(500);

      assert.match(response.body.error, /unexpected error/);
      assert.equal(logs.length, 1);
    } finally {
      postController.controller = originalController;
    }
  });

  it('logs errors that are thrown after the response was sent', async () => {
    const response = await request(app).get('/late').expect(200);

    assert.equal(response.text, 'OK');
    assert.equal(logs.length, 1);
  });
});
