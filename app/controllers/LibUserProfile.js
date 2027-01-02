const snip = require('../snip.js');
const mongodb = require('../models/mongodb.js');
const userModel = require('../models/user.js');
const followModel = require('../models/follow.js');
const postModel = require('../models/post.js');
const activityModel = require('../models/activity.js');
const activityController = require('../controllers/recentActivity.js');
const feedTemplate = require('../templates/feed.js');
const postsTemplate = require('../templates/posts.js');
const uiSnippets = require('../templates/uiSnippets.js');

const templateLoader = require('../templates/templateLoader.js');
const profileTemplateV2 = templateLoader.loadTemplate(
  'app/templates/userProfileV2.html',
);

//var NEW_PROFILE = true;
const MAX_PLAYLISTS_SIDE = 4;
const MAX_FRIENDS = 6;
const MAX_HISTORY = 3;
const MAX_SUBSCRIPTIONS = 50;

/**
 * Fetches the user's own activity history, to be displayed in their profile's sidebar.
 * Callers must handle the rejection of the returned promise.
 */
async function fetchActivity(options) {
  const { activities } = await activityModel.fetchHistoryFromUidList(
    [options.user.id],
    { limit: MAX_HISTORY },
  );
  if (activities.length < MAX_HISTORY)
    activities.push({
      _id: mongodb.ObjectId(options.user.id),
      other: { text: 'joined whyd' },
    });
  for (const activity of activities)
    activity.ago = uiSnippets.renderTimestamp(
      Date.now() - activity._id.getTimestamp(),
    );
  options.activity = await activityController.populateLikedPosts(activities);
}

function renderPlaylists(options, maxNb) {
  let playlists = options.user.pl || [];
  if (maxNb) {
    if (playlists.length > maxNb) playlists = playlists.slice(0, maxNb);
    //playlists.length-maxNb, playlists.length);
    else if (playlists.length < maxNb) {
      if (options.loggedUser && options.user.id == options.loggedUser.id)
        playlists.push({
          url: 'javascript:dlgCreatePlaylist();',
          class: 'btnNewPlaylist',
          img: '#',
          name: 'Create a playlist',
        });
    }
  }
  for (const i in playlists)
    if (playlists[i].id !== undefined) {
      //playlists[i].url = "/u/" + options.user.id + "/playlist/" + playlists[i].id;
      playlists[i].img =
        '/img/playlist/' + options.user.id + '_' + playlists[i].id;
    }
  //console.log("renderplaylists => ", playlists)
  return playlists;
}

