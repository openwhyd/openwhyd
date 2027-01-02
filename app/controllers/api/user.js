// @ts-check

/**
 * user api
 * retrieve and update user info
 * @author adrienjoly, whyd
 */

// FOR TESTING:
// http://localhost:8080/admin/db/find.txt?col=user&pwd=ac0ddf9e65d57b6a56b2453386cd5db5
// http://localhost:8080/login?action=login&email=whydempty&md5=ac0ddf9e65d57b6a56b2453386cd5db5&format=json&ajax=1&includeUser=1
// http://localhost:8080/admin/db/find.txt?col=user&email=admin%2Btest@gmail.com
// POST http://localhost:8080/signup?email=admin%2Btest@gmail.com&password=coco&ajax=1&includeUser=1
// http://localhost:8080/api/user
// POST http://localhost:8080/admin/users with action=delete&_id=<...>

const config = require('../../models/config.js');
const snip = require('../../snip.js');
const postModel = require('../../models/post.js');
const userModel = require('../../models/user.js');
// const emailModel = require('../../models/email.js');
const followModel = require('../../models/follow.js');
const notifEmails = require('../../models/notifEmails.js');
const uploadCtr = require('../uploadedFile.js');
const { sanitizeApiResponse } = require('./safeApiErrors.js');

// for when called through subdir controller
const SEQUENCED_PARAMETERS = { _1: 'id', _2: 'action' }; //[null, "id", "action"];

const DELETION_REQUIRES_POST = 'Account deletion requires a POST request';

const PROFILE_IMAGE_UPDATE_FAILED =
  'Your profile image could not be updated. Please try again.';
const COVER_IMAGE_UPDATE_FAILED =
  'Your cover image could not be updated. Please try again.';

function addUserInfo(userSub, mySub) {
  const mySubIdSet = {};
  if (mySub) for (const i in mySub) mySubIdSet[mySub[i].id] = true;
  for (const i in userSub) {
    const user = userSub[i];
    user.subscribed = mySubIdSet[user.id];
  }
  return userSub;
}

/** @typedef {{auth?: import('../../lib/my-http-wrapper/http/AuthFeatures.js').AuthFeatures}} Features */

/** @returns {Promise<any>} the user, or a falsy value if it was not found or could not be fetched */
const fetchUserByUid = (uId) =>
  new Promise((resolve) => userModel.fetchByUid(uId, resolve));

/**
 * @param {any} p
 * @param {'subscriptions' | 'subscribers'} listName
 */
async function fetchSubscriptionList(p, listName) {
  if (!p.id) return { error: 'user not found' };
  const sub = await followModel.fetchUserSubscriptions(p.id);
  await userModel.fetchUserBios(sub[listName]); // adds name and bio
  let mySub = sub;
  if (p.loggedUser && p.loggedUser.id !== String(p.id))
    mySub = await followModel.fetchUserSubscriptions(p.loggedUser.id);
  return addUserInfo(sub[listName], p.loggedUser ? mySub.subscriptions : []);
}

// Actions and field setters return the response. If they throw, the error is
// logged by the controller, which responds with a generic error.

/** @type {Record<string, (params: any, features: Features) => Promise<any>>} */
const publicActions = {
  subscriptions: (p) => fetchSubscriptionList(p, 'subscriptions'),
  subscribers: (p) => fetchSubscriptionList(p, 'subscribers'),
  delete: async function (p, features) {
    if (!p.loggedUser?.id) return { error: 'Please log in first' };
    const { id, handle, name } = p.loggedUser;
    console.log(`deleting user id: ${id}, handle: ${handle}`);
    /** @type {{ error?: string }} */
    const { error } = await new Promise((resolve) =>
      userModel.delete(features, { _id: id }, resolve),
    );
    if (error) return { error };
    console.log('deleted user', id);
    notifEmails.sendUserDeleted(id, name);
    return {
      ok: 1,
      message: 'Your Openwhyd account was deleted. Sorry to see you leave...',
    };
  },
  askAccountDeletion: async function (p) {
    if (!p.loggedUser?.id) return { error: 'Please log in first' };
    notifEmails.askAccountDeletion(p.loggedUser.id, p.loggedUser.name);
    return { ok: 1, message: 'Thank you, we will get back to you shortly.' };
  },
};

const saveUser = (user) =>
  new Promise((resolve) => userModel.save(user, resolve));

function defaultSetter(fieldName) {
  return async function (p) {
    return saveUser({
      _id: p._id,
      [fieldName.replace('_', '.')]: p[fieldName],
    });
  };
}

const DEFAULT_PROFILE_IMAGE = '/images/blank_user.gif';

