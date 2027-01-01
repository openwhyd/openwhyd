// @ts-check

const assert = require('node:assert');

const config = require('../../app/models/config.js');

describe('config.imgUrl()', () => {
  // used as og:image when the post has no thumbnail => must be absolute
  const genericImages = {
    '/vi/46314116': 'https://openwhyd.org/images/cover-track.png',
    '/sc/artist/track': 'https://openwhyd.org/images/cover-soundcloud.jpg',
  };
  for (const [eId, expectedUrl] of Object.entries(genericImages)) {
    it(`returns the absolute url of a generic image for ${eId}`, () => {
      assert.equal(
        config.imgUrl(eId, null, 'https://openwhyd.org'),
        expectedUrl,
      );
    });
  }
});
