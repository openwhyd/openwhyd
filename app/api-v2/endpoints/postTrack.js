// @ts-check

const config = require('../../models/config.js');
const postModel = require('../../models/post.js');
const { makeLoggedUnexpectedError } = require('../errors.js');
const { ErrorWithStatusCode } = require('../../lib/ErrorWithStatusCode.js');

/**
 * Thumbnails are included in our pages (HTML attributes and CSS) => don't store arbitrary values.
 * @param {string} thumbnail
 * @returns {string} normalized URL
 */
function normalizeThumbnailUrl(thumbnail) {
  const url = URL.canParse(thumbnail) ? new URL(thumbnail) : null;
  if (url?.protocol !== 'https:') {
    throw new ErrorWithStatusCode(
      400,
      'invalid parameter: thumbnail must be the URL of an image, starting with https://',
    );
  }
  // URL() already encodes the other characters that could end a CSS url() or a HTML attribute
  return url.href.replace(
    /['()\\]/g,
    (char) => `%${char.codePointAt(0).toString(16)}`,
  );
}

/**
 * @type {import('../../domain/api/Features.js').PostTrack}
 */
async function postTrack(user, postTrackRequest) {
  const title = postTrackRequest.title.trim();
  if (!title) {
    throw new ErrorWithStatusCode(400, 'invalid parameter: title is empty');
  }

  const img = postTrackRequest.thumbnail
    ? normalizeThumbnailUrl(postTrackRequest.thumbnail)
    : undefined;

  // validate destination playlist if specified
  /** @type {{ id: number, name: string } | undefined} */
  let pl;
  if (postTrackRequest.toPlaylistId != null) {
    const playlist = user.playlists?.find(
      (p) => p.id === postTrackRequest.toPlaylistId,
    );
    if (!playlist) {
      throw new ErrorWithStatusCode(
        400,
        `playlist not found: ${postTrackRequest.toPlaylistId}`,
      );
    }
    pl = { id: playlist.id, name: playlist.name };
  }

  // extract the youtube video id from the URL
  const eId = config.translateUrlToEid(postTrackRequest.url);
  if (!eId || !eId.startsWith('/yt/'))
    throw new ErrorWithStatusCode(
      400,
      `unsupported url: ${postTrackRequest.url}. Please provide the URL of a track from YouTube. Other platforms supported by Openwhyd are not accepted by this endpoint yet.`,
    );
  console.log(`/api/v2/postTrack, embed id: ${eId}`);

  // create document to be stored in DB
  const postDocument = {
    uId: user.id,
    uNm: user.name,
    eId,
    name: title,
    img,
    text: postTrackRequest.description,
    ...(pl ? { pl } : {}),
  };
  console.log(`/api/v2/postTrack doc:`, JSON.stringify(postDocument));

  // store the post in DB + search index
  const posted = await new Promise((resolve, reject) =>
    postModel.savePost(
      postDocument,
      (res) =>
        res
          ? resolve(res)
          : reject(
              makeLoggedUnexpectedError(),
            ) /* savePost() logs database errors */,
    ),
  );
  return { url: `${process.env.WHYD_URL_PREFIX}/c/${posted._id}` };
}

/** @type {import('../types.ts').Endpoint<import('../../domain/api/Features.js').PostTrackRequest>} */
module.exports = {
  name: 'postTrack',
  scope: 'post:track',
  maxRequestsPerMinute: 12,
  requestSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', maxLength: 2000 },
      title: { type: 'string', maxLength: 200 },
      thumbnail: { type: 'string', maxLength: 2000, nullable: true },
      description: { type: 'string', maxLength: 5000, nullable: true },
      toPlaylistId: { type: 'number', nullable: true },
    },
    required: ['url', 'title'],
    additionalProperties: false,
  },
  handler: postTrack,
};
