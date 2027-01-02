// @ts-check

/**
 * "follow" model, for subscriptions
 * @author adrienjoly, whyd
 **/

const snip = require('../snip.js');
const mongodb = require('./mongodb.js');
const { logError } = require('../lib/log-error.js');
const ObjectId = mongodb.ObjectId;

const COLNAME = 'follow';
const HISTORY_LIMIT = 20;

// utility functions

function transformSubscriptionArray(results) {
  if (results)
    for (const i in results)
      results[i] = {
        id: ('' + results[i].tId).replace('/u/', ''),
        name: results[i].tNm,
      };
  return results;
}

function transformSubscriberArray(results) {
  if (results)
    for (const i in results)
      results[i] = {
        id: /*"/u/" +*/ '' + results[i].uId,
        name: results[i].uNm,
      };
  return results;
}

/** Callers must handle the rejection of the returned promise: `callback` is not called if the query fails. */
async function fetchArray(
  query = {},
  options = undefined,
  callback = undefined,
) {
  if (typeof query.uId == 'string' && query.uId.indexOf('/u/') == 0)
    console.error('warning: found uId with /u/ prefix');
  if (typeof query.tId == 'string' && query.tId.indexOf('/u/') == 0)
    console.error('warning: found tId with /u/ prefix');
  if (query.uId?.generationTime) query.uId = '' + query.uId;
  if (query.tId?.generationTime) query.tId = '' + query.tId;
  const { fields } = options ?? {};
  if (options) delete options.fields;
  const results = await mongodb.collections[COLNAME].find(query, options || {})
    .project(fields ?? {})
    .toArray();
  callback?.(results);
  return results;
}

exports.get = function (followObj, dbHandler) {
  mongodb.collections[COLNAME].findOne(followObj).then(
    (res) => dbHandler(null, res),
    (err) => dbHandler(err),
  );
};

exports.add = function (followObj, dbHandler) {
  const req = {
    uId: followObj.uId,
    tId: followObj.tId,
  };
  const collection = mongodb.collections[COLNAME];
  collection.updateOne(req, { $set: followObj }, { upsert: true }).then(
    () =>
      collection.findOne(req).then(
        (res) => dbHandler(null, res),
        (err) => dbHandler(err),
      ),
    (err) => dbHandler(err),
  );
};

exports.fetch = function (q, options, callback) {
  return fetchArray(q, options, callback);
};

exports.remove = function (uId, tId, dbHandler) {
  mongodb.collections[COLNAME].deleteOne({ uId: uId, tId: tId }).then(
    (res) => dbHandler(null, res),
    (err) => dbHandler(err),
  );
};

/** Calls `cb` with undefined if the query fails: the error is logged. */
function count(query, cb) {
  mongodb.collections[COLNAME].countDocuments(query).then(
    (res) => cb(res),
    (err) => {
      logError(`[follow] count, query: ${JSON.stringify(query)}`, err);
      cb(undefined);
    },
  );
}

exports.countSubscriptions = (uId, cb) => count({ uId: '' + uId }, cb);

exports.countSubscribers = (uId, cb) => count({ tId: '' + uId }, cb);

/** Callers must handle the rejection of the returned promise: `callback` is not called if a query fails. */
exports.fetchUserSubscriptions = async function (uid, callback) {
  const options = { sort: [['_id', 'desc']] };
  const [subscriptions, subscribers] = await Promise.all([
    fetchArray({ uId: uid }, { ...options }),
    fetchArray({ tId: uid }, { ...options }),
  ]);
  const result = {
    subscriptions: transformSubscriptionArray(subscriptions),
    subscribers: transformSubscriberArray(subscribers),
  };
  callback?.(result);
  return result;
};

// HELPERS

/** Callers must handle the rejection of the returned promise: `callback` is not called if the query fails. */
exports.fetchSubscriptionSet = async function (uid, callback = undefined) {
  const subscriptions = await fetchArray(
    { uId: uid },
    { fields: { _id: 0, tId: 1 } },
  );
  const subscriptionSet = snip.objArrayToSet(subscriptions, 'tId');
  callback?.(subscriptionSet);
  return subscriptionSet;
};

/** Callers must handle the rejection of the returned promise: `callback` is not called if the query fails. */
exports.fetchSubscriptionArray = async function (uid, callback = undefined) {
  const subscriptions = await fetchArray(
    { uId: uid },
    { fields: { _id: 0, tId: 1 } },
  );
  const uidList = subscriptions.map(({ tId }) => tId);
  callback?.(uidList);
  return uidList;
};

/** Callers must handle the rejection of the returned promise: `callback` is not called if the query fails. */
exports.fetchSubscriptionHistory = async function (
  options,
  callback = undefined,
) {
  options = options || {};
  const q = {};
  if (options.fromUId) q.uId = { $in: options.fromUId };
  else if (options.toUId) {
    q.uId = { $ne: '' + options.toUId };
    q.tId = '' + options.toUId;
  }
  if (typeof options.excludeTids == 'object')
    q.tId = { $nin: options.excludeTids };
  if (typeof options.excludeCtx == 'string')
    q.ctx = { $nin: [options.excludeCtx] };
  if (options.after) q._id = { $lt: ObjectId('' + options.after) };
  else if (options.until)
    q._id = { $gt: mongodb.ObjectId(mongodb.dateToHexObjectId(options.until)) };
  return fetchArray(
    q,
    { sort: [['_id', 'desc']], limit: options.limit || HISTORY_LIMIT },
    callback,
  );
};

exports.fetchFollowing = function (uId, options, cb) {
  options = options || {};
  options.sort = options.sort || [['_id', 'desc']];
  options.fields = options.fields || { _id: 0, tId: 1, tNm: 1 };
  options.limit = options.limit || 50;
  return fetchArray({ uId: uId }, options, cb);
};

exports.fetchFollowers = function (uId, options, cb) {
  options = options || {};
  options.sort = options.sort || [['_id', 'desc']];
  options.fields = options.fields || { _id: 0, uId: 1, uNm: 1 };
  options.limit = options.limit || 50;
  return fetchArray({ tId: uId }, options, cb);
};
