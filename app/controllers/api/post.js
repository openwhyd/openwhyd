// @ts-check
/**
 * api endpoint for posts
 * @author adrienjoly, whyd
 **/

const snip = require('../../snip.js');
const mongodb = require('../../models/mongodb.js');
const postModel = require('../../models/post.js');
const userModel = require('../../models/user.js');
const notifModel = require('../../models/notif.js');
const followModel = require('../../models/follow.js');
const commentModel = require('../../models/comment.js');
const { GENERIC_ERROR } = require('./safeApiErrors.js');
const { logError } = require('../../lib/log-error.js');
const analytics = require('../../models/analytics.js');
const lastFm = require('./lastFm.js').lastFm;

const sequencedParameters = { _1: 'pId', _2: 'action' }; //[null, "pId", "action"];

function getBrowserVersionFromUserAgent(ua) {
  // reference: https://developer.mozilla.org/en-US/docs/Web/HTTP/Browser_detection_using_the_user_agent#Browser_Name
  const BROWSER_UA_REGEX = [
    /(openwhyd-electron)\/([^ $]+)/,
    /(Chrome)\/([^ $]+)/,
    /(Chromium)\/([^ $]+)/,
    /(Seamonkey)\/([^ $]+)/,
    /(OPR)\/([^ $]+)/,
    /; (MSIE) ([^ ;$]+);/,
    /(Opera)\/([^ $]+)/,
    /(Safari)\/([^ $]+)/,
    /(Firefox)\/([^ $]+)/,
  ];
  for (let i = 0; i < BROWSER_UA_REGEX.length; ++i) {
    const match = ua.match(BROWSER_UA_REGEX[i]);
    if (match) return match.slice(1, 3); // => [ browser_name, version ]
  }
}

/** @returns {Promise<any>} the post, or a falsy value if it was not found or could not be fetched */
const fetchPostById = (pId) =>
  new Promise((resolve) => postModel.fetchPostById(pId, resolve));

/** @param {string} uId */
async function fetchLastFmSessionKey(uId) {
  /** @type {any} */
  const user = await userModel.fetchAndProcessUserById(uId);
  return user?.lastFm?.sk ?? null;
}

/** Returns the name and bio of each user, and whether they are followed by `uid`. */
async function fetchUsersWithSubscription(uidList, uid) {
  const subscriptions = await followModel.fetch({
    uId: uid,
    tId: { $in: uidList },
  });
  const subscribedUids = new Set(subscriptions.map(({ tId }) => tId));
  const users = uidList.map((id) => ({
    id,
    subscribed: subscribedUids.has(id),
  }));
  await userModel.fetchUserBios(users); // adds name and bio
  return users;
}

const publicActions = {
  lovers: async function (p, callback) {
    if (!p.pId || !mongodb.isObjectId(p.pId)) {
      callback?.({ error: 'invalid parameter: pId' });
      return;
    }
    if (!p.uId || !mongodb.isObjectId(p.uId)) {
      callback?.({ error: 'invalid parameter: uId' });
      return;
    }
    const post = await fetchPostById(p.pId);
    callback(await fetchUsersWithSubscription(post?.lov ?? [], p.uId));
  },

  reposts: async function (p, callback) {
    if (!p.pId || !mongodb.isObjectId(p.pId)) {
      callback?.({ error: 'invalid parameter: pId' });
      return;
    }
    if (!p.uId || !mongodb.isObjectId(p.uId)) {
      callback?.({ error: 'invalid parameter: uId' });
      return;
    }
    /** @type {any[]} */
    let reposts = [];
    await postModel.fetchPosts({ 'repost.pId': p.pId }, null, null, (posts) => {
      reposts = posts;
    });
    const uidList = reposts.map(({ uId }) => uId);
    callback(await fetchUsersWithSubscription(uidList, p.uId));
  },
};