/**
 * Moves an image uploaded by the user to a user data directory.
 * @param {string} uploadedImg - path of the uploaded image, must have been uploaded by `uId`
 * @param {string} toDir - e.g. uploadCtr.config.uAvatarImgDir
 * @param {string} uId - id of the logged in user
 * @param {string | undefined} currentImg - path of the user's current image, from the db
 * @returns {Promise<string>} the new path of the image
 */
function moveUploadedImage(uploadedImg, toDir, uId, currentImg) {
  const newFilename = uploadCtr.getMovedFilePath(uploadedImg, toDir);
  // in case of duplicate request (e.g. double-click on "save"), the same
  // uploaded image may have been moved already by a previous request from the
  // same user => no need to move it again.
  // Note: we can't just check that the destination file exists, because it
  // could belong to another user. (Unlike the user's current image)
  if (currentImg && currentImg === newFilename) {
    console.warn(
      `[api.user] image already moved to ${newFilename} => skipping`,
    );
    return Promise.resolve(newFilename);
  }
  return new Promise((resolve, reject) =>
    uploadCtr.moveTo(uploadedImg, toDir, '' + uId, (err, newFilename) =>
      err ? reject(err) : resolve(newFilename),
    ),
  );
}

/**
 * Deletes the previous image of a user, if it was replaced.
 * @param {string | null} previousImg
 * @param {string | null} newImg
 */
async function deletePreviousImage(previousImg, newImg) {
  if (!previousImg || previousImg === newImg) return;
  console.log('deleting previous image: ' + previousImg);
  try {
    await uploadCtr.deleteFile(previousImg);
  } catch (err) {
    console.warn(
      `[api.user] failed to delete previous image ${previousImg}: ${err.message}`,
    );
  }
}

/** @type {Record<string, (params: any, features: Features) => Promise<any>>} */
const fieldSetters = {
  name: (p, features) =>
    new Promise((resolve, reject) => {
      userModel.renameUser(features, p._id, p.name, resolve).catch(reject);
    }),
  img: async function (p, features) {
    if (typeof p.img !== 'string')
      return { error: PROFILE_IMAGE_UPDATE_FAILED };
    const user = await fetchUserByUid(p._id);
    if (!user) return { error: 'user not found' };
    const oldImageToDelete = hasProfileImage(user) ? user.img : null;
    let newFilename;
    try {
      newFilename = !hasProfileImage(p)
        ? DEFAULT_PROFILE_IMAGE // don't store arbitrary values
        : await moveUploadedImage(
            p.img,
            uploadCtr.config.uAvatarImgDir,
            p._id,
            user.img,
          );
    } catch (e) {
      // Note: the error was already logged by uploadCtr.renameTo()
      return { error: PROFILE_IMAGE_UPDATE_FAILED };
    }
    const savedUser = await defaultSetter('img')({
      _id: p._id,
      img: newFilename,
    });
    await deletePreviousImage(oldImageToDelete, newFilename);
    // Auth0 refers to /img/u/<uid>, which redirects to the current image.
    // It may not know that URL yet, if the user logged in a while ago.
    features.auth?.setUserPicture(p._id, config.userImg(p._id));
    return savedUser;
  },
  cvrImg: async function (p) {
    if (typeof p.cvrImg !== 'string')
      return { error: COVER_IMAGE_UPDATE_FAILED };
    const user = await fetchUserByUid(p._id);
    if (!user) return { error: 'user not found' };
    const oldImageToDelete =
      user.cvrImg && !user.cvrImg.includes('blank') ? user.cvrImg : null;
    let newFilename = null; // null => remove cvrImg attribute
    if (!p.cvrImg.includes('blank')) {
      try {
        newFilename = await moveUploadedImage(
          p.cvrImg,
          uploadCtr.config.uCoverImgDir,
          p._id,
          user.cvrImg,
        );
      } catch (e) {
        // Note: the error was already logged by uploadCtr.renameTo()
        return { error: COVER_IMAGE_UPDATE_FAILED };
      }
    }
    const savedUser = newFilename
      ? await defaultSetter('cvrImg')({ _id: p._id, cvrImg: newFilename })
      : await new Promise((resolve) =>
          userModel.update(p._id, { $unset: { cvrImg: 1 } }, resolve),
        );
    await deletePreviousImage(oldImageToDelete, newFilename);
    return savedUser;
  },
  pwd: async function (p, features) {
    const user = await fetchUserByUid(p._id);
    if (!user) return { error: 'user not found' };
    if (features.auth?.sendPasswordChangeRequest) {
      await features.auth.sendPasswordChangeRequest(user.email);
      return { error: 'We sent you an email to change your password.' };
    }
    if (user.pwd !== userModel.md5(p.oldPwd || ''))
      return { error: 'Your current password is incorrect' };
    const savedUser = await defaultSetter('pwd')({
      _id: p._id,
      pwd: userModel.md5(p.pwd),
    });
    notifEmails.sendPasswordUpdated(p._id, user.email);
    return savedUser;
  },
  handle: (p, features) =>
    new Promise((resolve) =>
      userModel.setHandle(features, p._id, p.handle, resolve),
    ),
  email: async function (/*p, features*/) {
    return {
      error:
        'Changing your email address is disabled. Please contact us if you need to update it.',
    };
    /*
    p.email = emailModel.normalize(p.email);
    if (!emailModel.validate(p.email))
      cb({ error: 'This email address is invalid' });
    else
      userModel.fetchByEmail(p.email, async function (existingUser) {
        if (!existingUser) {
          notifEmails.sendEmailUpdated(p._id, p.email);
          const savedUser = await new Promise((resolve) =>
            defaultSetter('email')(p, resolve),
          );
          if (savedUser) features.auth?.setUserEmail(p._id, p.email);
          cb(savedUser);
        } else if ('' + existingUser._id == p._id)
          // no change
          cb({ email: p.email });
        else cb({ error: 'This email already belongs to another user' });
      });
    */
  },
  pref: async function (p) {
    // type each provided pref value accordingly to defaults. "true" boolean was translated to "1"
    for (const i in p.pref)
      p.pref[i] =
        typeof userModel.DEFAULT_PREF[i] == 'boolean'
          ? p.pref[i] == 1
          : p.pref[i];
    return new Promise((resolve) => userModel.setPref(p._id, p.pref, resolve));
  },
  twId: (p) =>
    new Promise((resolve) =>
      userModel.setTwitterId(p._id, p.twId, p.twTok, p.twSec, resolve),
    ),
  bio: defaultSetter('bio'),
  loc: defaultSetter('loc'),
  lnk_home: defaultSetter('lnk_home'),
  lnk_fb: defaultSetter('lnk_fb'),
  lnk_tw: defaultSetter('lnk_tw'),
  lnk_sc: defaultSetter('lnk_sc'),
  lnk_yt: defaultSetter('lnk_yt'),
  lnk_igrm: defaultSetter('lnk_igrm'),
};

