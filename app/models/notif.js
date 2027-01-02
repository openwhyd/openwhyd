// @ts-check

/**
 * notif model
 * stores and retrieves user notifications, and send emails when required
 * @author adrienjoly, whyd
 **/

const snip = require('../snip.js');
const mongodb = require('./mongodb.js');
const config = require('../models/config.js');
const notifEmails = require('../models/notifEmails.js');
const userModel = require('./user.js');
const { logError } = require('../lib/log-error.js');

exports.userNotifsCache = {}; // uId -> { t, notifs: [pId, topic, t, lastAuthor, n] }

/**
 * Notifications being fetched from the db, by user id.
 * @type {Map<string, Promise<any[]>>}
 */
const pendingFetches = new Map();

const db = mongodb.collections;

/**
  NOTIF COLLECTION MODEL

  .t:   timestamp of the notification (in seconds)
  .uId: list of recipients of the notification
  .uIdLast: id of last user who emitted this notification
  ._id: id of the post
  	- "/u/<uId>" => subscription
  	- "<pId>/loves" =>
  		.n = number of likes received on this post (.uId == <pId>.uId)
  		.lov = list of users who loved this post
  	- "<pId>/reposts" =>
  		.n = number of reposts of this post (.uId == <pId>.uId)
  		.reposters = list of users who reposted this post
  	- "<pId>/comments" =>
  		.n = number of reposts of this post (.uId == <pId>.uId)
  	- "<pId>/mentions" ...
  	- "<pId>/replies" ...

  .eId: post's content identifier
  .name: post's content name
  .img: post's content thumb image url

  .html: html code of the notification
  .href: href url of the notification

**/

// private functions

function cacheUserNotifs(uId, notifs) {
  exports.userNotifsCache[uId] = { t: new Date(), notifs: notifs };
}

function invalidateUserNotifsCache(uId) {
  for (const id of uId.splice ? uId : [uId]) {
    delete exports.userNotifsCache['' + id]; // => force fetch on next request
    pendingFetches.delete('' + id); // its result may be outdated already
  }
}

function detectTo(p) {
  for (const i in p) {
    const uId = (p[i] || {}).uId;
    const to = ((uId || {}).$each || [uId])[0];
    if (to) return to;
  }
}

// Callers of these functions must handle the rejection of the returned promise.

async function updateNotif(q, p) {
  q = q || {};
  p = p || {};
  p.$set = p.$set || {};
  p.$set.t = Math.round(Date.now() / 1000);
  const to = detectTo(p);
  try {
    await db['notif'].updateOne(q, p, { upsert: true });
  } finally {
    invalidateUserNotifsCache(to); // author will be invalidated later by clearUserNotifsForPost()
  }
}

/** @returns {Promise<any>} the inserted notification */
async function insertNotif(to, p) {
  p = p || {};
  p.t = Math.round(Date.now() / 1000);
  p.uId = to.splice ? to : ['' + to];
  try {
    const { insertedId } = await db['notif'].insertOne(p);
    return { ...p, _id: insertedId };
  } finally {
    invalidateUserNotifsCache(to); // author will be invalidated later by clearUserNotifsForPost()
  }
}

async function pushNotif(to, q, set, push) {
  set = set || {};
  set.t = Math.round(Date.now() / 1000);
  if (!(push || {}).uId) set.uId = ['' + to];
  const p = { $set: set };
  if (push) p.$push = push;
  try {
    await db['notif'].updateOne(q, p, { upsert: true });
  } finally {
    invalidateUserNotifsCache(to); // author will be invalidated later by clearUserNotifsForPost()
  }
}

function makeLink(text, url) {
  url; // just to ignore ts(6133): 'url' is declared but its value is never read.
  //return "<a href='" + url + "'>" + snip.htmlEntities(text) + "</a>";
  return '<span>' + snip.htmlEntities(text) + '</span>';
}

// main methods

const extractObjectID = (str) => str.match(/[0-9a-f]{24}/)[0];