exports.actions = {
  sendToUsers: notifModel.sendTrackToUsers,

  addComment: commentModel.insert,

  deleteComment: commentModel.delete,

  /**
   * Post/repost/edit a track.
   * @param httpRequestParams {{
   *  uId: string;
   *  uNm: string;
   *  text?: string;
   *  name: string;
   *  eId: string;
   *  ctx?: string;
   *  pId?: string;
   *  _id?: string;
   *  img?: string;
   *  src?: unknown;
   * }}
   * @param createPlaylist {import('../../domain/api/Features').CreatePlaylist}
   */
  insert: async function (httpRequestParams, callback, _, { createPlaylist }) {
    if (!httpRequestParams.uId || !mongodb.isObjectId(httpRequestParams.uId)) {
      callback?.({ error: 'invalid parameter: uId' });
      return;
    }
    if (
      !mongodb.isObjectId(httpRequestParams._id) &&
      !mongodb.isObjectId(httpRequestParams.pId) &&
      !httpRequestParams.eId
    ) {
      // either _id, pId or eId must be provided:
      // - _id, to edit an existing post
      // - pId, to repost an existing track
      // - eId, to post a new track
      callback?.({ error: 'invalid parameter: eId or pId' });
      return;
    }
    for (const param of ['_id', 'pId']) {
      const id = httpRequestParams[param];
      if (id && !mongodb.isObjectId(id)) {
        callback?.({ error: `invalid parameter: ${param}` });
        return;
      }
    }

    const postRequest = {
      uId: httpRequestParams.uId,
      uNm: httpRequestParams.uNm,
      text: httpRequestParams.text || '',
      // fields that will be ignored by rePost():
      name: httpRequestParams.name,
      eId: httpRequestParams.eId,
    };

    if (httpRequestParams.ctx) postRequest.ctx = httpRequestParams.ctx;

    function tryJsonParse(p) {
      try {
        return JSON.parse(p);
      } catch (e) {
        return null;
      }
    }

    // if the post could not be saved, postModel logs the error, then calls back without post
    const onSaved = (post) => callback(post ?? { error: GENERIC_ERROR });

    async function actualInsert() {
      if (httpRequestParams.pId)
        await postModel.rePost(httpRequestParams.pId, postRequest, onSaved);
      else {
        if (httpRequestParams._id) {
          // edit mode
          const existingPost = await new Promise((resolve) =>
            postModel.fetchPostById(httpRequestParams._id, resolve),
          );
          if (!existingPost) {
            // fetchPostById() logs database errors, and then returns undefined instead of null
            callback({
              error: existingPost === null ? 'post not found' : GENERIC_ERROR,
            });
            return;
          }
          if (existingPost.uId !== postRequest.uId) {
            callback({ error: "updating another user's post is not allowed" });
            return;
          }
          postRequest._id = httpRequestParams._id;
        }

        if (httpRequestParams.img && httpRequestParams.img != 'null')
          postRequest.img = httpRequestParams.img;

        if (httpRequestParams.src)
          // source webpage of the content: {id,name} provided by bookmarklet
          postRequest.src =
            typeof httpRequestParams.src == 'object'
              ? httpRequestParams.src
              : tryJsonParse(httpRequestParams.src);
        else if (httpRequestParams['src[id]'] && httpRequestParams['src[name]'])
          postRequest.src = {
            id: httpRequestParams['src[id]'],
            name: httpRequestParams['src[name]'],
          };
        if (!postRequest.src || !postRequest.src.id) delete postRequest.src;

        await postModel.savePost(postRequest, onSaved);
      }
    }

    // Muter post avec la notion de playlist provenant des params
    // Clean code => Pure function
    const playlistRequest = extractPlaylistRequestFrom(httpRequestParams);

    if (needToCreatePlaylist(playlistRequest)) {
      postRequest.pl = await createPlaylist(
        httpRequestParams.uId,
        playlistRequest.name,
      );
    } else if (hasAValidPlaylistId(playlistRequest.id)) {
      postRequest.pl = {
        id: parseInt(playlistRequest.id, 10),
        name: playlistRequest.name,
      };
    }

    await actualInsert();
  },
  delete: async function (p, callback) {
    if (!p._id || !mongodb.isObjectId(p._id)) {
      callback?.({ error: 'invalid parameter: _id' });
      return;
    }
    if (!p.uId || !mongodb.isObjectId(p.uId)) {
      callback?.({ error: 'please login first' });
      return;
    }
    await postModel.deletePost(p._id, p.uId, function (err, result) {
      callback(err ? { error: err } : (result || {}).pop ? result.pop() : {});
    });
  },
  toggleLovePost: async function (p, callback) {
    if (!p.pId || !mongodb.isObjectId(p.pId)) {
      callback?.({ error: 'invalid parameter: pId' });
      return;
    }
    if (!p.uId || !mongodb.isObjectId(p.uId)) {
      callback?.({ error: 'invalid parameter: uId' });
      return;
    }
    const { loved, post } = await new Promise((resolve) =>
      postModel.isPostLovedByUid(p.pId, p.uId, (loved, post) =>
        resolve({ loved, post }),
      ),
    );
    // to prevent crash when trying to love a repost
    if (!post) callback({ loved: false, lovers: 0 });
    else if (loved)
      await postModel.unlovePost(p.pId, p.uId, function () {
        callback({ loved: false, lovers: (post.lov || [1]).length - 1 });
      });
    else
      await postModel.lovePost(p.pId, p.uId, function () {
        callback({
          loved: true,
          lovers: (post.lov || []).length + 1,
          post: post,
        });
      });
  },
  incrPlayCounter: async function (p, cb, request) {
    // TODO: prevent a user from sending many calls in a row
    if (!p.uId) return cb && cb({ error: 'not logged in' });
    if (!p.pId || !mongodb.isObjectId(p.pId))
      // FYI: an old iOS version was sending a "(null)" value
      return cb && cb({ error: 'invalid pId' });
    p.logData = p.logData || {};
    function getShortUserAgent() {
      const userAgent =
        request && request.headers && request.headers['user-agent'];
      return userAgent ? getBrowserVersionFromUserAgent(userAgent) : undefined;
    }
    function callbackAndLogPlay(post) {
      cb && cb({ result: post });
      if (!post || !post.name) return;
      const ua = getShortUserAgent();
      const anyBrowserExceptElectron = !ua || !/openwhyd-electron/.test(ua);
      analytics.addPlay({
        eId: post.eId,
        pId: '' + post._id,
        uId: p.uId,
        own: p.uId == post.uId,
        err: p.logData.err,
        fbk: p.logData.fbk,
        ua: ua,
        foc: anyBrowserExceptElectron ? p.logData.foc : undefined, // result of document.hasFocus(), for https://github.com/openwhyd/openwhyd/issues/88#issuecomment-341404204
      });
      if (p.duration > 0) post.duration = p.duration;
      if (!p.logData.err) {
        // the response was already sent => run in the background
        fetchLastFmSessionKey(p.uId)
          .then((lastFmSessionKey) => {
            lastFm.updateNowPlaying2(post, lastFmSessionKey, function () {
              //console.log("-> last fm response", res);
            });
          })
          .catch((err) =>
            logError(
              `[api.post] updateNowPlaying, uId: ${p.uId}, pId: ${p.pId}`,
              err,
            ),
          );
      }
    }
    const post = p.logData.err
      ? await fetchPostById(p.pId)
      : await postModel.incrPlayCounter(p.pId);
    callbackAndLogPlay(post);
  },
  scrobble: async function (p, cb) {
    if (!p.uId) return cb && cb({ error: 'not logged in' });
    if (!p.pId || !mongodb.isObjectId(p.pId)) {
      cb?.({ error: 'invalid parameter: pId' });
      return;
    }
    const post = await fetchPostById(p.pId);
    if (!post) return cb?.({ error: 'missing track' });
    const lastFmSessionKey = await fetchLastFmSessionKey(p.uId);
    lastFm.scrobble2(
      post.name,
      lastFmSessionKey,
      p.uId == post.uId,
      p.timestamp,
      (res) => cb?.(res),
    );
  },
};

