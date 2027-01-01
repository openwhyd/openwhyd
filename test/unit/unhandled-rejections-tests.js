// @ts-check

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

describe('logUnhandledRejections()', () => {
  it('keeps the process running, and logs the error on a single line', () => {
    const modulePath = path.resolve(
      __dirname,
      '../../app/lib/unhandled-rejections.js',
    );
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        '-e',
        `require(${JSON.stringify(modulePath)}).logUnhandledRejections();
         Promise.reject(new Error('dummy error'));
         setTimeout(() => console.log('still running'), 50);`,
      ],
      { encoding: 'utf8' },
    );

    assert.equal(stdout.trim(), 'still running');
    assert.equal(status, 0);
    assert.match(
      stderr.trim(),
      /^\[app\] unhandled rejection ERROR: Error: dummy error[^\n]*$/,
    );
  });
});