/** Callers must handle the rejection of the returned promise. */
exports.clearUserNotifsForPost = async function (uId, pId) {
  if (!uId || !pId) return;
  const idList = [pId];
  try {
    idList.push(
      mongodb.ObjectId(
        typeof pId === 'string'
          ? extractObjectID(pId) // strip the eventual "/u/" prefix or "/reposts" suffix (e.g. in notif-tests.js)
          : pId,
      ),
    );
  } catch (e) {
    logError(`[notif] clearUserNotifsForPost, uId: ${uId}, pId: ${pId}`, e);
  }
  try {
    await db['notif'].updateOne(
      { _id: { $in: idList } },
      { $pull: { uId: uId } },
    );
    // remove documents with empty uid
    await db['notif'].deleteMany({ _id: { $in: idList }, uId: { $size: 0 } });
  } finally {
    invalidateUserNotifsCache(uId);
  }
};

/** WARNING: for automated tests only. */
exports.clearAllNotifs = () =>
  db['notif'].deleteMany({}).then(() => {
    exports.clearNotifsCache();
  });

/** Force fetching the notifications of all users on their next request. */
exports.clearNotifsCache = () => {
  exports.userNotifsCache = {};
  pendingFetches.clear();
};

/** @param {string} uId */
exports.clearUserNotifs = async function (uId, cb) {
  if (!uId) return cb?.({ error: 'missing uId' });
  const idsToRemove = [];
  // delete records that were only associated to that user
  // note: we may delete those in one command, using https://www.mongodb.com/docs/manual/tutorial/query-arrays/#query-an-array-by-array-length
  await db['notif']
    .find({ uId: uId }, { limit: 1000 })
    .project({ uId: 1 })
    .forEach((item) => {
      // reminder: item.uId is an array of user ids
      if (item && item.uId.length === 1) idsToRemove.push(item._id);
    });
  await db['notif'].deleteMany({ _id: { $in: idsToRemove } });
  // ...then, remove the user from remaining records
  // @ts-ignore ts(2322), Type 'string' is not assignable to type 'never', cf https://www.mongodb.com/community/forums/t/type-objectid-is-not-assignable-to-type-never/139699
  await db['notif'].updateMany({ uId: uId }, { $pull: { uId: uId } });
  invalidateUserNotifsCache(uId);
  cb && cb();
};

exports.fetchAllNotifs = () => db['notif'].find().toArray();

/** @param {string} uId */
async function fetchUserNotifs(uId) {
  const results = await db['notif']
    .find({ uId: uId }, { sort: ['t', 'desc'] })
    .toArray();

  // fetch all authors at once: some users have thousands of notifications
  const authorIds = new Set(results.map(({ uIdLast }) => '' + uIdLast));
  const authors = await userModel.fetchUserNamesByIds([...authorIds]);
  const authorById = new Map(authors.map((author) => [author.id, author]));

  const notifs = [];

  for (const i in results) {
    let n = 0;
    if (('' + results[i]._id).endsWith('/loves')) n = results[i].n;
    else for (const j in results[i].uId) if (results[i].uId[j] == uId) n++;
    const lastAuthor = authorById.get('' + results[i].uIdLast);
    notifs.push({
      type: results[i].type,
      pId: '' + results[i]._id,
      track: {
        eId: results[i].eId,
        name: results[i].name,
        img: config.imgUrl(results[i].img),
      },
      t: new Date(results[i].t * 1000),
      lastAuthor: { id: lastAuthor?.id, name: lastAuthor?.name },
      n: n,
      img: results[i].img,
      html: results[i].html,
      href: results[i].href,
    });
  }

  return notifs;
}

/**
 * Fetch the notifications of a user, then cache them.
 * Simultaneous calls for the same user share the same fetch.
 * @param {string} uId
 */
