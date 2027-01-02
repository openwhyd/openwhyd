// @ts-check

/**
 * post model
 * @author adrienjoly, whyd
 **/

const mongodb = require('./mongodb.js');
const ObjectId = mongodb.ObjectId;
const db = mongodb.collections;

const snip = require('../snip.js');
const notif = require('../models/notif.js');
const searchModel = require('../models/search.js');
const activityModel = require('../models/activity.js');
const notifModel = require('../models/notif.js');
const userModel = require('./user.js'); // don't destructure it: its exports may not be defined yet, because of a circular dependency
const assert = require('node:assert');
const { logError } = require('../lib/log-error.js');

const NB_POSTS = process.appParams?.nbPostsPerNewsfeedPage;
const MAX_NB_POSTS = 200;
const MAX_NB_POSTS_JSON = 200_000; // higher cap for JSON requests (e.g. m.openwhyd.org), which are cheap to serve // upper bound for client-provided limits, to prevent memory/CPU exhaustion

/** Parses a client-provided limit, and caps it to MAX_NB_POSTS (or MAX_NB_POSTS_JSON if `isJson` is true). */
const sanitizeLimit = (limit, isJson = false) =>
  Math.min(
    Number.parseInt(limit, 10) || NB_POSTS,
    isJson ? MAX_NB_POSTS_JSON : MAX_NB_POSTS,
  );

const DEFAULT_SORT = /** @type const */ ({ _id: 'desc' }); // descending _id => antichronological order

const playlistSort = {
  sort: [
    ['order', 'asc'],
    ['_id', 'desc'],
  ],
};

function processPosts(results) {
  for (const i in results) results[i].lov = results[i].lov || [];
  return results;
}

// core functions

exports.count = function (q, o, cb) {
  mongodb.collections['post'].countDocuments(q, o || {}).then(
    (res) => cb(null, res),
    (err) => cb(err),
  );
};

function processAdvQuery(query, params, options) {
  query = query || {};
  params = params || {};
  options = options || {};
  params.limit = sanitizeLimit(options.limit, options.isJson) + 1;
  if (options.before != null) {
    if (mongodb.isObjectId(options.before))
      query._id = { $gt: ObjectId('' + options.before) };
    else if (!isNaN(parseInt(options.before)))
      //if (params.sort == playlistSort.sort)
      query.order = { $lt: parseInt(options.before) };
  }
  if (options.after != null) {
    if (mongodb.isObjectId(options.after))
      query._id = { $lt: ObjectId('' + options.after) };
    else if (!isNaN(parseInt(options.after)))
      //if (params.sort == playlistSort.sort)
      query.order = { $gt: parseInt(options.after) };
  }
  if (options.until)
    query._id = {
      $gt: mongodb.ObjectId(mongodb.dateToHexObjectId(options.until)),
    };
  if (!params.sort) params.sort = [/*['rTm','desc'],*/ ['_id', 'desc']]; // by default
}

// called by `/all` route, among others
exports.fetchPosts = async function (query, params, options, handler) {
  params = params || {};
  processAdvQuery(query, params, options);
  const { fields } = params ?? {};
  if (params) delete params.fields;
  let results = [];
  try {
    results = await mongodb.collections['post']
      .find(query, params)
      .project(fields ?? {})
      .toArray();
  } catch (err) {
    console.error(
      'model.fetchPosts ERROR on query',
      query,
      'with params',
      params,
      ':',
      err,
    );
  }
  processPosts(results);
  handler(results);
};

// more specific functions

exports.fetchAll = function (handler, after, limit) {
  console.log('post.fetchAll... after=', after);
  return exports.fetchPosts(
    {},
    {},
    { limit: limit, after: after /*, before:before*/ },
    handler,
  );
};

exports.fetchByAuthorsOld = function (uidList, options, handler) {
  console.log('post.fetchByAuthors...');
  const query = {
    uId: { $in: uidList },
    'repost.uId': { $nin: uidList },
  };
  return exports.fetchPosts(
    query,
    {},
    { after: options.after, before: options.before, limit: options.limit },
    handler,
  );
};