function hasProfileImage(user) {
  return user.img?.indexOf('blank_user.gif') == -1;
}

function hasSubscribed(loggedUser, user, cb) {
  user = user || {};
  const uId = user.id || user._id;
  if (uId && loggedUser)
    followModel.get({ uId: loggedUser.id, tId: uId }, function (err, res) {
      user.isSubscribing = !!res;
      cb(user);
    });
  else cb(user);
}

function countUserSubscr(user, cb) {
  const uId = '' + user._id;
  followModel.countSubscriptions(uId, function (res) {
    user.nbSubscriptions = res;
    followModel.countSubscribers(uId, function (res) {
      user.nbSubscribers = res;
      cb(user);
    });
  });
}

function countUserPosts(user, cb) {
  postModel.countUserPosts(user.id, function (res) {
    user.nbPosts = res;
    cb(user);
  });
}

function countUserLikes(user, cb) {
  postModel.countLovedPosts(user.id, function (res) {
    user.nbLikes = res;
    cb(user);
  });
}

exports.fetchUserData = function (user, cb) {
  const ops = [countUserSubscr, countUserPosts, countUserLikes];
  (function next() {
    if (!ops.length) cb(user);
    else ops.pop().apply(null, [user, next]);
  })();
};

async function fetchUserById(uId, options = {}) {
  const user = await fetchUserByUid(uId);
  if (!user) return { error: 'user not found' };
  user.pl = await userModel.fetchPlaylists(user, {});
  if (options.excludePrivateFields) {
    delete user.pwd;
    delete user.email;
    delete user.lastFm;
    delete user.pref;
    delete user.fbTok;
    delete user.twTok;
    delete user.twSec;
  }
  if (options.includeSubscr) {
    await new Promise((resolve) => countUserSubscr(user, resolve));
  }
  return user;
}

async function fetchUserByIdOrHandle(uidOrHandle, options) {
  if (typeof uidOrHandle !== 'string') return { error: 'user not found' };
  const user =
    (await userModel.fetchAndProcessUserById(uidOrHandle)) ??
    (await new Promise((resolve) =>
      userModel.fetchByHandle(uidOrHandle, resolve),
    ));
  return user?.id
    ? fetchUserById(user.id, options)
    : { error: 'user not found' };
}

