//@ts-check
/**
 * api endpoint for playlists
 * @author adrienjoly, whyd
 **/

const postModel = require('../../models/post.js');
const userModel = require('../../models/user.js');
const { isObjectId } = require('../../models/mongodb.js');
const notifModel = require('../../models/notif.js');
const uploadCtr = require('../uploadedFile.js');
const { sanitizeApiResponse } = require('./safeApiErrors.js');

const PLAYLIST_IMAGE_UPDATE_FAILED =
  'Your playlist image could not be updated. Please try again.';

// these error messages are intended to be displayed to the user, they can be
// returned by the API => they must not contain technical details.
// any other error will be logged, and replaced by a generic error message.
const USER_FACING_ERRORS = [
  'invalid uId',
  'invalid playlist id',
  'playlist not found', // from features.deletePlaylist()
  'missing parameters',
  'invalid order',
  'invalid img parameter',
  'invalid uId parameter',
  'invalid id parameter',
  'missing id parameter',
  'object is null', // from snip.checkMistypedFields()
  /^(missing|mistyped|forbidden) field: \w+$/, // from snip.checkMistypedFields()
  PLAYLIST_IMAGE_UPDATE_FAILED, // cause already logged by uploadCtr.renameTo()
];

/** @typedef {import('../../domain/OpenWhydFeatures.js').Features} Features */
/** @typedef {Record<string, unknown>} ReqParams */
/** @typedef {{ error?: string } | undefined} ActionCallbackParam */
/** @typedef {(ActionCallbackParam) => void} ActionCallback */

/** @type {Record<string, (p: ReqParams, callback: ActionCallback, features: Features) => void | Promise<void>>} */
exports.actions = {
  sendToUsers: notifModel.sendPlaylistToUsers,
  /**
   * @param playlistRequest {{uId:string, name:string}}
   * @param createPlaylist {import ('../../domain/api/Features').CreatePlaylist}
   */
  create: function ({ uId: userId, name }, callback, { createPlaylist }) {
    createPlaylist(userId, name).then(callback, (error) => callback({ error }));
  },
  rename: function (p, callback) {
    userModel.renamePlaylist(p.uId, p.id, p.name, callback);
  },
  delete: function ({ uId, id: playlistId }, callback, { deletePlaylist }) {
    if (typeof uId !== 'string') return callback({ error: 'invalid uId' });
    if (Number.isNaN(playlistId))
      return callback({ error: 'invalid playlist id' });
    deletePlaylist(uId, Number(playlistId))
      .then(() => callback(playlistId))
      .catch((err) => callback({ error: err.message || err }));
  },
  setOrder: function (p, cb) {
    if (!p || !p.order || !p.id) cb({ error: 'missing parameters' });
    if (!Array.isArray(p.order)) cb({ error: 'invalid order' });
    else postModel.setPlaylistOrder(p.uId, p.id, p.order, cb);
  },
  update: function ({ uId, id, img }, cb) {
    if (typeof img !== 'string') {
      return cb({ error: 'invalid img parameter' });
    }
    if (typeof uId !== 'string') {
      return cb({ error: 'invalid uId parameter' });
    }
    if (typeof id !== 'string' || !/^\d+$/.test(id)) {
      return cb({ error: 'invalid id parameter' });
    }
    const imgPath = uploadCtr.getPlaylistImagePath({ uId, id });
    userModel.fetchPlaylist(uId, id, function (pl) {
      if (!img.includes('blank'))
        uploadCtr.renameTo(img, imgPath, uId, (error) =>
          // Note: error was already logged by renameTo()
          error ? cb({ error: PLAYLIST_IMAGE_UPDATE_FAILED }) : cb(pl),
        );
      else {
        cb(pl);
        uploadCtr.deleteFile(imgPath).catch(() => {
          /* nothing to do if file did not exist */
        });
      }
    });
  },
};

exports.handlePostRequest = async function (
  request,
  reqParams,
  response,
  features,
) {
  request.logToConsole('aoi.playlist.handleRequest', reqParams);

  // make sure a registered user is logged, or return an error page
  const user = await request.checkLogin(/*response*/);
  if (
    false == user ||
    !reqParams ||
    !reqParams.action ||
    !exports.actions[reqParams.action]
  )
    return response.badRequest();

  reqParams.uId = user.id;
  reqParams.uNm = user.name;

  await exports.actions[reqParams.action](
    reqParams,
    function (res, args) {
      console.log(reqParams, '=>', res);
      response.legacyRender(
        sanitizeApiResponse(
          `api.playlist.${reqParams.action}`,
          res,
          USER_FACING_ERRORS,
        ),
        null,
        args || { 'content-type': 'application/json' },
      );
    },
    features,
  );
};

function fetchPlaylist(p, cb) {
  p = p || {};
  if (!p.id) return cb({ error: 'missing id parameter' });
  const playlists = [], // output of the function
    plIdSet = {},
    uidList = [];
  // expected format of each id: "<userId>_<playlistId>". Other ids are ignored,
  // because an invalid userId would make fetchMulti() throw and crash the app.
  const plIds = (Array.isArray(p.id) ? p.id : [p.id])
    .map((plId) => '' + plId)
    .filter((plId) => {
      const parts = plId.split('_');
      return parts.length === 2 && isObjectId(parts[0]);
    });
  for (const plId of plIds) {
    plIdSet[plId] = {};
    uidList.push(plId.split('_')[0]);
  }
  userModel.fetchMulti(
    { _id: { $in: uidList } },
    { fields: { name: 1, pl: 1 } },
    function (userList) {
      // populate userSet
      const userSet = {};
      for (const i in userList) userSet['' + userList[i]._id] = userList[i];
      // populate plIdSet
      for (const i in plIdSet) {
        const plId = i.split('_');
        const userPl = (userSet[plId[0]] || {}).pl || [];
        for (const j in userPl)
          if (userPl[j].id == plId[1]) plIdSet[i] = userPl[j];
      }
      // for each playlist, fetch number of tracks
      (function next(i) {
        if (i >= plIds.length) return cb(playlists);
        const plId = plIds[i].split('_');
        postModel.countPlaylistPosts(plId[0], plId[1], function (c) {
          playlists.push({
            id: plIds[i],
            name: plIdSet[plIds[i]].name,
            uId: plId[0],
            uNm: (userSet[plId[0]] || {}).name,
            plId: plId[1],
            nbTracks: c,
          });
          next(i + 1);
        });
      })(0);
    },
  );
}

exports.controller = async function (request, getParams, response, features) {
  getParams = getParams || {};
  getParams.id = getParams.id || getParams._1;
  request.logToConsole('apiPost.controller', getParams);
  if (request.method.toLowerCase() === 'post')
    await exports.handlePostRequest(request, request.body, response, features);
  else if (getParams.id)
    fetchPlaylist(getParams, function (playlists) {
      response.renderJSON(playlists);
    });
  else response.badRequest();
};
