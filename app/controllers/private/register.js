// @ts-check

/**
 * register controller
 * register new users coming from the /invite form
 * @author adrienjoly, whyd
 */

const config = require('../../models/config.js');
const userModel = require('../../models/user.js');
const followModel = require('../../models/follow.js');
const emailModel = require('../../models/email.js'); // for validation
const notifModel = require('../../models/notif.js');
const inviteController = require('../invite.js');
const userApi = require('../../controllers/api/user.js');
const htmlRedirect = require('../../templates/logging.js').htmlRedirect;
const genuine = require('../../genuine.js');
const notifEmails = require('../../models/notifEmails.js');
const { logError } = require('../../lib/log-error.js');

const ENFORCE_GENUINE_SIGNUP = true;
const { genuineSignupSecret } = process.appParams;
const onboardingUrl = '/';
const checkInvites = false;

function follow(user, userToFollow, ctx) {
  followModel.add(
    {
      uId: user.id,
      uNm: user.name,
      tId: userToFollow.id,
      tNm: userToFollow.name,
      ctx: ctx,
    },
    function (err) {
      if (err)
        logError(
          `[register] follow, uId: ${user.id}, tId: ${userToFollow.id}`,
          err,
        );
      else console.log('auto follow: ', user.name, userToFollow.name);
    },
  );
}

function renderError(request, getParams, response, errorMsg) {
  const json = { error: errorMsg };
  response[getParams.ajax == 'iframe' ? 'renderWrappedJSON' : 'renderJSON'](
    json,
  );
}

/** Callers must handle the rejection of the returned promise. */
async function connectWithInviter(storedUser, inviterId) {
  const inviteSender = {
    id: inviterId,
    name: await userModel.fetchUserNameById(inviterId),
  };
  follow(storedUser, inviteSender, 'invite');
  follow(inviteSender, storedUser, 'invite');
  notifModel.inviteAccepted(inviterId, storedUser);
}

/** Callers must handle the rejection of the returned promise. */
async function sendWelcomeEmail(storedUser) {
  console.log('sending welcome email', storedUser.email, storedUser.iBy);
  const inviteSender = storedUser.iBy
    ? await userModel.fetchAndProcessUserById(storedUser.iBy)
    : null;
  notifEmails.sendRegWelcomeAsync(storedUser, inviteSender);
}

/**
 * called when user submits the form from register.html
 * Callers must handle the rejection of the returned promise, e.g. in case of database error.
 */
exports.registerInvitedUser = async function (request, user, response) {
  request.logToConsole(
    'register.registerInvitedUser',
    user
      ? {
          inviteCode: user.inviteCode,
          email: user.email,
          name: user.name,
          iBy: user.iBy,
          iPo: user.iPo,
          iRf: user.iRf,
          iPg: user.iPg,
          sTk: user.sTk || '', // signup token (genuine client check)
          ajax: user.ajax,
        }
      : null,
  );

  user = user || {};

  const error = !user.ajax ? inviteController.renderRegisterPage : renderError;

  if (ENFORCE_GENUINE_SIGNUP) {
    if (!user.sTk || typeof user.sTk !== 'string')
      return error(request, user, response, 'Invalid sTk');
    const genuineToken = genuine.checkSignupToken(
      genuineSignupSecret,
      user.sTk || '',
      request,
    );
    if (!genuineToken)
      return error(request, user, response, 'Non genuine signup request');
  }

  if (!user.name)
    return error(request, user, response, 'Please enter your name');

  if (!user.password)
    return error(request, user, response, 'Please enter a password');

  if (!user.email)
    return error(request, user, response, 'Please enter your email');

  if (checkInvites && !user.inviteCode)
    return error(request, user, response, 'Invalid invite code');

  user.email = emailModel.normalize(user.email);

  if (!emailModel.validate(user.email))
    return error(request, user, response, 'This email address is invalid');

  if (user.name == 'Your Name' || user.name.trim() == '')
    return error(request, user, response, "Don't you have a name, dude ?");

  if (user.password == 'password')
    return error(
      request,
      user,
      response,
      'You have to set your password first',
    );
  else if (user.password.length < 4 || user.password.length > 32)
    return error(
      request,
      user,
      response,
      'Your password must be between 4 and 32 characters',
    );
  //else if (!pwdRegex.test(user.password))
  //	return error(request, user, response, "Your password contains invalid characters");

  async function registerUser() {
    const existingUser = await new Promise((resolve) =>
      userModel.fetchByEmail(user.email, resolve),
    );
    if (existingUser)
      return error(
        request,
        user,
        response,
        'This email address is already registered on whyd',
      );

    const dbUser = {
      name: user.name,
      email: user.email,
      pwd: userModel.md5(user.password),
      img: '/images/blank_user.gif', //"https://www.gravatar.com/avatar/" + userModel.md5(user.email)
    };

    if (user.iBy) dbUser.iBy = user.iBy; // invited by (user id)
    if (user.iPo) dbUser.iPo = user.iPo; // invited on post (id)
    if (user.iRf) dbUser.iRf = user.iRf; // referer of invite page (for analytics)
    if (user.iPg) dbUser.iPg = user.iPg; // invite page (e.g. user profile)

    /** @type {any} */
    const storedUser = await new Promise((resolve) =>
      userModel.save(dbUser, resolve),
    );
    if (!storedUser)
      return error(
        request,
        user,
        response,
        'Oops, your registration failed... Please try again!',
      );

    userModel.removeInvite(user.inviteCode);

    // the user is registered => the next steps must not prevent them from logging in
    if (user.iBy)
      await connectWithInviter(storedUser, user.iBy).catch((err) =>
        logError(
          `[register] connectWithInviter, uId: ${storedUser.id}, iBy: ${user.iBy}`,
          err,
        ),
      );

    await loginAndRedirectTo(storedUser, onboardingUrl || '/');

    // let the promise run in the background => no await
    sendWelcomeEmail(storedUser).catch((err) =>
      logError(`[register] sendWelcomeEmail, uId: ${storedUser.id}`, err),
    );
  }

  async function loginAndRedirectTo(storedUser, url) {
    // legacy auth/session
    request.session = request.session || {};
    request.session.whydUid = storedUser.id || storedUser._id; // CREATING SESSION
    if (!user.ajax) {
      response.renderHTML(htmlRedirect(url));
      return;
    }
    const json = { redirect: url, uId: '' + storedUser._id };
    if (user.includeUser)
      json.user = await new Promise((resolve) =>
        userApi.fetchUserData(storedUser, resolve),
      );
    response[user.ajax === 'iframe' ? 'renderWrappedJSON' : 'renderJSON'](json);
  }

  if (user.iBy || checkInvites)
    await inviteController.checkInviteCode(
      request,
      user,
      response,
      registerUser,
    );
  else await registerUser();
};