/** @returns {Promise<any>} the response, or undefined if the request is not a public one */
async function handlePublicRequest(
  loggedUser,
  reqParams,
  features,
  isPostRequest,
) {
  // transforming sequential parameters to named parameters
  reqParams = snip.translateFields(reqParams, SEQUENCED_PARAMETERS);

  // ignore inherited properties, e.g. `?action=constructor`
  const handler = Object.keys(publicActions).includes('' + reqParams.action)
    ? publicActions[reqParams.action]
    : undefined;
  if (handler === publicActions.delete && !isPostRequest) {
    // compare handlers instead of action names, because `?action[]=delete` also resolves to this handler
    console.warn(
      `[api.user] rejected account deletion: not a POST request, uId: ${loggedUser?.id}`,
    );
    return { error: DELETION_REQUIRES_POST };
  }
  if (handler) {
    reqParams.loggedUser = loggedUser;
    return handler(reqParams, features);
  }
  if (!reqParams.id) return undefined;

  reqParams.excludePrivateFields = true;
  const user = await fetchUserByIdOrHandle(reqParams.id, reqParams);
  if (user.error) return user;
  if (reqParams.countLikes)
    await new Promise((resolve) => countUserLikes(user, resolve));
  if (reqParams.countPosts)
    await new Promise((resolve) => countUserPosts(user, resolve));
  if (reqParams.isSubscr)
    await new Promise((resolve) => hasSubscribed(loggedUser, user, resolve));
  return user;
}

async function handleAuthRequest(loggedUser, reqParams, features) {
  // make sure a registered user is logged, or return an error page
  if (!loggedUser) return { error: 'user not logged in' };

  reqParams._id = loggedUser._id;

  const toUpdate = Object.keys(fieldSetters).filter(
    (fieldName) => reqParams[fieldName] !== undefined,
  );
  if (!toUpdate.length) return fetchUserById(loggedUser._id, reqParams);

  toUpdate.reverse();
  const result = {};
  for (const fieldName of toUpdate) {
    console.log('calling field setter: ', fieldName);
    reqParams._id = loggedUser._id; // force the logged user id
    const fieldResult = await fieldSetters[fieldName](reqParams, features);
    for (const [key, value] of Object.entries(fieldResult ?? {}))
      result[key] = value || result[key];
  }
  return result;
}

// old name: setUserFields()
async function handleRequest(loggedUser, reqParams, features, isPostRequest) {
  console.log('api.user.handleRequest', {
    action: reqParams.action ?? '(EDIT)',
  });
  try {
    return (
      (await handlePublicRequest(
        loggedUser,
        reqParams,
        features,
        isPostRequest,
      )) ?? (await handleAuthRequest(loggedUser, reqParams, features))
    );
  } catch (error) {
    return { error }; // will be logged, and replaced by a generic error message, by localRendering()
  }
}

// these error messages are intended to be displayed to the user, they can be
// returned by the API => they must not contain technical details.
// any other error will be logged, and replaced by a generic error message.
const USER_FACING_ERRORS = [
  'user not found',
  'Please log in first',
  DELETION_REQUIRES_POST,
  'user not logged in',
  'You must enter a username', // from userModel.setHandle()
  /^Must be at least \d+ characters long$/,
  /^Must be less than \d+ characters long$/,
  'Special characters are not allowed',
  'Numbers are not allowed',
  'This username is reserved',
  'This username is taken by another user',
  'Invalid name', // from userModel.renameUser()
  'We sent you an email to change your password.',
  'Your current password is incorrect',
  'Changing your email address is disabled. Please contact us if you need to update it.',
  'This email address is invalid',
  'This email already belongs to another user',
  PROFILE_IMAGE_UPDATE_FAILED, // cause already logged by uploadCtr.renameTo()
  COVER_IMAGE_UPDATE_FAILED, // cause already logged by uploadCtr.renameTo()
  userModel.ACCOUNT_DELETION_FAILED, // cause already logged by userModel.delete()
];

function localRendering(reqParams, result) {
  if (result) delete result.pwd;
  const r = sanitizeApiResponse(
    'api.user.' + (reqParams._action || 'controller'),
    result,
    USER_FACING_ERRORS,
  );
  return reqParams.callback ? snip.renderJsCallback(reqParams.callback, r) : r;
}

/** @param {Features} features */
exports.controller = async function (request, reqParams, response, features) {
  request.logToConsole('api.user.controller', reqParams);
  reqParams = reqParams || {};

  const loggedUser = await request.checkLogin(/*response*/);
  const isPostRequest = request.method.toLowerCase() === 'post';
  if (reqParams.action === 'export' && loggedUser) {
    // only the data of the logged in user can be exported from here
    await userModel.renderDataExport(response, '' + loggedUser._id);
    return;
  }
  const result = await handleRequest(
    loggedUser,
    isPostRequest ? request.body : reqParams,
    features,
    isPostRequest,
  );
  response.renderJSON(localRendering(reqParams, result));
};

// tests: run the following line(s) in the javascript console of a openwhyd page:
// $.get("http://localhost:8080/api/user?callback=alert");
// $.getJSON("http://localhost:8080/api/user?callback=?", function(a){console.log(a);});
