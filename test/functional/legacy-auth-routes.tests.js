// @ts-check
// $ npx mocha test/functional/legacy-auth-routes.tests.js

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROJECT_DIR = path.resolve(__dirname, '../..');

/** Subset of config/app.route: the ones that lead to legacy authentication. */
const ROUTES = `
GET    /login               -> controllers.api.login
POST   /login               -> controllers.api.login
GET    /register            -> controllers.private.register
POST   /register            -> controllers.private.register
GET    /invite/{inviteCode} -> controllers.invite
GET    /password            -> controllers.private.password
POST   /password            -> controllers.private.password
GET    /api/{_subCtr}       -> controllers.subdir
POST   /api/{_subCtr}       -> controllers.subdir
GET    /api/{_subCtr}/{_1}  -> controllers.subdir
`;

const LEGACY_REQUESTS = [
  ['POST', '/login'],
  ['GET', '/api/login'],
  ['POST', '/api/login'],
  ['GET', '/api/login.js'],
  ['GET', '/api/login/x'],
  ['POST', '/register'],
  ['GET', '/password'],
  ['POST', '/password'],
];

const INVITE_CODE = '000000000000000000000001';

function setEnv(vars) {
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Start the web app with the actual controllers, but without database. */
async function startServer({ withAuth0 }) {
  const {
    Application,
  } = require('../../app/lib/my-http-wrapper/http/Application.js');

  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-auth-'));
  fs.symlinkSync(path.join(PROJECT_DIR, 'app'), path.join(appDir, 'app'));
  fs.mkdirSync(path.join(appDir, 'config'));
  fs.writeFileSync(path.join(appDir, 'config/app.route'), ROUTES);

  const auth = {
    injectExpressRoutes: (/** @type {import('express').Express} */ app) =>
      app.get('/login', (_, res) => res.status(200).send('auth0')),
    getAuthenticatedUser: () => null,
  };
  const app = new Application({
    appDir,
    port: 0,
    urlPrefix: 'http://localhost',
    uploadSettings: { uploadDir: appDir, keepExtensions: true },
    features: withAuth0 ? { auth } : {},
  });
  await /** @type {Promise<void>} */ (
    new Promise((resolve) => app.start(resolve))
  );
  const address = app.expressServer.address();
  assert(address && typeof address !== 'string');

  return {
    request: async (method, url) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${url}`, {
        method,
        redirect: 'manual',
        ...(method === 'POST' && { body: new URLSearchParams({ ajax: '1' }) }),
      });
      return {
        status: response.status,
        location: response.headers.get('location'),
        body: await response.text(),
      };
    },
    stop: async () => {
      await new Promise((resolve) => {
        app.stop(resolve);
        app.expressServer.closeAllConnections();
      });
      fs.rmSync(appDir, { recursive: true });
    },
  };
}

describe('legacy authentication routes', () => {
  before(() => {
    const appParams = /** @type {any} */ ({
      genuineSignupSecret: 'dummy',
      urlPrefix: 'http://localhost',
      paths: {},
    });
    process.appParams = { ...appParams, ...process.appParams };
    // config.js copied appParams already, if it was loaded by another test file
    Object.assign(require('../../app/models/config.js'), process.appParams);
    require('../../app/models/logging.js'); // adds logToConsole(), notFound()...
  });

  describe('when Auth0 is enabled', () => {
    const { AUTH0_ISSUER_BASE_URL, WHYD_URL_PREFIX } = process.env;
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;

    before(async () => {
      setEnv({
        AUTH0_ISSUER_BASE_URL: 'https://dummy.eu.auth0.com',
        WHYD_URL_PREFIX: 'http://localhost',
      });
      server = await startServer({ withAuth0: true });
    });

    after(async () => {
      setEnv({ AUTH0_ISSUER_BASE_URL, WHYD_URL_PREFIX });
      await server.stop();
    });

    for (const [method, url] of LEGACY_REQUESTS) {
      it(`responds with 404 to ${method} ${url}`, async () => {
        const { status } = await server.request(method, url);
        assert.equal(status, 404);
      });
    }

    it('lets Auth0 handle GET /login', async () => {
      const { body } = await server.request('GET', '/login');
      assert.equal(body, 'auth0');
    });

    it('redirects invited visitors to Auth0 signup, instead of the legacy form', async () => {
      const res = await server.request('GET', `/invite/${INVITE_CODE}`);
      assert.equal(res.status, 302);
      assert.equal(res.location, '/signup');
    });

    it('redirects visitors of GET /register to the home page, instead of the legacy form', async () => {
      const res = await server.request('GET', '/register');
      assert.equal(res.status, 302);
      assert.equal(res.location, '/');
    });
  });

  describe('when Auth0 is not enabled', () => {
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;

    before(async () => {
      server = await startServer({ withAuth0: false });
    });

    after(() => server.stop());

    for (const [method, url] of LEGACY_REQUESTS) {
      it(`keeps ${method} ${url}`, async () => {
        const { status } = await server.request(method, url);
        assert.equal(status, 200);
      });
    }

    it('keeps the legacy form on GET /register', async () => {
      const { body } = await server.request('GET', '/register');
      assert.match(body, /<form action="\/register"/);
    });
  });
});
