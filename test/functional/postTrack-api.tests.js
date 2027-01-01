// @ts-check

// $ npx mocha test/functional/postTrack-api.tests.js --exit

const assert = require('node:assert');
const { format } = require('node:util');

const {
  setupApiV2,
  itBehavesLikeAnApiV2Endpoint,
} = require('./helpers/apiV2.js');
const { UNEXPECTED_ERROR } = require('../../app/api-v2/errors.js');
const postModel = require('../../app/models/post.js');
const postTrack = require('../../app/api-v2/endpoints/postTrack.js');

describe('postTrack API', () => {
  const scope = 'post:track';
  const validBody = {
    url: 'https://www.youtube.com/watch?v=0Py06HxGqdk',
    title: 'Open Your Mind',
  };

  const api = setupApiV2(postTrack);

  /** @type {any[]} */
  let savedPosts;

  beforeEach(() => {
    savedPosts = [];
    api.stub(postModel, 'savePost', (post, callback) => {
      savedPosts.push(post);
      callback({ _id: 'post123', ...post });
    });
  });

  /** @param {object} body */
  const postTrackRequest = (body) => api.post({ scope }).send(body);

  itBehavesLikeAnApiV2Endpoint(api, {
    name: 'postTrack',
    scope,
    validBody,
    maxRequestsPerMinute: 12,
  });

  it('saves the track and returns its url', async () => {
    const response = await postTrackRequest(validBody).expect(200);

    assert.match(response.body.url, /\/c\/post123$/);
    assert.equal(savedPosts.length, 1);
    assert.equal(savedPosts[0].uId, api.user.id);
    assert.equal(savedPosts[0].uNm, api.user.name);
    assert.equal(savedPosts[0].eId, '/yt/0Py06HxGqdk');
    assert.equal(savedPosts[0].name, 'Open Your Mind');
    assert.equal(savedPosts[0].pl, undefined);
  });

  it('does not log the content of the track', async () => {
    /** @type {string[]} */
    const logs = [];
    api.stub(console, 'log', (/** @type {any[]} */ ...args) =>
      logs.push(format(...args)),
    );

    await postTrackRequest({
      ...validBody,
      description: 'my private note',
    }).expect(200);

    const allLogs = logs.join('\n');
    assert.ok(allLogs.includes(api.user.id));
    assert.ok(allLogs.includes('/yt/0Py06HxGqdk'));
    assert.ok(!allLogs.includes(validBody.title));
    assert.ok(!allLogs.includes('my private note'));
  });

  it('posts track to an existing user playlist when toPlaylistId is valid', async () => {
    await postTrackRequest({ ...validBody, toPlaylistId: 1 }).expect(200);

    assert.deepEqual(savedPosts[0].pl, { id: 1, name: 'Chill Vibes' });
  });

  it('allows toPlaylistId to be null', async () => {
    await postTrackRequest({ ...validBody, toPlaylistId: null }).expect(200);

    assert.equal(savedPosts[0].pl, undefined);
  });

  it('returns 400 when toPlaylistId does not exist for the user', async () => {
    const response = await postTrackRequest({
      ...validBody,
      toPlaylistId: 99,
    }).expect(400);

    assert.equal(response.body.error, 'playlist not found: 99');
    assert.deepEqual(savedPosts, []);
  });

  it('returns 400 when toPlaylistId is not a number', async () => {
    const response = await postTrackRequest({
      ...validBody,
      toPlaylistId: '1',
    }).expect(400);

    assert.match(response.body.error, /toPlaylistId must be number/);
    assert.deepEqual(savedPosts, []);
  });

  it('returns 400 when required fields are missing', async () => {
    const response = await postTrackRequest({}).expect(400);

    assert.match(
      response.body.error,
      /^Invalid postTrack request: data must have required property/,
    );
    assert.deepEqual(savedPosts, []);
  });

  it('accepts fields of the maximum length', async () => {
    await postTrackRequest({
      ...validBody,
      title: 'a'.repeat(200),
      description: 'b'.repeat(5000),
    }).expect(200);

    assert.equal(savedPosts[0].name.length, 200);
    assert.equal(savedPosts[0].text.length, 5000);
  });

  /** @type {Array<[string, object, RegExp]>} */
  const invalidFields = [
    ['an empty title', { title: ' ' }, /title is empty/],
    ['a title that is too long', { title: 'a'.repeat(201) }, /title.* 200 /],
    [
      'a description that is too long',
      { description: 'a'.repeat(5001) },
      /description.* 5000 /,
    ],
    [
      'a url that is too long',
      { url: `${validBody.url}&a=${'a'.repeat(2000)}` },
      /url.* 2000 /,
    ],
    [
      'a thumbnail that is too long',
      { thumbnail: `https://example.com/${'a'.repeat(2000)}` },
      /thumbnail.* 2000 /,
    ],
    ['a thumbnail that is not a url', { thumbnail: 'dummy' }, /https:\/\//],
    [
      'a thumbnail that is not served over https',
      { thumbnail: 'http://example.com/a.jpg' },
      /https:\/\//,
    ],
    [
      'a thumbnail that contains code',
      { thumbnail: 'javascript:alert(1)' },
      /https:\/\//,
    ],
  ];
  for (const [description, fields, expectedError] of invalidFields) {
    it(`rejects ${description}`, async () => {
      const response = await postTrackRequest({
        ...validBody,
        ...fields,
      }).expect(400);

      assert.match(response.body.error, expectedError);
      assert.deepEqual(savedPosts, []);
    });
  }

  it('saves the url of the thumbnail', async () => {
    const thumbnail = 'https://img.youtube.com/vi/0Py06HxGqdk/hqdefault.jpg';
    await postTrackRequest({ ...validBody, thumbnail }).expect(200);

    assert.equal(savedPosts[0].img, thumbnail);
  });

  it('encodes characters of the thumbnail that could be interpreted as CSS or HTML', async () => {
    await postTrackRequest({
      ...validBody,
      thumbnail: `https://example.com/a');"<b>?c=');"<d>#e=');"<f>`,
    }).expect(200);

    assert.match(savedPosts[0].img, /^https:\/\/example\.com\/a%27%29/);
    assert.doesNotMatch(savedPosts[0].img, /['"()<>\s\\]/);
  });

  for (const thumbnail of [null, '']) {
    it(`accepts ${JSON.stringify(thumbnail)} as thumbnail, for tracks without image`, async () => {
      await postTrackRequest({ ...validBody, thumbnail }).expect(200);

      assert.equal(savedPosts[0].img, undefined);
    });
  }

  const acceptedUrls = {
    'https://youtube.com/watch?v=0Py06HxGqdk': '/yt/0Py06HxGqdk',
    'https://www.youtube.com/watch?list=abc&v=0Py06HxGqdk': '/yt/0Py06HxGqdk',
    'https://youtu.be/0Py06HxGqdk?si=abc': '/yt/0Py06HxGqdk',
    'https://soundcloud.com/some-artist/some_track':
      '/sc/some-artist/some_track',
    'https://soundcloud.com/artist/track/?si=abc&utm_source=x':
      '/sc/artist/track',
    'https://m.soundcloud.com/artist/track': '/sc/artist/track',
    'https://soundcloud.com/artist/track?in=artist/sets/playlist':
      '/sc/artist/track',
    'https://soundcloud.com/artist/likes-you': '/sc/artist/likes-you',
    'https://vimeo.com/46314116': '/vi/46314116',
    'https://www.vimeo.com/46314116/?share=copy': '/vi/46314116',
    'https://www.dailymotion.com/video/x8abcd1?playlist=x1': '/dm/x8abcd1',
    'https://www.dailymotion.com/embed/video/x8abcd1': '/dm/x8abcd1',
    'https://dai.ly/x8abcd1': '/dm/x8abcd1',
  };
  for (const [url, eId] of Object.entries(acceptedUrls)) {
    it(`accepts ${url}`, async () => {
      await postTrackRequest({ ...validBody, url }).expect(200);

      assert.equal(savedPosts[0].eId, eId);
    });
  }

  const rejectedUrls = [
    'dummy',
    'https://soundcloud.com/artist',
    'https://soundcloud.com/artist/',
    'https://soundcloud.com/artist/tracks',
    'https://soundcloud.com/artist/Sets/',
    'https://soundcloud.com/artist/sets/playlist',
    'https://soundcloud.com/artist/track/s-secret',
    'https://on.soundcloud.com/abcd',
    'https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/123',
    'https://vimeo.com/some-user',
    'https://www.dailymotion.com/playlist/x1',
    'https://www.jamendo.com/track/123/title',
    'https://www.deezer.com/track/123',
    'https://open.spotify.com/track/123',
    'https://artist.bandcamp.com/track/title',
    'https://example.com/track.mp3',
  ];
  for (const url of rejectedUrls) {
    it(`rejects ${url}`, async () => {
      const response = await postTrackRequest({ ...validBody, url }).expect(
        400,
      );

      assert.match(
        response.body.error,
        /^unsupported url: .* URL of a track from YouTube, SoundCloud, Vimeo, Dailymotion\./,
      );
      assert.deepEqual(savedPosts, []);
    });
  }

  it('returns 500 without details when the track cannot be saved', async () => {
    api.stub(postModel, 'savePost', (post, callback) => callback());

    const response = await postTrackRequest(validBody).expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });
});