function fetchAndCacheUserNotifs(uId) {
  const key = '' + uId;
  const alreadyPending = pendingFetches.get(key);
  if (alreadyPending !== undefined) return alreadyPending;

  const fetching = fetchUserNotifs(uId);
  pendingFetches.set(key, fetching);
  // if notifications changed in the meantime, another fetch may have replaced this one
  const isLatest = () => pendingFetches.get(key) === fetching;
  return fetching
    .then((notifs) => {
      if (isLatest()) cacheUserNotifs(uId, notifs);
      return notifs;
    })
    .finally(() => {
      if (isLatest()) pendingFetches.delete(key);
    });
}

exports.getUserNotifs = async function (uid, handler) {
  const cachedNotifs = exports.userNotifsCache[uid];
  if (cachedNotifs) {
    handler?.(cachedNotifs.notifs, cachedNotifs.t);
    return cachedNotifs.notifs;
  } else {
    const notifs = await fetchAndCacheUserNotifs(uid);
    handler?.(notifs);
    return notifs;
  }
};

// generation notification method

exports.html = function (uId, html, href, img) {
  // let the promise run in the background => no await
  db['notif']
    .insertOne({
      t: Math.round(Date.now() / 1000),
      uId: [uId],
      html: html,
      href: href,
      img: img,
    })
    .catch((err) => logError(`[notif] html, uId: ${uId}`, err))
    .finally(() => invalidateUserNotifsCache(uId));
};

// specific notification methods

// Emails are sent even if the notification could not be saved
const logDbError = (context) => (err) => logError(`[notif] ${context}`, err);

/** @typedef {{_id: import('mongodb').ObjectId | string, eId?: string, name?: string, uId?: string}} LovablePost */

/**
 * @param {import('mongodb').ObjectId | string} loverUid
 * @param {LovablePost} post
 */
exports.love = async function (loverUid, post) {
  const user = await userModel.fetchAndProcessUserById(loverUid);
  const author = await userModel.fetchAndProcessUserById(post.uId);
  if (!user) throw new Error('user not found');
  if (!author) throw new Error(`post author not found`);
  await db['notif']
    .updateOne(
      { _id: post._id + '/loves' },
      {
        $set: {
          eId: post.eId,
          name: post.name,
          t: Math.round(Date.now() / 1000),
          uIdLast: loverUid, // last lover of this post
          uId: [post.uId],
        },
        $push: { lov: loverUid },
        $inc: { n: 1 },
      },
      { upsert: true },
    )
    .catch(logDbError(`love, uId: ${loverUid}, pId: ${post._id}`));
  invalidateUserNotifsCache(post.uId); // author will be invalidated later by clearUserNotifsForPost()
  await notifEmails.sendLike(user, post, author);
};

/**
 * @param {import('mongodb').ObjectId | string} loverUid
 * @param {LovablePost} post
 */
exports.unlove = async function (loverUid, post) {
  const pId = post._id;
  const criteria = { _id: pId + '/loves' };
  const col = db['notif'];
  await col.updateOne(criteria, { $inc: { n: -1 }, $pull: { lov: loverUid } });
  const res = await col.findOne(criteria);
  if (!res) return; // no notification to update (e.g. already cleared by the post's author)
  if (!res.lov || res.lov.length === 0 || res.n < 1)
    await col.deleteOne(criteria);
  else
    await col.updateOne(criteria, {
      $set: { uIdLast: res.lov[res.lov.length - 1] },
    });
  invalidateUserNotifsCache(res.uId); // author will be invalidated later by clearUserNotifsForPost()
};

exports.post = function (post) {
  if (!post || !post.eId || !post.uId) return;

  // let the promise run in the background => no await
  notifyUsersWhoPostedTheSameTrack(post).catch((err) =>
    console.error('Error from notifyUsersWhoPostedTheSameTrack:', err),
  );
};

async function notifyUsersWhoPostedTheSameTrack(post) {
  const cursor = db['post'].find(
    {
      eId: post.eId,
      uId: { $nin: ['' + post.uId, mongodb.ObjectId('' + post.uId)] },
    },
    {
      projection: { uId: true },
      limit: 100,
    },
  );
  try {
    while (await cursor.hasNext()) {
      const sameTrack = await cursor.next();
      if (sameTrack) {
        const author = await userModel.fetchAndProcessUserById(sameTrack.uId);
        if (author) {
          await notifEmails.sendPostedSameTrack(author);
        }
      }
    }
  } finally {
    await cursor.close();
  }
}

