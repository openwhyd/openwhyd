/**
 * recentActivity controller
 * shows an history of friend's activity (subscriptions etc...)
 * @author adrienjoly, whyd
 **/

const ObjectId = require('../models/mongodb.js').ObjectId;
const followModel = require('../models/follow.js');
const activityModel = require('../models/activity.js');
const postModel = require('../models/post.js');
const userModel = require('../models/user.js');
const postsTemplate = require('../templates/posts.js');
const templateLoader = require('../templates/templateLoader.js');
const mainTemplate = require('../templates/mainTemplate.js');

let template;
function loadTemplates(callback) {
  template = templateLoader.loadTemplate(
    'app/templates/recentActivity.html',
    function () {
      if (callback) callback();
    },
  );
}
loadTemplates();

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
async function fetchSubscribedUids(uid) {
  const { subscriptions } = await followModel.fetchUserSubscriptions(uid);
  return subscriptions
    .map(({ id }) => id)
    .filter((id) => id && id !== String(uid));
}

/**
 * Adds the liked post to each "like" activity, and removes the ones of deleted posts.
 * Callers must handle the rejection of the returned promise.
 */
exports.populateLikedPosts = async function (activities) {
  const postIds = activities
    .filter(({ like }) => like)
    .map(({ like }) => ObjectId('' + like.pId));
  const postSet = {};
  await postModel.fetchPosts(
    { _id: { $in: postIds } },
    /*params*/ null,
    /*options*/ null,
    function (posts) {
      for (const post of posts) postSet['' + post._id] = post;
    },
  );
  for (const { like } of activities) if (like) like.post = postSet[like.pId];
  return activities.filter(({ like }) => !like || like.post);
};

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
async function fetchRecentActivity(uidList, mySubscriptionsUidList, options) {
  const { activities, hasMore } = await activityModel.fetchHistoryFromUidList(
    uidList,
    options,
  );
  const mySubscriptions = new Set(mySubscriptionsUidList);
  const usersToPopulate = activities
    .filter(({ subscription }) => subscription)
    .map(({ subscription }) => subscription);
  for (const user of usersToPopulate)
    user.subscribed = mySubscriptions.has(user.id);
  await userModel.fetchUserBios(usersToPopulate);
  return { activities: await exports.populateLikedPosts(activities), hasMore };
}

function aggregateActivities(acts) {
  //console.log("acts", acts);
  const aggrs = [];
  let aggr = {};
  for (const i in acts) {
    const attrName = (acts[i].type = acts[i].like ? 'like' : 'subscription'),
      sameAuthor = aggr.id == acts[i].id,
      sameActType = aggr.type == acts[i].type;
    if (sameAuthor && sameActType)
      aggr[attrName + 's'].aggregatedItems.push(acts[i][attrName]);
    else {
      // acts[i] is the first activity of this type / author => to be aggregated
      acts[i][attrName + 's'] = { aggregatedItems: [acts[i][attrName]] };
      aggrs.push((aggr = acts[i]));
    }
  }
  //console.log("aggrs", aggrs);
  return aggrs;
}

async function renderLikedPosts(activity) {
  if (activity.type !== 'like') return;
  const posts = await Promise.all(
    activity.likes.aggregatedItems.map(({ post }) =>
      postsTemplate.preparePost(post),
    ),
  );
  activity.likes.nbTracks =
    posts.length > 1 ? posts.length + ' tracks' : 'one track';
  activity.likes.posts = await new Promise((resolve) =>
    postsTemplate.renderPostsAsync(posts, {}, resolve),
  );
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.generateActivityFeed = async function (
  uidList,
  mySubscriptionsUidList,
  reqParams,
) {
  const { activities: rawActivities, hasMore } = await fetchRecentActivity(
    uidList,
    mySubscriptionsUidList,
    { after: reqParams.after },
  );
  const activities = aggregateActivities(rawActivities);
  for (const activity of activities) await renderLikedPosts(activity);
  return {
    recentActivity: { items: activities },
    rawFeed: reqParams.after || reqParams.before,
    hasMore: hasMore ? { last_id: rawActivities.at(-1)?._id } : null,
  };
};

exports.controller = async function (request, reqParams, response) {
  request.logToConsole('recentActivity.controller', reqParams);
  reqParams = reqParams || {};
  const loggedInUser = (await request.getUser()) || {};
  if (!loggedInUser.id) return response.temporaryRedirect('/');

  //reqParams.loggedUser.isAdmin = request.isUserAdmin(loggedInUser);

  function render(html) {
    response.legacyRender(html, null, { 'content-type': 'text/html' });
  }

  const uidList = await fetchSubscribedUids(loggedInUser.id);
  if (uidList.length > 5000) {
    console.trace(
      `potential expensive activity query, for user ${loggedInUser.id}, uidList length: ${uidList.length}`,
    );
    console.time(`recentActivityController_${loggedInUser.id}`);
  }

  const pageVars = await exports.generateActivityFeed(
    uidList,
    uidList,
    reqParams,
  );
  if (uidList.length > 5000) {
    console.timeEnd(`recentActivityController_${loggedInUser.id}`);
  }
  const content = template.render(pageVars);
  render(
    pageVars.rawFeed
      ? content
      : mainTemplate.renderWhydPage({
          bodyClass: 'pgRecentActivity pgWithSideBar',
          loggedUser: loggedInUser,
          content,
        }),
  );
};
