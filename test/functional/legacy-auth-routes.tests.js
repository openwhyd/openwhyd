// @ts-check
// $ npx mocha test/functional/legacy-auth-routes.tests.js

const assert = require('assert');

// @ts-ignore
process.appParams = process.appParams || { paths: {} };

const {
  Application,
} = require('../../app/lib/my-http-wrapper/http/Application.js');

function restoreEnv(vars) {
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Start the actual web app, with a stub in place of each legacy controller. */
async function startServer({ withAuth0 }) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('fs');
  const { join } = require('path');
  const { tmpdir } = require('os');

  const appDir = mkdtempSync(join(tmpdir(), 'openwhyd-legacy-auth-'));
  for (const dir of ['app', 'config', 'public']) mkdirSync(join(appDir, dir));
  writeFileSync(
    join(appDir, 'app/legacy.js'),
    `exports.controller = (req, params, res) => res.status(200).send('legacy');`,
  );
  writeFileSync(
    join(appDir, 'config/app.route'),
    [
      'GET /login',
      'POST /login',
      'GET /register',
      'POST /register',
      'GET /password',
      'POST /password',
    ]
      .map((route) => `${route} -> legacy`)
      .join('\n'),
  );

  const auth = {
    injectExpressRoutes: (/** @type {import('express').Express} */ app) =>
      app.get('/login', (_, res) => res.status(200).send('auth0')),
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
  const { port } = address;

  return {
    request: async (method, path) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        ...(method === 'POST' && {
          body: new URLSearchParams({ email: 'test@openwhyd.org' }),
        }),
      });
      return { status: response.status, body: await response.text() };
    },
    stop: async () => {
      await new Promise((resolve) => {
        app.stop(resolve);
        app.expressServer.closeAllConnections();
      });
      rmSync(appDir, { recursive: true });
    },
  };
}

describe('legacy authentication routes', () => {
  const LEGACY_ROUTES = [
    ['POST', '/login'],
    ['POST', '/register'],
    ['GET', '/password'],
    ['POST', '/password'],
  ];

  describe('when Auth0 is enabled', () => {
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;
    const { AUTH0_ISSUER_BASE_URL, WHYD_URL_PREFIX } = process.env;

    before(async () => {
      process.env.AUTH0_ISSUER_BASE_URL = 'https://dummy.eu.auth0.com';
      process.env.WHYD_URL_PREFIX = 'http://localhost';
      server = await startServer({ withAuth0: true });
    });

    after(async () => {
      restoreEnv({ AUTH0_ISSUER_BASE_URL, WHYD_URL_PREFIX });
      await server.stop();
    });

    for (const [method, path] of LEGACY_ROUTES) {
      it(`responds with 404 to ${method} ${path}`, async () => {
        const { status } = await server.request(method, path);
        assert.equal(status, 404);
      });
    }

    it('lets Auth0 handle GET /login', async () => {
      const { body } = await server.request('GET', '/login');
      assert.equal(body, 'auth0');
    });

    it('keeps GET /register, to finalize signups from Auth0', async () => {
      const { body } = await server.request('GET', '/register');
      assert.equal(body, 'legacy');
    });
  });

  describe('when Auth0 is not enabled', () => {
    /** @type {Awaited<ReturnType<typeof startServer>>} */
    let server;

    before(async () => {
      server = await startServer({ withAuth0: false });
    });

    after(() => server.stop());

    for (const [method, path] of LEGACY_ROUTES) {
      it(`keeps ${method} ${path}`, async () => {
        const { status, body } = await server.request(method, path);
        assert.equal(status, 200);
        assert.equal(body, 'legacy');
      });
    }
  });
});