exports.repost = async function (reposterUid, post) {
  const reposter = await userModel.fetchAndProcessUserById(reposterUid);
  const author = await userModel.fetchAndProcessUserById(post.uId);
  if (!reposter || !author) return;
  await db['notif']
    .updateOne(
      { _id: post._id + '/reposts' },
      {
        $set: {
          eId: post.eId,
          name: post.name,
          t: Math.round(Date.now() / 1000),
          uIdLast: reposterUid, // last reposter of this post
          uId: [post.uId],
        },
        $push: { reposters: reposterUid },
        $inc: { n: 1 },
      },
      { upsert: true },
    )
    .catch(logDbError(`repost, uId: ${reposterUid}, pId: ${post._id}`));
  invalidateUserNotifsCache(post.uId); // author will be invalidated later by clearUserNotifsForPost()
  await notifEmails.sendRepost(reposter, post, author /*.email*/);
};
/*
exports.unrepost = function (reposterUid, pId) {
	var criteria = {_id:pId+"/reposts"};
	var col = db["notif"];
	col.update(criteria, { $inc:{ n:-1}, $pull:{ reposters:reposterUid}}, {safe:true}, function() {
		col.findOne(criteria, function(err, res) {
			if (res) {
				if (!res.reposters || res.reposters.length == 0 || res.n < 1)
					col.remove(criteria, {w:0});
				else
					col.update(criteria, {$set:{uIdLast:res.reposters[res.reposters.length-1]}}, {w:0});
				invalidateUserNotifsCache(res.uId); // author will be invalidated later by clearUserNotifsForPost()
			}
		});
	});
};
*/
exports.subscribedToUser = async function (senderId, favoritedId, cb) {
  const sender = await userModel.fetchAndProcessUserById(senderId);
  const favorited = await userModel.fetchAndProcessUserById(favoritedId);
  if (sender && favorited) {
    await db['notif']
      .updateOne(
        { _id: '/u/' + sender.id },
        {
          $set: {
            eId: '/u/' + sender.id,
            name: sender.name,
            t: Math.round(Date.now() / 1000),
          },
          $push: { uId: favoritedId },
        },
        { upsert: true },
      )
      .catch(
        logDbError(`subscribedToUser, uId: ${senderId}, tId: ${favoritedId}`),
      );
    invalidateUserNotifsCache(favoritedId);
    await notifEmails.sendSubscribedToUser(sender, favorited, cb); // may reject with "Permission denied, wrong credentials"
  }
};

exports.comment = async function (post, comment, cb) {
  post = post ?? {};
  comment = comment ?? {};
  const commentUser = await userModel.fetchAndProcessUserById(comment.uId);
  if (!commentUser || !post.name)
    cb && cb({ error: 'incomplete call parameters to notif.comment' });
  else if (commentUser.id == post.uId)
    cb && cb(/* user commented his own post => no notif */);
  else {
    await pushNotif(
      post.uId,
      { _id: '' + post._id + '/comments' },
      {
        html:
          makeLink(commentUser.name, '/u/' + commentUser.id) +
          ' commented on your track ' +
          makeLink(post.name, '/c/' + post._id),
        img: '/img/u/' + comment.uId,
        href: '/c/' + post._id,
      },
      null,
    ).catch(logDbError(`comment, uId: ${comment.uId}, pId: ${post._id}`));
    await notifEmails.sendComment(post, comment, cb);
  }
};

