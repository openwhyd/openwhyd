/**
 * digest controller
 * generates email digests of personal notifications
 * @author: adrienjoly, whyd
 **/

const mongodb = require('../../models/mongodb.js');
const ObjectId = mongodb.ObjectId;
const followModel = require('../../models/follow.js');
const activityModel = require('../../models/activity.js');
const postModel = require('../../models/post.js');
const emailModel = require('../../models/email.js');
const notifTemplate = require('../../templates/notif.js');

/** @returns {Promise<{ id: string, name: string }[]>} */
async function fetchSubscribers(uid, options) {
  if (!options.includeSubscribers) return [];
  const subscriptions = await followModel.fetchSubscriptionHistory({
    toUId: uid,
    until: options.until,
  });
  return subscriptions.map(({ uId, uNm }) => ({ id: uId, name: uNm }));
}

async function fetchLikersPerTrack(uid, options) {
  const likersPerTrack = {};
  if (!options.includeLikes) return likersPerTrack;
  const likersPerPost = {};
  const activities = await activityModel.fetchLikersOfUser(uid, {
    until: options.until,
  });
  for (const { id, name, like } of activities) {
    const pId = '' + like.pId;
    likersPerPost[pId] = likersPerPost[pId] || [];
    // (remove self-likes)
    if (String(id) !== String(uid)) likersPerPost[pId].push({ id, name });
  }
  // fetch existing posts from DB
  await postModel.fetchPosts(
    { _id: { $in: activities.map(({ like }) => ObjectId('' + like.pId)) } },
    /*params*/ null,
    /*options*/ null,
    function (posts) {
      for (const { _id, eId, name } of posts) {
        const likes = likersPerPost['' + _id];
        if (likes?.length) likersPerTrack[eId] = { id: '' + _id, name, likes };
      }
    },
  );
  return likersPerTrack;
}

async function fetchRepostedTrackSet(uid, options) {
  const repostedTrackSet = {};
  if (!options.includeReposts) return repostedTrackSet;
  await postModel.fetchRepostsFromMe(uid, options, function (reposts) {
    for (const { eId, name, repost, pl, uId, uNm } of reposts) {
      repostedTrackSet[eId] = repostedTrackSet[eId] || {
        id: '' + repost.pId,
        name,
        reposts: [],
      };
      if (pl) pl.url = '/u/' + uId + '/playlist/' + pl.id;
      repostedTrackSet[eId].reposts.push({ id: uId, name: uNm, playlist: pl });
    }
  });
  return repostedTrackSet;
}

/**
 * Callers must handle the rejection of the returned promise, e.g. in case of database error.
 * @returns {Promise<object | undefined>} the email, or undefined if there is nothing to notify
 */
exports.fetchAndGenerateNotifDigest = async function (user, options = {}) {
  const uid = user._id;
  const likersPerPost = await fetchLikersPerTrack(uid, options);
  const repostedTrackSet = await fetchRepostedTrackSet(uid, options);
  const subscribers = await fetchSubscribers(uid, options);
  const likes = Object.values(likersPerPost);
  const reposts = Object.values(repostedTrackSet);
  if (!subscribers.length && !reposts.length && !likes.length) return undefined;

  const subscriptionSet = await followModel.fetchSubscriptionSet(uid);
  for (const track of [...reposts, ...likes])
    for (const person of track.reposts || track.likes)
      person.subscribed = !!subscriptionSet[person.id];

  return notifTemplate.generateNotifDigest({
    recipient: user,
    subscriptions: subscribers,
    repostedTrackSet,
    likersPerPost,
    sameTrackSet: {},
    digestFrequency: options.frequency,
  });
};

exports.controller = async function (request, reqParams, response) {
  request.logToConsole('digest.controller', reqParams);

  const user = await request.checkLogin(response); //request.checkAdmin(response);
  if (!user) return;

  const options = {
    frequency: 'weekly',
    until: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
    includeLikes: true,
    includeReposts: true,
    includeSameTracks: true,
    includeSubscribers: true,
  };

  console.log('options', options);

  const email = await exports.fetchAndGenerateNotifDigest(user, options);
  if (email) {
    response.legacyRender(email.bodyHtml || email.bodyText, null, {
      'content-type': 'text/html',
    });
    if (reqParams && reqParams.send)
      emailModel.email(
        process.env.WHYD_ADMIN_EMAIL,
        'whyd digest test',
        email.bodyText,
        email.bodyHtml,
      );
  } else response.legacyRender('no notifications since last digest');
};