// called by /stream endpoint, among others
exports.fetchByAuthors = async function (uidList, options, cb) {
  const posts = [],
    query = { uId: uidList.length > 1 ? { $in: uidList } : uidList[0] },
    uidSet = snip.arrayToSet(uidList);
  const _params = {}; //{after:options.after, before:options.before, limit:(options.limit || NB_POSTS) + 1};
  processAdvQuery(query, _params, {
    after: options.after,
    before: options.before,
    limit: options.limit,
  });

  // we may exclude some documents from the cursor => don't pass limit to find()
  const nbRequestedPosts = sanitizeLimit(options.limit, options.isJson) + 1;

  const cursor = mongodb.collections['post'].find(query).sort(DEFAULT_SORT);
  try {
    while ((await cursor.hasNext()) && posts.length < nbRequestedPosts) {
      const post = await cursor.next();
      if (post && !post.error && !uidSet[(post.repost || {}).uId]) {
        posts.push(post);
      }
    }
  } catch (err) {
    console.error('Error in fetchByAuthors:', err);
  }
  await cursor.close();
  cb(processPosts(posts));
};

exports.fetchRepostsFromMe = function (uid, options, handler) {
  console.log('post.fetchRepostsFromMe...');
  const query = {
    uId: { $nin: ['' + uid] },
    'repost.uId': '' + uid,
  };
  return exports.fetchPosts(
    query,
    {},
    {
      after: options.after,
      before: options.before,
      limit: options.limit,
      until: options.until,
    },
    handler,
  );
};

exports.countUserPosts = function (uid, handler) {
  mongodb.collections['post'].countDocuments({ uId: uid }).then(
    (res) => handler(res),
    (err) => {
      console.trace('countUserPosts', err);
      handler();
    },
  );
};

exports.model = exports;

// used by apiPost (for loves)
exports.fetchPostById = function (pId, handler) {
  mongodb.collections['post'].findOne({ _id: ObjectId('' + pId) }).then(
    (res) => handler(res),
    (err) => {
      logError(`[post] fetchPostById, pId: ${pId}`, err);
      handler();
    },
  );
};

exports.isPostLovedByUid = function (pId, uId, handler) {
  exports.fetchPostById(pId, function (post) {
    handler(post ? snip.arrayHas(post.lov, uId) : false, post);
  });
};

/** @param {import('mongodb').Collection} collection */
async function setPostLove(collection, pId, uId, state, handler) {
  const update = state
    ? { $push: { lov: '' + uId } }
    : { $pull: { lov: '' + uId } };
  await collection.updateOne({ _id: ObjectId('' + pId) }, update);
  const post = await collection.findOne({ _id: ObjectId('' + pId) });
  if (post && String(uId) !== String(post.uId)) {
    const action = state ? 'love' : 'unlove';
    // let the promise run in the background => no await, but don't crash the server on failure
    notif[action](uId, post).catch((err) =>
      console.error(
        `notif.${action} failed for pId ${pId}, uId ${uId}: ${err}`,
      ),
    );
  }
  handler?.(post);
  // let the promise run in the background => no await
  updateLikeActivity(post, pId, uId, state).catch((err) =>
    logError(`[post] updateLikeActivity, uId: ${uId}, pId: ${pId}`, err),
  );
}

