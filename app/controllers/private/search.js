/**
 * search controller
 * uses the search index to return posts, users and playlists
 * @author adrienjoly, whyd
 **/

const config = require('../../models/config.js');
const mongodb = require('../../models/mongodb.js');
const searchModel = require('../../models/search.js');
const postModel = require('../../models/post.js');
const followModel = require('../../models/follow.js');
const userModel = require('../../models/user.js');
const template = require('../../templates/search.js');

const ObjectId = mongodb.ObjectId;

const MAX_RESULTS = 100;
const MAX_PLAYLIST_THUMBS = 3;
const MAX_IN_ADD_RESULTS = 5;
const MAX_NB_MENTION_SUGGESTIONS = 6;

const querySearchIndex = (q) =>
  new Promise((resolve) => searchModel.query(q, resolve));

/** submits a query and returns results as {post:[], user:[], playlist:[]} **/
async function fetchResultsPerType(q) {
  const results = await querySearchIndex(q);
  const resultsPerType = {};
  for (const item of results?.hits ?? []) {
    resultsPerType[item._type] = resultsPerType[item._type] || [];
    resultsPerType[item._type].push(template.makeResultObject(item));
  }
  return resultsPerType;
}

function toObjectIdList(hits) {
  const idList = [];
  if (hits)
    for (const i in hits)
      idList.push(ObjectId('' + (hits[i]._id || hits[i].id)));
  return idList;
}

function removeDuplicates(posts) {
  const finalPosts = [],
    eidSet = {};
  for (const i in posts)
    if (!eidSet[posts[i].eId]) {
      finalPosts.push(posts[i]);
      eidSet[posts[i].eId] = true;
    }
  return finalPosts;
}

function removeEmptyItems(posts) {
  const finalPosts = [];
  for (const i in posts) if (posts[i]) finalPosts.push(posts[i]);
  return finalPosts;
}

/** fetch extended posts/users/playlists data from db, given a list of simple result objects **/
const fetchDataByType = {
  post: async function (hits) {
    const idList = toObjectIdList(hits);
    const itemSet = {};
    await postModel.fetchPosts(
      { _id: { $in: idList } },
      {},
      { limit: MAX_RESULTS },
      function (items) {
        for (const item of items) itemSet['' + item._id] = item;
      },
    );
    return idList.map((id) => itemSet['' + id]); // sort items by search score
  },
  user: async function (hits) {
    // for each user, fetch last track
    //userModel.fetchMulti({_id:{$in:idList}}, {limit: MAX_RESULTS}, cb);
    const userList = [];
    for (const id of toObjectIdList(hits)) {
      const uid = '' + id;
      let lastTrack;
      await postModel.fetchByAuthors([uid], { limit: 1 }, (posts) => {
        lastTrack = posts[0];
      });
      const user = await userModel.fetchAndProcessUserById(uid);
      if (user) userList.push({ _id: uid, name: user.name, lastTrack });
    }
    return userList;
  },
  playlist: async function (hits) {
    // for each playlist, fetch number of tracks and 3 last tracks (for thumbs)
    const result = [];
    for (const playlist of hits ?? []) {
      const idParts = ('' + (playlist._id || playlist.id)).split('_');
      const [uId, plId] = idParts;
      const nbTracks = await postModel.countPlaylistPosts(uId, plId);
      if (!nbTracks) continue;
      let lastPosts = [];
      await postModel.fetchPlaylistPosts(
        uId,
        plId,
        { limit: MAX_PLAYLIST_THUMBS - 1 },
        (posts) => {
          lastPosts = posts;
        },
      );
      for (const post of lastPosts)
        if (post.img) post.img = post.img.replace('http:', '');
      result.push({
        ...playlist,
        idParts,
        _id: plId,
        nbTracks,
        author: await mongodb.getPublicProfileFromId(uId),
        lastPosts,
      });
    }
    return result;
  },
};

function sortByDecreasingScore(a, b) {
  return b.score - a.score;
}

/** re-order posts/users/playlists based on data quality/quantity and subscriptions **/
const sortByType = {
  post: function (items, myUid, followedUids) {
    for (const i in items) {
      if (!items[i]) continue;
      items[i].isSubscribed = !!followedUids[items[i].uId];
      items[i].score =
        0 +
        2 * (items[i].uId == myUid) +
        items[i].isSubscribed +
        (items[i].nbLikes > 1);
    }
    items.sort(sortByDecreasingScore);
    return items;
  },
  user: function (items, myUid, followedUids) {
    for (const i in items) {
      if (!items[i]) continue;
      items[i].isSubscribed = !!followedUids['' + items[i]._id];
      items[i].score =
        0 + !!items[i].img + items[i].isSubscribed + !!items[i].lastTrack;
    }
    items.sort(sortByDecreasingScore);
    return items;
  },
  playlist: function (items, myUid, followedUids) {
    for (const i in items) {
      if (!items[i]) continue;
      items[i].isSubscribed = !!followedUids[items[i].idParts[0]];
      items[i].score =
        0 +
        (2 * (items[i].idParts[0] == myUid) + items[i].isSubscribed + 1) *
          items[i].nbTracks;
    }
    items.sort(sortByDecreasingScore);
    return items;
  },
};

