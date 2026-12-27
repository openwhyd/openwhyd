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

/** @type {Record<string, (params: any, cb: (any) => void, features: Features) => void>} */
const publicActions = {
  subscriptions: function (p, cb) {
    if (!p || !p.id) cb({ error: 'user not found' });
    else
      followModel.fetchUserSubscriptions(p.id, function (sub) {
        userModel.fetchUserBios(sub.subscriptions, function () {
          if (p.loggedUser && p.loggedUser.id != p.id)
            followModel.fetchUserSubscriptions(
              p.loggedUser.id,
              function (mySub) {
                cb(
                  sub
                    ? addUserInfo(
                        sub.subscriptions,
                        mySub ? mySub.subscriptions : [],
                      )
                    : null,
                );
              },
            );
          else
            cb(
              sub
                ? addUserInfo(
                    sub.subscriptions,
                    p.loggedUser ? sub.subscriptions : [],
                  )
                : null,
            );
        });
      });
  },
  subscribers: function (p, cb) {
    if (!p || !p.id) cb({ error: 'user not found' });
    else
      followModel.fetchUserSubscriptions(p.id, function (sub) {
        userModel.fetchUserBios(sub.subscribers, function () {
          if (p.loggedUser && p.loggedUser.id != p.id)
            followModel.fetchUserSubscriptions(
              p.loggedUser.id,
              function (mySub) {
                cb(
                  sub
                    ? addUserInfo(
                        sub.subscribers,
                        mySub ? mySub.subscriptions : [],
                      )
                    : null,
                );
              },
            );
          else
            cb(
              sub
                ? addUserInfo(
                    sub.subscribers,
                    p.loggedUser ? sub.subscriptions : [],
                  )
                : null,
            );
        });
      });
  },
  delete: function (p, cb, features) {
    if (!p || !p.loggedUser || !p.loggedUser.id)
      cb({ error: 'Please log in first' });
    else {
      console.log(
        `deleting user id: ${p.loggedUser.id}, handle: ${p.loggedUser.handle}`,
      );
      userModel.delete(features, { _id: p.loggedUser.id }, function (r) {
        if (r.error) {
          cb({ error: r.error });
          return;
        }
        console.log('deleted user', p.loggedUser.id);
        notifEmails.sendUserDeleted(p.loggedUser.id, p.loggedUser.name);
        cb({
          ok: 1,
          message:
            'Your Openwhyd account was deleted. Sorry to see you leave...',
        });
      });
    }
  },
  askAccountDeletion: function (p, cb) {
    if (!p || !p.loggedUser || !p.loggedUser.id)
      cb({ error: 'Please log in first' });
    else {
      notifEmails.askAccountDeletion(p.loggedUser.id, p.loggedUser.name);
      cb({ ok: 1, message: 'Thank you, we will get back to you shortly.' });
    }
  },
};

