// $ npx mocha test/unit/upload-tests.js

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

describe('upload: thumbnail dimensions', function () {
  let dir;
  let upload;

  before(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwhyd-upload-tests-'));
    const paths = {
      whydPath: dir,
      uploadDirName: 'upload_data',
      uAvatarImgDirName: 'uAvatarImg',
      uCoverImgDirName: 'uCoverImg',
      uPlaylistDirName: 'uPlaylistImg',
    };
    process.appParams = { paths, ...process.appParams };
    require('../../app/models/config.js').paths ??= paths;
    upload = require('../../app/controllers/private/upload.js');
  });

  // the loaded modules keep our temporary paths => don't share them with other tests
  after(function () {
    delete require.cache[
      require.resolve('../../app/controllers/private/upload.js')
    ];
    delete require.cache[
      require.resolve('../../app/controllers/uploadedFile.js')
    ];
  });

  const uploadWith = (thumbDims) =>
    new Promise((resolve) => {
      const filepath = path.join(dir, 'in.png');
      fs.copyFileSync('./public/press/images/adrien.png', filepath);
      upload.controller(
        {
          logToConsole: () => undefined,
          checkLogin: async () => ({ id: '000000000000000000000001' }),
          body: { thumbDims },
          files: { f: { filepath, mimetype: 'image/png', name: 'in.png' } },
        },
        {},
        { legacyRender: (results) => resolve(results.f), renderJSON: resolve },
      );
    });

  for (const invalid of [
    (marker) => `1;touch ${marker};`,
    (marker) => `$(touch ${marker})`,
    (marker) => `1x1|touch ${marker}`,
    () => '',
    () => ['180x'],
    () => '1x,2x,3x,4x,5x,6x',
    () => '100000x',
    () => '10000',
  ]) {
    it(`rejects ${String(invalid).replace(/^.*?=> /, '')}`, async function () {
      const marker = path.join(dir, 'injected');
      const result = await uploadWith(invalid(marker));
      assert.ok(result.error);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(fs.existsSync(marker), false);
    });
  }
});