/**
 * @param reqParams {{ uId: string; uNm: string; action: string; name: string; eId: string }}
 * @param features {import('../../domain/api/Features').Features}
 */
exports.handleRequest = async function (
  request,
  reqParams,
  response,
  features,
) {
  request.logToConsole('api.post.handleRequest', reqParams);

  function resultHandler(res, args) {
    response.legacyRender(
      res,
      null,
      args || { 'content-type': 'application/json' },
      (res || {}).error ? 400 : 200, // note: it would be better to return a 404 when post is not found
    );
  }

  const user = (await request.getUser()) || {};
  reqParams.uId = user.id;
  reqParams.uNm = user.name;

  if (reqParams.action && publicActions[reqParams.action])
    return publicActions[reqParams.action](reqParams, resultHandler);

  // make sure a registered user is logged, or return an error page
  if (!user || !user.id) return response.badRequest();

  if (reqParams.action && exports.actions[reqParams.action])
    await exports.actions[reqParams.action](
      reqParams,
      resultHandler,
      request,
      features,
    );
  else response.badRequest();
};

/**
 * @param features {import('../../domain/api/Features').Features}
 */
exports.controller = async function (request, getParams, response, features) {
  //request.logToConsole("api.post", getParams);
  const params = snip.translateFields(getParams || {}, sequencedParameters);

  //if (request.method.toLowerCase() === 'post')
  for (const i in request.body) params[i] = request.body[i];

  await exports.handleRequest(request, params, response, features);
};

function hasAValidPlaylistId(id) {
  return parseInt(id) >= 0;
}

function needToCreatePlaylist(playlistRequest) {
  return playlistRequest.id == 'create';
}

function extractPlaylistRequestFrom(httpRequestParams) {
  // Attention double responsabilité: parsing et mapping
  try {
    return typeof httpRequestParams.pl == 'object'
      ? httpRequestParams.pl
      : JSON.parse(httpRequestParams.pl);
  } catch (e) {
    return {
      id: httpRequestParams['pl[id]'],
      name: httpRequestParams['pl[name]'],
    };
  }
}
