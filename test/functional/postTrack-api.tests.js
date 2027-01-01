// @ts-check

// $ npx mocha test/functional/postTrack-api.tests.js --exit

const assert = require('node:assert');

const {
  setupApiV2,
  itBehavesLikeAnApiV2Endpoint,
} = require('./helpers/apiV2.js');
const { UNEXPECTED_ERROR } = require('../../app/api-v2/errors.js');
const config = require('../../app/models/config.js');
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
    api.stub(config, 'translateUrlToEid', () => '/yt/0Py06HxGqdk');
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

  it('returns 400 when the url is not supported', async () => {
    api.stub(config, 'translateUrlToEid', () => undefined);

    const response = await postTrackRequest(validBody).expect(400);

    assert.match(response.body.error, /URL of a track from YouTube/);
    assert.deepEqual(savedPosts, []);
  });

  it('returns 500 without details when the track cannot be saved', async () => {
    api.stub(postModel, 'savePost', (post, callback) => callback());

    const response = await postTrackRequest(validBody).expect(500);

    assert.equal(response.body.error, UNEXPECTED_ERROR);
  });
});