function renderFriends(friends) {
  for (const i in friends) {
    friends[i].url = '/u/' + friends[i].id;
    friends[i].img = '/img/u/' + friends[i].id;
  }
  return friends;
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
async function populateUsers(users, options) {
  const mySubscriptions = new Set(
    await followModel.fetchSubscriptionArray(options.loggedUser.id),
  );
  for (const user of users)
    if (mySubscriptions.has(user.id)) user.subscribed = true;
  await userModel.fetchUserBios(users);
  return renderFriends(users);
}

/**
 * Fetches a page of subscribers or subscriptions of the user.
 * Callers must handle the rejection of the returned promise.
 * @param {FetchAndRenderOptions} options
 * @param {{ userField: 'uId' | 'tId', listedField: 'uId' | 'tId' }} fields
 */
async function fetchSubscriptionPage(options, { userField, listedField }) {
  // Fetch MAX_SUBSCRIPTIONS + 1 to determine if there are more results
  const { limit, skip } = snip.sanitizePaginationParams(
    { skip: options.after, limit: MAX_SUBSCRIPTIONS + 1 },
    MAX_SUBSCRIPTIONS + 1,
  );
  const subscriptions = await followModel.fetch(
    { [userField]: options.user.id },
    { sort: { _id: -1 }, limit, fields: { _id: 0, [listedField]: 1 }, skip },
  );
  if (subscriptions.length > MAX_SUBSCRIPTIONS)
    postsTemplate.populateNextPageUrl(options, skip + MAX_SUBSCRIPTIONS);
  const users = subscriptions
    .slice(0, MAX_SUBSCRIPTIONS)
    .map((subscription) => ({ id: subscription[listedField] }));
  return { items: await populateUsers(users, options) };
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
async function fetchSidebar(options) {
  await fetchActivity(options); // => populates options.activity
  const ownProfile = options.user.id === options.loggedUser?.id;
  // render playlists
  if ((options.user.pl || []).length || ownProfile)
    options.playlists = {
      url: '/u/' + options.user.id + '/playlists',
      items: renderPlaylists(options, MAX_PLAYLISTS_SIDE),
    };
  // fetch and render friends
  const subscriptions = await followModel.fetch(
    { uId: options.user.id },
    { sort: { _id: -1 }, limit: MAX_FRIENDS, fields: { _id: 0, tId: 1 } },
  );
  if (!subscriptions.length && !ownProfile) return;
  const friends = subscriptions.map(({ tId }) => ({ id: tId }));
  await userModel.fetchUserBios(friends);
  options.friends = {
    url: '/u/' + options.user.id + '/subscriptions',
    items: renderFriends(friends),
  };
}

/**
 * Callers must handle the rejection of the returned promise, e.g. in case of database error.
 * @param {FetchAndRenderOptions} options
 */
exports.fetchAndRender = async function (options, callback) {
  options.bodyClass += ' userProfileV2';
  options.nbPlaylists = (options.user.pl || []).length;
  if (options.showPlaylists) {
    const playlists = options.user.pl;
    //userModel.fetchPlaylists(options.user, {}, function(playlists) { // includes number of tracks per pl
    options.pageTitle = 'Playlists by ' + options.user.name;
    options.tabTitle = 'Playlists';
    options.bodyClass += ' userPlaylists';
    options.playlists = [...playlists].reverse(); // clone before reversing
    options.showPlaylists = { items: renderPlaylists(options) };
    callback(null, []); // no posts // TODO: is this call necessary ?
    //});
  } else if (options.showLikes) {
    options.tabTitle = 'Likes';
    options.bodyClass += ' userLikes';
    options.pageTitle = options.user.name + "'s liked tracks";
    await postModel.fetchPosts(
      { lov: options.uid },
      /*params*/ null,
      { after: options.after },
      (posts) => callback(null, posts),
    );
  } else if (options.showActivity) {
    options.tabTitle = 'Activity';
    options.bodyClass += ' userActivity';
    options.pageTitle = options.user.name + "'s recent activity";
    const { subscriptions } = await followModel.fetchUserSubscriptions(
      options.loggedUser.id,
    );
    const mySubscrUidList = subscriptions.map(({ id }) => id);
    const { recentActivity, hasMore } =
      await activityController.generateActivityFeed(
        [options.user.id],
        mySubscrUidList,
        options,
      );
    for (const item of recentActivity.items)
      if (item.subscriptions) {
        item.subscribedUsers = item.subscriptions;
        delete item.subscriptions;
      }
    options.showActivity = recentActivity;
    if (hasMore) postsTemplate.populateNextPageUrl(options, hasMore.last_id);
    else
      recentActivity.items.push({
        _id: mongodb.ObjectId(options.user.id),
        other: { text: 'joined whyd' },
      });
    for (const item of recentActivity.items)
      item.ago = uiSnippets.renderTimestamp(
        Date.now() - item._id.getTimestamp(),
      );
    callback(null, []);
  } else if (options.showSubscribers) {
    options.tabTitle = 'Followers';
    options.bodyClass += ' userSubscribers';
    options.pageTitle = options.user.name + "'s followers";
    options.showSubscribers = await fetchSubscriptionPage(options, {
      userField: 'tId',
      listedField: 'uId',
    });
    callback(null, []);
  } else if (options.showSubscriptions) {
    options.tabTitle = 'Following';
    options.bodyClass += ' userSubscriptions';
    options.pageTitle = options.user.name + "'s following";
    options.showSubscriptions = await fetchSubscriptionPage(options, {
      userField: 'uId',
      listedField: 'tId',
    });
    callback(null, []);
  } else {
    options.tabTitle = 'Tracks';

    options.bodyClass += ' userTracks';
    options.showTracks = true;
    options.pageTitle = options.user.name + "'s tracks";
    if (feedTemplate.shouldRenderWholeProfilePage(options))
      await fetchSidebar(options);
    await postModel.fetchByAuthors(
      [options.uid],
      options.fetchParams,
      (posts) => callback(null, posts),
    );
  }
};

exports.prepareTemplate = function (options) {
  options.customFeedTemplate = profileTemplateV2;
};