async function updateLikeActivity(post, pId, uId, state) {
  if (!state) await activityModel.removeLike(pId, uId);
  else if (post) {
    const name = await userModel.fetchUserNameById(uId);
    await activityModel.addLikeByPost(post, { id: uId, name });
  }
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.lovePost = (pId, uId, handler) =>
  setPostLove(mongodb.collections['post'], pId, uId, true, handler);

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.unlovePost = (pId, uId, handler) =>
  setPostLove(mongodb.collections['post'], pId, uId, false, handler);

exports.countLovedPosts = function (uid, callback) {
  db['post'].countDocuments({ lov: '' + uid }).then(
    (res) => callback(res),
    (err) => {
      console.trace('countLovedPosts', err);
      callback();
    },
  );
};

/** Notifies users in the background. */
function notifyMentionedUsers(post) {
  const comment = { uId: post.uId, uNm: post.uNm };
  for (const mentionedUid of snip.extractMentions(post.text))
    notifModel
      .mention(post, comment, mentionedUid)
      .catch((err) =>
        logError(
          `[post] notify mentioned user ${mentionedUid}, pId: ${post._id}`,
          err,
        ),
      );
}

/**
 * The eId of audio files and streams includes their URL => don't log its parameters, which may contain credentials.
 * @param {unknown} eId
 */
function getLoggableEid(eId) {
  return typeof eId === 'string' ? eId.split(/[?#]/)[0] : undefined;
}

/** @returns {Promise<any>} the post, or a falsy value if it was not found or could not be fetched */
const fetchPost = (pId) =>
  new Promise((resolve) => exports.fetchPostById(pId, resolve));

/** Updates or inserts a post in the db, and returns its latest version. */
async function updateOrInsertPost(pId, postObj) {
  const collection = mongodb.collections['post'];
  if (!pId) {
    const { insertedId } = await collection.insertOne(postObj);
    // the post was saved => don't fail if it can't be fetched, otherwise users may post it again
    return (await fetchPost(insertedId)) ?? { ...postObj, _id: insertedId };
  }
  const _id = ObjectId('' + pId);
  const update = { $set: postObj };
  if (postObj.pl == null || isNaN(postObj.pl.id)) {
    delete update.$set.pl;
    update.$unset = { pl: 1 };
  }
  await collection.updateOne({ _id }, update);
  const post = await collection.findOne({ _id });
  if (!post) throw new Error('post not found');
  return post;
}

/**
 * Calls `handler` with the saved post, or without parameter if it could not be saved.
 * Callers must handle the rejection of the returned promise.
 */
exports.savePost = async function (postObj, handler) {
  const pId = postObj._id;
  if (postObj.pl && typeof postObj.pl.id !== 'number')
    postObj.pl.id = Number.parseInt('' + postObj.pl.id, 10);
  if (pId) delete postObj._id;
  let post;
  try {
    post = await updateOrInsertPost(pId, postObj);
  } catch (err) {
    logError(
      `[post] savePost, uId: ${postObj.uId}, eId: ${getLoggableEid(postObj.eId)}`,
      err,
    );
    handler();
    return;
  }
  console.log(
    '[post] savePost',
    // JSON escapes line breaks, as legacy endpoints don't validate eId
    JSON.stringify({
      uId: postObj.uId,
      eId: getLoggableEid(postObj.eId),
      pId: post._id,
    }),
  );
  searchModel.indexTyped('post', post);
  post.isNew = !pId;
  if (post.isNew) notif.post(post);
  notifyMentionedUsers(post);
  handler(post);
};

const fieldsToCopy = {
  name: true,
  eId: true,
  img: true,
  //	nbP: true
}; // => not: _id, uId, uNm, text, pl, order, repost, src, lov, nbR, nbP

/**
 * Calls `handler` with the new post, or without parameter if it could not be saved.
 * Callers must handle the rejection of the returned promise.
 */
exports.rePost = async function (pId, repostObj, handler) {
  const postObj = await fetchPost(pId);
  if (!postObj) {
    handler({ error: 'post not found' });
    return;
  }
  for (const i in fieldsToCopy)
    if (/*repostObj[i] == null &&*/ postObj[i] != null)
      repostObj[i] = postObj[i];
  repostObj.repost = { pId: pId, uId: postObj.uId, uNm: postObj.uNm };
  repostObj.lov = [];
  repostObj.nbR = 0;
  repostObj.nbP = 0;
  delete repostObj._id;
  if (repostObj.pl && typeof repostObj.pl.id !== 'number')
    repostObj.pl.id = Number.parseInt('' + repostObj.pl.id, 10);
  let post;
  try {
    post = await updateOrInsertPost(null, repostObj);
  } catch (err) {
    logError(`[post] rePost, uId: ${repostObj.uId}, pId: ${pId}`, err);
    handler();
    return;
  }
  if (String(repostObj.uId) !== String(postObj.uId)) {
    // let the promises run in the background => no await
    notif
      .repost(repostObj.uId, postObj)
      .catch((err) =>
        logError(
          `[post] notif.repost, uId: ${repostObj.uId}, pId: ${pId}`,
          err,
        ),
      );
    notif.post(postObj);
    incrRepostCounter(pId, 1);
  }
  searchModel.indexTyped('post', post);
  notifyMentionedUsers(post);
  handler(post);
};

/** Updates the number of reposts of a post, in the background. */
function incrRepostCounter(pId, increment) {
  mongodb.collections['post']
    .updateOne({ _id: ObjectId('' + pId) }, { $inc: { nbR: increment } })
    .catch((err) => logError(`[post] incrRepostCounter, pId: ${pId}`, err));
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.deletePost = async function (pId, uId, handler) {
  const q = {
    _id: ObjectId(pId),
  };
  if (uId) q.uId = uId;
  const postObj = await fetchPost(pId);
  if (!postObj) {
    handler(new Error('post not found'));
    return;
  }
  if (postObj.uId !== uId) {
    handler(new Error("can't delete another user's post"));
    return;
  }
  const result = await mongodb.collections['post'].deleteOne(q);
  searchModel.deleteDoc('post', pId);
  handler(null, result);
  if (postObj.repost) incrRepostCounter(postObj.repost.pId, -1);
};

/**
 * Increments the number of plays of a post.
 * @param {string} pId
 * @returns {Promise<any>} the updated post, or a falsy value if it was not found or could not be fetched
 */
exports.incrPlayCounter = async function (pId) {
  await mongodb.collections['post'].updateOne(
    { _id: ObjectId('' + pId) },
    { $inc: { nbP: 1 } },
  );
  return new Promise((resolve) => exports.fetchPostById(pId, resolve));
};

// wrappers for playlists

exports.fetchPlaylistPosts = function (uId, plId, options = {}, handler) {
  options = {
    limit: options.limit,
    after: options.after,
    before: options.before,
    isJson: options.isJson,
  };
  return exports.fetchPosts(
    { uId, 'pl.id': parseInt(plId) },
    playlistSort,
    options,
    handler,
  );
};

/** Callers must handle the rejection of the returned promise: `handler` is not called if the query fails. */
exports.countPlaylistPosts = async function (uId, plId, handler = undefined) {
  assert.ok(uId, 'countPlaylistPosts: uId is required');
  const nbPosts = await db['post'].countDocuments({
    uId,
    'pl.id': parseInt(plId, 10),
  });
  handler?.(nbPosts);
  return nbPosts;
};

exports.setPlaylist = function (uId, plId, plName, handler) {
  const criteria = {
    uId: uId,
    'pl.id': parseInt(plId),
  };
  const update = { $set: { pl: { id: parseInt(plId), name: plName } } };
  mongodb.collections['post'].updateMany(criteria, update).then(
    (res) => handler?.(res),
    (err) => {
      console.trace('post.setPlaylist =>', err);
      handler?.();
    },
  );
};

/** Delete a user's playlist */
exports.unsetPlaylist = function (uId, plId, handler) {
  const criteria = {
    uId: uId,
    'pl.id': parseInt(plId),
  };
  const update = { $unset: { pl: 1 } };
  mongodb.collections['post'].updateMany(criteria, update).then(
    (res) => handler?.(res),
    (err) => {
      console.trace('post.unsetPlaylist =>', err);
      handler?.();
    },
  );
};

exports.setPlaylistOrder = function (uId, plId, order = [], handler) {
  const collection = mongodb.collections['post'];
  function next(err) {
    if (err) console.trace('setPlaylistOrder error', err);
    if (!order.length) handler({ ok: 1 });
    else {
      const post = {
        _id: ObjectId('' + order.pop()),
        uId: uId,
        'pl.id': parseInt(plId),
      };
      collection.updateOne(post, { $set: { order: order.length } }).then(
        () => next(null),
        (err) => next(err),
      );
    }
  }
  next();
};
