// $ npx mocha test/unit/findCommand-tests.js

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { findCommand } = require('../../app/lib/my-img/findCommand.js');

describe('findCommand', () => {
  let dir;
  const originalPath = process.env.PATH;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-find-command-'));
    fs.writeFileSync(path.join(dir, 'my-command'), '');
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    fs.rmSync(dir, { recursive: true });
  });

  it('returns the absolute path of a command', () => {
    assert.equal(
      findCommand('my-command', ['/does-not-exist', dir]),
      `${dir}/my-command`,
    );
  });

  it('returns undefined if the command is not installed', () => {
    assert.equal(findCommand('other-command', [dir]), undefined);
  });

  it('ignores the PATH env variable', () => {
    process.env.PATH = dir;
    assert.equal(findCommand('my-command'), undefined);
  });
});
