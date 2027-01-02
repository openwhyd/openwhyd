//@ts-check

// follow - called by the topic browser when the user favorites a topic

const snip = require('../../snip.js');
const followModel = require('../../models/follow.js');
const notifModel = require('../../models/notif.js');
const userModel = require('../../models/user.js');
const { logError } = require('../../lib/log-error.js');
const { GENERIC_ERROR } = require('./safeApiErrors.js');

const IMPLICIT_PARAMS = { _1: 'action', _2: 'id' }; //[null, "action", "id"];

const follow = async function (reqParams, dbHandler) {
  switch (reqParams.action) {
    case 'get': {
      followModel.get({ uId: reqParams.uId, tId: reqParams.tId }, dbHandler);
      break;
    }
    case 'insert': {
      if (!reqParams.uId || !reqParams.tId) return dbHandler();
      const followedUser = await new Promise((resolve) =>
        userModel.fetchByUid(reqParams.tId, resolve),
      );
      if (!followedUser) return dbHandler('user not found');
      const obj = {
        uId: reqParams.uId,
        uNm: reqParams.uNm,
        tId: reqParams.tId,
        tNm: followedUser.name,
      };
      followModel.add(obj, dbHandler);
      // let the notification run in the background => no await
      notifModel
        .subscribedToUser(reqParams.uId, reqParams.tId)
        .catch((err) =>
          logError(
            `[api.follow] subscribedToUser, uId: ${reqParams.uId}, tId: ${reqParams.tId}`,
            err,
          ),
        );
      break;
    }
    case 'delete': {
      followModel.remove(reqParams.uId, reqParams.tId, dbHandler);
      break;
    }
    default: {
      dbHandler('bad request');
    }
  }
};

const PUBLIC_ACTIONS = {
  fetchFollowers: function (p) {
    const sanitized = snip.sanitizePaginationParams(
      { skip: p.skip, limit: p.limit },
      50,
    );
    return followModel.fetchFollowers(p.id, sanitized);
  },
  fetchFollowing: function (p) {
    const sanitized = snip.sanitizePaginationParams(
      { skip: p.skip, limit: p.limit },
      50,
    );
    return followModel.fetchFollowing(p.id, sanitized);
  },
};

async function populateSubscriptionStatus(loggedUser, users) {
  const uids = users.map(({ uId, tId }) => uId || tId);
  const subscriptions = await followModel.fetch({
    uId: loggedUser.id,
    tId: { $in: uids },
  });
  const subscrSet = snip.objArrayToSet(subscriptions, 'tId', true);
  for (const user of users)
    user.isSubscribing = subscrSet[user.uId || user.tId];
}

exports.controller = async function (request, reqParams, response) {
  request.logToConsole('follow.controller', reqParams);

  reqParams = reqParams || {};

  const sendResult = function (error, result) {
    result = result && result._id ? { _id: result._id } : {};
    if (error) {
      const isUnexpected = error instanceof Error; // e.g. db error => don't disclose it
      if (isUnexpected) logError('[api.follow]', error);
      result.error = isUnexpected ? GENERIC_ERROR : error;
    }

    if (reqParams.redirect) response.redirect(reqParams.redirect);
    else response.renderJSON(result);
  };

  const user = await request.checkLogin(/*response*/);
  const p = snip.translateFields(reqParams, IMPLICIT_PARAMS); //translateParams(reqParams);
  if (Object.keys(PUBLIC_ACTIONS).includes(p.action)) {
    const users = await PUBLIC_ACTIONS[p.action](p);
    if (user && p.isSubscr) await populateSubscriptionStatus(user, users);
    response.renderJSON(users);
    return;
  }

  // make sure a registered user is logged, or return an error page
  if (!user) return sendResult({ error: 'please login first' });

  reqParams.uId = user.id;
  reqParams.uNm = user.name;

  await follow(reqParams, sendResult);
};
