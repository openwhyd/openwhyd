// $ npx mocha test/unit/remove-legacy-passwords-tests.js

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  readAuth0UserIds,
} = require('../../scripts/auth0/remove-legacy-passwords.js');

describe('remove-legacy-passwords: readAuth0UserIds()', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-auth0-export-'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true }));

  const writeExport = (name, content) => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  const EXPORT = [
    { user_id: 'auth0|000000000000000000000001', email: 'a@example.com' },
    { user_id: 'google-oauth2|123' },
    { user_id: 'auth0|000000000000000000000002' },
  ]
    .map((user) => JSON.stringify(user))
    .join('\n');

  const EXPECTED = new Set([
    '000000000000000000000001',
    '000000000000000000000002',
  ]);

  it('returns the ids of users who have a password on Auth0', () => {
    const filePath = writeExport('users.json', `${EXPORT}\n`);
    assert.deepEqual(readAuth0UserIds(filePath), EXPECTED);
  });

  it('supports gzipped exports', () => {
    const filePath = writeExport('users.json.gz', zlib.gzipSync(EXPORT));
    assert.deepEqual(readAuth0UserIds(filePath), EXPECTED);
  });

  for (const [reason, content] of [
    ['is empty', ''],
    ['lacks user ids', '{"email":"a@example.com"}'],
    ['is truncated', EXPORT.slice(0, -5)],
  ])
    it(`fails if the export ${reason}`, () => {
      const filePath = writeExport('users.json', content);
      assert.throws(() => readAuth0UserIds(filePath));
    });

  it('fails if the gzipped export is truncated', () => {
    const gzipped = zlib.gzipSync(EXPORT);
    const filePath = writeExport('users.json.gz', gzipped.subarray(0, -10));
    assert.throws(() => readAuth0UserIds(filePath));
  });
});