function defaultSetter(fieldName) {
  return function (p, cb) {
    const u = { _id: p._id };
    u[fieldName.replace('_', '.')] = p[fieldName];
    userModel.save(u, cb);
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

/** @type {Record<string, (params: any, cb: (any) => void, features: Features) => void>} */
const fieldSetters = {
  name: function (p, cb, features) {
    userModel.renameUser(features, p._id, p.name, cb);
  },
  img: function (p, cb, features) {
    if (typeof p.img !== 'string')
      return cb({ error: PROFILE_IMAGE_UPDATE_FAILED });
    userModel.fetchByUid(p._id, async function (user) {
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
        cb({ error: PROFILE_IMAGE_UPDATE_FAILED });
        return;
      }
      defaultSetter('img')({ _id: p._id, img: newFilename }, cb);
      if (oldImageToDelete && oldImageToDelete !== newFilename) {
        console.log('deleting previous profile pic: ' + oldImageToDelete);
        await uploadCtr
          .deleteFile(oldImageToDelete)
          .catch((err) =>
            console.warn(
              `[api.user] failed to delete previous profile image ${oldImageToDelete}: ${err.message}`,
            ),
          );
      }
      // Auth0 refers to /img/u/<uid>, which redirects to the current image.
      // It may not know that URL yet, if the user logged in a while ago.
      features.auth?.setUserPicture(p._id, config.userImg(p._id));
    });
  },
  cvrImg: function (p, cb) {
    if (typeof p.cvrImg !== 'string')
      return cb({ error: COVER_IMAGE_UPDATE_FAILED });
    userModel.fetchByUid(p._id, async function (user) {
      const oldImageToDelete =
        user.cvrImg && user.cvrImg.indexOf('blank') == -1 ? user.cvrImg : null;
      let newFilename = null; // null => remove cvrImg attribute
      if (p.cvrImg.indexOf('blank') == -1) {
        try {
          newFilename = await moveUploadedImage(
            p.cvrImg,
            uploadCtr.config.uCoverImgDir,
            p._id,
            user.cvrImg,
          );
        } catch (e) {
          // Note: the error was already logged by uploadCtr.renameTo()
          cb({ error: COVER_IMAGE_UPDATE_FAILED });
          return;
        }
      }
      if (!newFilename) {
        userModel.update(p._id, { $unset: { cvrImg: 1 } }, cb); // remove cvrImg attribute
      } else {
        defaultSetter('cvrImg')({ _id: p._id, cvrImg: newFilename }, cb);
      }
      if (oldImageToDelete && oldImageToDelete !== newFilename) {
        console.log('deleting previous cover image: ' + oldImageToDelete);
        uploadCtr
          .deleteFile(oldImageToDelete)
          .catch((err) =>
            console.warn(
              `[api.user] failed to delete previous cover image ${oldImageToDelete}: ${err.message}`,
            ),
          );
      }
    });
  },
  pwd: function (p, cb, features) {
    userModel.fetchByUid(p._id, function (item) {
      if (features.auth?.sendPasswordChangeRequest) {
        features.auth
          .sendPasswordChangeRequest(item.email)
          .then(() =>
            cb({ error: 'We sent you an email to change your password.' }),
          );
      } else if (item && item.pwd == userModel.md5(p.oldPwd || '')) {
        defaultSetter('pwd')({ _id: p._id, pwd: userModel.md5(p.pwd) }, cb);
        notifEmails.sendPasswordUpdated(p._id, item.email);
      } else cb({ error: 'Your current password is incorrect' });
    });
  },
  handle: function (p, cb, features) {
    userModel.setHandle(features, p._id, p.handle, cb);
  },
  email: function (p, cb /*, features*/) {
    cb({
      error:
        'Changing your email address is disabled. Please contact us if you need to update it.',
    });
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
  pref: function (p, cb) {
    // type each provided pref value accordingly to defaults. "true" boolean was translated to "1"
    for (const i in p.pref)
      p.pref[i] =
        typeof userModel.DEFAULT_PREF[i] == 'boolean'
          ? p.pref[i] == 1
          : p.pref[i];
    userModel.setPref(p._id, p.pref, cb);
  },
  twId: function (p, cb) {
    userModel.setTwitterId(p._id, p.twId, p.twTok, p.twSec, cb);
  },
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

function fetchUserById(uId, options, cb) {
  options = options || {};
  userModel.fetchByUid(uId, function (user) {
    if (!user) return cb();
    userModel.fetchPlaylists(user, {}, async function (playlists) {
      user.pl = playlists || user.pl;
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
      cb(user);
    });
  });
}

async function fetchUserByIdOrHandle(uidOrHandle, options, cb) {
  if (typeof uidOrHandle !== 'string') return cb({ error: 'user not found' });
  function returnUser(u) {
    const uId = (u || {}).id;
    if (!uId) cb({ error: 'user not found' });
    else fetchUserById(uId, options, cb);
  }
  const u = await userModel.fetchAndProcessUserById(uidOrHandle);
  if (u?.id) returnUser(u);
  else userModel.fetchByHandle(uidOrHandle, returnUser);
}

function handlePublicRequest(
  loggedUser,
  reqParams,
  callback,
  features,
  isPostRequest,
) {
  // transforming sequential parameters to named parameters
  reqParams = snip.translateFields(reqParams, SEQUENCED_PARAMETERS);

  const handler = publicActions[reqParams.action];
  if (handler === publicActions.delete && !isPostRequest) {
    // compare handlers instead of action names, because `?action[]=delete` also resolves to this handler
    console.warn(
      `[api.user] rejected account deletion: not a POST request, uId: ${loggedUser?.id}`,
    );
    callback({ error: DELETION_REQUIRES_POST });
    return true;
  }
  if (handler) {
    reqParams.loggedUser = loggedUser;
    handler(reqParams, callback, features);
    return true;
  } else if (reqParams.id) {
    reqParams.excludePrivateFields = true;
    fetchUserByIdOrHandle(reqParams.id, reqParams, function (u) {
      const tasks = [callback];
      if (reqParams.isSubscr)
        tasks.push(function (u, next) {
          hasSubscribed(loggedUser, u, next);
        });
      if (reqParams.countPosts) tasks.push(countUserPosts);
      if (reqParams.countLikes) tasks.push(countUserLikes);
      (function next() {
        const fct = tasks.pop();
        fct && fct(u, next);
      })();
    });
    return true;
  }
}

function handleAuthRequest(loggedUser, reqParams, callback, features) {
  // make sure a registered user is logged, or return an error page
  if (false == loggedUser) return callback({ error: 'user not logged in' });

  reqParams._id = loggedUser._id;

  const toUpdate = [];
  for (const i in fieldSetters)
    if (reqParams[i] !== undefined) toUpdate.push(i);

  if (toUpdate.length) {
    const result = {};
    (function setNextField(prevResult) {
      if (prevResult)
        for (const i in prevResult) result[i] = prevResult[i] || result[i];
      if (!toUpdate.length) callback(result);
      else {
        const fieldName = toUpdate.pop();
        console.log('calling field setter: ', fieldName);
        reqParams._id = loggedUser._id; // force the logged user id
        fieldSetters[fieldName](reqParams, setNextField, features);
      }
    })();
  } else {
    fetchUserById(loggedUser._id, reqParams, callback);
  }
}

// old name: setUserFields()
function handleRequest(
  loggedUser,
  reqParams,
  callback,
  features,
  isPostRequest,
) {
  console.log('api.user.handleRequest', {
    action: reqParams.action ?? '(EDIT)',
  });
  try {
    if (
      handlePublicRequest(
        loggedUser,
        reqParams,
        callback,
        features,
        isPostRequest,
      )
    )
      return true;
  } catch (e) {
    return callback({ error: e });
  }
  return handleAuthRequest(loggedUser, reqParams, callback, features);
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
  handleRequest(
    loggedUser,
    isPostRequest ? request.body : reqParams,
    (result) => response.renderJSON(localRendering(reqParams, result)),
    features,
    isPostRequest,
  );
};

// tests: run the following line(s) in the javascript console of a openwhyd page:
// $.get("http://localhost:8080/api/user?callback=alert");
// $.getJSON("http://localhost:8080/api/user?callback=?", function(a){console.log(a);});
