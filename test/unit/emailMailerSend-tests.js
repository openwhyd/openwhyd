// $ npx mocha test/unit/emailMailerSend-tests.js

const assert = require('node:assert');

describe('emailMailerSend', function () {
  const envBackup = { ...process.env };
  let originalFetch;

  beforeEach(function () {
    originalFetch = global.fetch;
    process.env.MAILERSEND_API_KEY = 'test-key';
    process.env.MAILERSEND_API_FROM_EMAIL = 'no-reply@example.com';
    process.env.MAILERSEND_API_FROM_NAME = 'openwhyd';
    delete require.cache[
      require.resolve('../../app/models/emailMailerSend.js')
    ];
  });

  afterEach(function () {
    global.fetch = originalFetch;
    if (envBackup.MAILERSEND_API_KEY === undefined)
      delete process.env.MAILERSEND_API_KEY;
    else process.env.MAILERSEND_API_KEY = envBackup.MAILERSEND_API_KEY;
    if (envBackup.MAILERSEND_API_FROM_EMAIL === undefined)
      delete process.env.MAILERSEND_API_FROM_EMAIL;
    else
      process.env.MAILERSEND_API_FROM_EMAIL =
        envBackup.MAILERSEND_API_FROM_EMAIL;
    if (envBackup.MAILERSEND_API_FROM_NAME === undefined)
      delete process.env.MAILERSEND_API_FROM_NAME;
    else
      process.env.MAILERSEND_API_FROM_NAME = envBackup.MAILERSEND_API_FROM_NAME;
    delete require.cache[
      require.resolve('../../app/models/emailMailerSend.js')
    ];
  });

  it('returns a clear error when provider returns a non-JSON HTML error page', function (done) {
    global.fetch = async () => ({
      ok: false,
      status: 502,
      text: async () => '<!DOCTYPE html><html><body>Bad Gateway</body></html>',
    });

    const emailSender = require('../../app/models/emailMailerSend.js');
    emailSender.email(
      'a@b.com',
      'subj',
      'text',
      '<p>html</p>',
      'User',
      function (res) {
        try {
          assert(res && res.error, 'expected an error result');
          const message = String(res.error.message || res.error);
          assert.match(message, /502/);
          assert.doesNotMatch(message, /Unexpected token/);
          done();
        } catch (err) {
          done(err);
        }
      },
    );
  });

  it('still succeeds on an empty accepted response', function (done) {
    global.fetch = async () => ({
      ok: true,
      status: 202,
      text: async () => '',
    });

    const emailSender = require('../../app/models/emailMailerSend.js');
    emailSender.email(
      'a@b.com',
      'subj',
      'text',
      '<p>html</p>',
      'User',
      function (res) {
        try {
          assert.deepStrictEqual(res, { ok: true });
          done();
        } catch (err) {
          done(err);
        }
      },
    );
  });
});