async function processPosts(results, { uid = undefined } = {}) {
  if (!results?.length) return [];
  const posts = await fetchDataByType.post(results);
  const followedUids = uid ? await followModel.fetchSubscriptionSet(uid) : {};
  return removeDuplicates(removeEmptyItems(posts))
    .map((p) => ({
      id: p._id,
      eId: p.eId,
      url: config.translateEidToUrl(p.eId),
      img: p.img,
      name: p.name,
      uId: p.uId,
      uNm: p.uNm,
      score: followedUids[p.uId] ? 10 : 0,
    }))
    .sort(sortByDecreasingScore)
    .slice(0, MAX_IN_ADD_RESULTS);
}

//========================
// index query helpers

const fetchMyPosts = (q, uid) =>
  querySearchIndex({
    _type: 'post',
    q: q,
    uId: uid,
    limit: MAX_IN_ADD_RESULTS * 2,
  });

const fetchTheirPosts = (q, uid) =>
  querySearchIndex({
    _type: 'post',
    q: q,
    excludeUid: uid,
    limit: MAX_IN_ADD_RESULTS * 2,
    //sort: [/*{_score: "desc"},*/ {_uid:{order: "asc", ignore_unmapped: true}}]
  });

async function fetchSearchPage(myUid, q) {
  const resultsPerType = await fetchResultsPerType({ q: q });
  const followedUids = await followModel.fetchSubscriptionSet(myUid);
  const results = {};
  for (const type of ['post', 'playlist', 'user']) {
    const items = await fetchDataByType[type](resultsPerType[type]);
    results[type + 's'] = sortByType[type](items, myUid, followedUids);
  }
  return results;
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.controller = async function (request, reqParams, response) {
  reqParams = reqParams || {};
  async function renderSearchPage(q) {
    const results = await fetchSearchPage(request.getUid(), q);
    return reqParams.format === 'json'
      ? { q: q, results: results }
      : template.renderSearchPage(results, reqParams);
  }

  async function renderResultsBox(q, format) {
    const resultsPerType = await fetchResultsPerType({ q: q });
    return format === 'html'
      ? new Promise((resolve) =>
          template.renderResultBox(q, resultsPerType, resolve),
        )
      : { q: q, results: resultsPerType };
  }

  async function fetchQuickResults(uid, q) {
    if (!uid) {
      console.log('user is not logged in');
      return { error: 'you must be logged in to use that feature' };
    }
    const myResults = await fetchMyPosts(q, uid);
    const theirResults = await fetchTheirPosts(q, uid);
    const theirPosts = await processPosts(theirResults?.hits, { uid });
    const myPosts = await processPosts(myResults?.hits);
    return { q: q, results: { myPosts, theirPosts } };
  }

  async function renderFilteredFeed(uid, q) {
    const results = await querySearchIndex({ q: q, uId: uid });
    // uid is provided => only posts results will be returned
    const posts = await fetchDataByType.post(results?.hits);
    return reqParams.format === 'html'
      ? new Promise((resolve) =>
          template.renderPosts(posts, reqParams.loggedUser, resolve),
        )
      : { q: q, uId: uid, results: posts };
  }

  async function fetchOtherTracks(uid, q) {
    console.log('fetchOtherTracks', uid, q);
    const results = await fetchTheirPosts(q, uid);
    return processPosts(results?.hits, { uid });
  }

  async function fetchQuickUsers(uid, q) {
    const followed = await followModel.fetchSubscriptionSet(uid);
    const users = await querySearchIndex({
      _type: 'user',
      q,
      limit: MAX_NB_MENTION_SUGGESTIONS,
    });
    const sorted = [];
    const hits = users?.hits || [];
    for (let i = hits.length - 1; i > -1; --i) {
      const u = hits[i];
      sorted[followed[u._id] ? 'unshift' : 'push'](u);
    }
    return { hits: sorted };
    // note: matches by handle could be boosted
  }

  // FINAL RENDERING

  const render = (data) =>
    reqParams.format === 'json'
      ? response.renderJSON(data)
      : response.renderHTML(data);

  request.logToConsole('search.controller', reqParams);
  reqParams.loggedUser = await request.getUser();

  const { q, uid, context } = reqParams;
  const loggedUid = reqParams.loggedUser?.id;

  // main search page (default case)
  if (!q) response.renderHTML(await template.renderSearchPage(null, reqParams));
  // track filter (from user profile)
  else if (uid) render(await renderFilteredFeed(uid, q));
  // mentions (for comments)
  else if (context === 'mention')
    response.renderJSON(await fetchQuickUsers(loggedUid, q));
  // tracks posted by other users (from add track dialog)
  else if (context === 'addTrack')
    response.renderJSON(await fetchOtherTracks(loggedUid, q));
  // combination of tracks posted by me and other users (from /mobile web interface)
  else if (context === 'quick')
    response.renderJSON(await fetchQuickResults(loggedUid, q));
  // quick/autocomplete search (from header bar)
  else if (context === 'header')
    render(await renderResultsBox(q, reqParams.format));
  // main search (triggered from header bar)
  else render(await renderSearchPage(q));
};