exports.mention = async function (post, comment, mentionedUid, cb) {
  post = post ?? {};
  comment = comment ?? {};
  const commentUser = await userModel.fetchAndProcessUserById(comment.uId);
  if (!commentUser || !mentionedUid || !post.name)
    cb && cb({ error: 'incomplete call parameters to notif.mention' });
  else {
    await insertNotif(mentionedUid, {
      html:
        makeLink(commentUser.name, '/u/' + commentUser.id) +
        ' mentionned you about ' +
        makeLink(post.name, '/c/' + post._id),
      img: '/img/u/' + comment.uId,
      href: '/c/' + post._id,
    }).catch(logDbError(`mention, uId: ${mentionedUid}, pId: ${post._id}`));
    await notifEmails.sendMention(mentionedUid, post, comment, cb);
  }
};

exports.commentReply = async function (post, comment, repliedUid, cb) {
  post = post ?? {};
  comment = comment ?? {};
  const commentUser = await userModel.fetchAndProcessUserById(comment.uId);
  if (!commentUser || !repliedUid || !post.name)
    cb && cb({ error: 'incomplete call parameters to notif.commentReply' });
  else if (commentUser.id == repliedUid)
    cb && cb(/* user replied to his own comment => no notif */);
  else {
    await updateNotif(
      { _id: '' + post._id + '/replies' },
      {
        $set: {
          html:
            makeLink(commentUser.name, '/u/' + commentUser.id) +
            ' replied to your comment on ' +
            makeLink(post.name, '/c/' + post._id),
          img: '/img/u/' + comment.uId,
          href: '/c/' + post._id,
        },
        $addToSet: { uId: repliedUid },
      },
    ).catch(logDbError(`commentReply, uId: ${repliedUid}, pId: ${post._id}`));
    await notifEmails.sendCommentReply(post, comment, repliedUid, cb);
  }
};

exports.inviteAccepted = function (inviterId, newUser) {
  if (!inviterId || !newUser || !newUser.name || !newUser.id) return; // cb && cb({error:"invalid parameters"});
  // let the promises run in the background => no await
  insertNotif(inviterId, {
    html:
      'Your friend ' +
      makeLink(newUser.name, '/u/' + newUser.id) +
      ' accepted your invite',
    img: '/img/u/' + newUser.id,
    href: '/u/' + newUser.id,
  }).catch(logDbError(`inviteAccepted, uId: ${inviterId}`));
  notifEmails
    .sendInviteAccepted(inviterId, newUser)
    .catch((err) =>
      logError(`[notif] sendInviteAccepted, uId: ${inviterId}`, err),
    );
};

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.sendTrackToUsers = async function (p, cb) {
  const fieldCheck = snip.checkMistypedFields(p, {
    uId: 'string', // id of the sender
    uNm: 'string', // name of the sender
    pId: 'string', // id of the post to share
    uidList: 'array', // list of IDs of users to share this track with
  });
  if (fieldCheck) {
    cb(fieldCheck); // {error:"..."}
    return;
  }
  const payload = {
    type: 'Snt',
    href: '/c/' + p.pId,
    img: '/img/post/' + p.pId,
    uIdLast: p.uId,
    html: makeLink(p.uNm, '/u/' + p.uId) + ' sent you a track',
  };
  //updateNotif({_id: p.pId+"/sent"}, { $set: payload, $addToSet: {uId:{$each:p.uidList}} }, function(res){
  const res = await insertNotif(p.uidList, payload);
  // no email to send
  cb && cb(res);
};

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.sendPlaylistToUsers = async function (p, cb) {
  const fieldCheck = snip.checkMistypedFields(p, {
    uId: 'string', // id of the sender
    uNm: 'string', // name of the sender
    plId: 'string', // id of the playlist to share (format: <uid>_<number>)
    uidList: 'array', // list of IDs of users to share this track with
  });
  if (fieldCheck) {
    cb(fieldCheck); // {error:"..."}
    return;
  }
  const plUri = p.plId.replace('_', '/playlist/');
  const payload = {
    type: 'Snp',
    href: '/u/' + plUri,
    img: '/img/playlist/' + p.plId,
    uIdLast: p.uId,
    html: makeLink(p.uNm, '/u/' + p.uId) + ' sent you a playlist',
  };
  const res = await insertNotif(p.uidList, payload);
  // no email to send
  cb && cb(res);
};
