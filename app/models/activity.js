// @ts-check

/**
 * activity model
 * @author adrienjoly, whyd
 **/

const mongodb = require('../models/mongodb.js');
const followModel = require('../models/follow.js');

const ObjectId = mongodb.ObjectId;

const DEFAULT_LIMIT_HISTORY = 10;

function getCol() {
  return mongodb.collections['activity'];
}

// primitives

/** Callers must handle the rejection of the returned promise. */
exports.fetch = async function (q, options) {
  options = options || {};
  if (options.after) q._id = { $lt: ObjectId('' + options.after) };
  if (options.until)
    q._id = { $gt: mongodb.ObjectId(mongodb.dateToHexObjectId(options.until)) };
  options.sort = options.sort || [['_id', 'desc']];
  return getCol().find(q, options).toArray();
};

/** Callers must handle the rejection of the returned promise. */
exports.add = async function (d) {
  if (d && d.like && d.like.pId) d.like.pId = '' + d.like.pId;
  return getCol().insertOne(d);
};

/** Callers must handle the rejection of the returned promise. */
exports.remove = async function (q) {
  return getCol().deleteOne(q);
};

// fetch helpers

/** Callers must handle the rejection of the returned promise. */
exports.fetchLikersOfUser = async function (uid, options) {
  return exports.fetch({ 'like.id': '' + uid }, options);
};

/**
 * Callers must handle the rejection of the returned promise.
 * @returns {Promise<{ activities: any[], hasMore: boolean }>}
 */
exports.fetchHistoryFromUidList = async function (uidList, options) {
  options = options || {};
  const limit = options.limit || DEFAULT_LIMIT_HISTORY;
  options.limit = limit + 1;
  const q = { id: { $in: uidList } };
  if (options.likesOnly) q.like = { $exists: true };
  const activities = await exports.fetch(q, options);
  if (!options.likesOnly) {
    options.fromUId = uidList;
    const subscriptions = await followModel.fetchSubscriptionHistory(options);
    for (const { _id, uId, uNm, tId, tNm } of subscriptions)
      activities.push({
        _id,
        id: uId,
        name: uNm,
        subscription: { id: tId, name: tNm },
      });
  }
  // sort by _id
  activities.sort(
    (a, b) => b._id.getTimestamp().getTime() - a._id.getTimestamp().getTime(),
  );
  return {
    activities: activities.slice(0, limit),
    hasMore: activities.length > limit,
  };
};

// update helpers

/** Callers must handle the rejection of the returned promise. */
exports.addLikeByPost = async function (post, liker) {
  if (!post) throw new Error('post not found');
  return exports.add({
    id: liker.id,
    name: liker.name,
    like: { pId: post._id, id: post.uId, name: post.uNm },
  });
};

/** Callers must handle the rejection of the returned promise. */
exports.removeLike = async function (pId, likerUid) {
  return exports.remove({ 'like.pId': pId, id: '' + likerUid });
};