/**
 * Returns the username chosen on Auth0 if it can be used as a handle, or undefined.
 * When undefined, the user can still pick a handle from their settings.
 * @param {import('../../lib/my-http-wrapper/http/AuthFeatures.js').OpenwhydUser} newUser
 * @returns {Promise<string | undefined>}
 */
async function getHandleForNewUser({ id, handle: username }) {
  if (!username) return undefined;
  const { handle, error } = userModel.validateHandle(username);
  if (!handle) {
    console.warn(`[register] username of new user ${id} not saved: ${error}`);
    return undefined;
  }
  const owner = await new Promise((resolve) =>
    userModel.fetchByHandle(handle, resolve),
  );
  if (owner) {
    console.warn(`[register] username of new user ${id} not saved: taken`);
    return undefined;
  }
  return handle;
}

/**
 * Let Auth0 (and its clients, e.g. native apps) refer to the user's current avatar.
 * This URL never changes, so it only has to be sent once per user.
 * @param {import('../../lib/my-http-wrapper/http/AuthFeatures.js').OpenwhydUser} userFromAuth0
 * @param {{ auth: import('../../lib/my-http-wrapper/http/AuthFeatures.js').AuthFeatures }} features
 */
function shareAvatarWithAuth0({ id, img }, features) {
  const avatarUrl = config.userImg(id);
  if (img !== avatarUrl) features.auth.setUserPicture(id, avatarUrl);
}

/**
 * Handler of API route used for user registration / signup.
 * @param {*} request
 * @param {*} getParams
 * @param {*} response
 * @param {{ auth: import('../../lib/my-http-wrapper/http/AuthFeatures.js').AuthFeatures }} features
 */
exports.controller = async function (request, getParams, response, features) {
  request.logToConsole('register.controller', request.method);
  const newUserFromAuth0 = features.auth?.getAuthenticatedUser(request);
  if (newUserFromAuth0) {
    /** @type {import('../../infrastructure/mongodb/types.js').UserDocument} */
    const existing = await new Promise((resolve) =>
      userModel.fetchByUid(newUserFromAuth0.id, resolve),
    );
    if (existing?.id) {
      console.log(
        `User signing up from Auth0 already exists in our database: ${existing.id}, handle: ${existing.handle}`,
      );
      // all users come here after logging in => also update the ones who signed up a while ago
      if (features.auth.hasJustLoggedIn(request))
        shareAvatarWithAuth0(newUserFromAuth0, features);
      response.renderHTML(htmlRedirect('/'));
      return;
    }
    if (!features.auth.hasJustLoggedIn(request)) {
      // e.g. session opened on another device before the account was deleted
      // => let Auth0 check that the user still exists, instead of re-creating their profile
      response.renderHTML(htmlRedirect('/login'));
      return;
    }
    const { handle: username, ...newUser } = newUserFromAuth0; // username is not validated yet
    if (newUser.img === config.userImg(newUser.id))
      newUser.img = '/images/blank_user.gif'; // otherwise, the avatar would redirect to itself
    console.log(
      `New user from Auth0, id: ${newUser.id}, username: ${username}`,
    );
    const handle = await getHandleForNewUser(newUserFromAuth0);
    // finalize user signup from Auth0, by persisting them into our database
    const storedUser = await new Promise((resolve) =>
      userModel.save({ ...newUser, ...(handle && { handle }) }, resolve),
    );
    if (storedUser) {
      console.log(
        `New user from Auth0, stored with _id: ${storedUser._id}, handle: ${storedUser.handle}`,
      );
      notifEmails.sendRegWelcomeAsync(storedUser);
      shareAvatarWithAuth0(newUserFromAuth0, features);
      response.renderHTML(htmlRedirect('/')); // in reality, this ends up redirecting to the consent request page
    } else {
      console.error(`New user from Auth0, failed to be stored in db`);
      renderError(
        request,
        storedUser,
        response,
        'Oops, your registration failed... Please reach out to contact@openwhyd.org',
      );
    }
  } else if (features.auth && request.method.toLowerCase() === 'post')
    response.notFound(); // signups are managed by Auth0
  else if (request.method.toLowerCase() === 'post')
    // sent by (new) register form
    await exports.registerInvitedUser(request, request.body, response);
  else if (features.auth)
    // the legacy signup form can't be used when Auth0 is enabled.
    // note: don't redirect to /signup, to prevent an infinite loop if Auth0's session can't be read
    response.redirect('/');
  else await inviteController.renderRegisterPage(request, getParams, response);
};
