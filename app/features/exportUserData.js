//@ts-check

const { ObjectId } = require('mongodb');

// passwords and tokens must not be exported
const SECRET_USER_FIELDS = ['pwd', 'md5', 'fbTok', 'twTok', 'twSec', 'lastFm'];

/**
 * Data that belongs to a user, i.e. that is exported and deleted with their account.
 * @param {string} uId
 * @returns {Record<string, object>} MongoDB query, per collection
 */
const getOwnedDocsQueries = (uId) => ({
  post: { uId },
  comment: { uId },
  follow: { $or: [{ uId }, { tId: uId }] },
  activity: { $or: [{ id: uId }, { 'like.id': uId }] }, // likes given and received
  invite: { iBy: uId },
});

exports.getOwnedDocsQueries = getOwnedDocsQueries;

/**
 * @param {Record<string, import('mongodb').Collection<any>>} collections
 * @param {string} uId
 * @returns {Promise<object | null>} data that can be serialized to JSON, or null if the user does not exist
 */
exports.exportUserData = async (collections, uId) => {
  const user = await collections.user.findOne({ _id: new ObjectId(uId) });
  if (!user) return null;

  const { pl: playlists = [], ...profile } = user;
  for (const field of SECRET_USER_FIELDS) delete profile[field];

  const queries = getOwnedDocsQueries(uId);
  const find = (collection) =>
    collections[collection].find(queries[collection]).toArray();
  const follows = await find('follow');
  const likes = await find('activity');

  return {
    exportedAt: new Date(),
    profile,
    playlists,
    tracks: await find('post'),
    likedTracks: await collections.post
      .find({ lov: uId })
      .project({ name: 1, eId: 1, uId: 1, uNm: 1 })
      .toArray(),
    comments: await find('comment'),
    subscriptions: follows.filter((follow) => follow.uId === uId),
    subscribers: follows.filter((follow) => follow.tId === uId),
    likesGiven: likes.filter(({ id }) => id === uId), // includes likes of deleted tracks
    likesReceived: likes.filter(({ like }) => like?.id === uId),
    // the _id of an invite is a secret code that allows to sign up => not exported
    invites: await collections.invite
      .find(queries.invite)
      .project({ _id: 0 })
      .toArray(),
  };
};
