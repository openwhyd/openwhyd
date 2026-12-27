// @ts-check

/**
 * @param {typeof process.env} env
 * @returns {import('../my-http-wrapper/http/AuthFeatures').AuthFeatures}
 */
exports.makeAuthFeatures = (env) => {
  const {
    Auth0Wrapper,
    getAuthenticatedUser,
    hasJustLoggedIn,
    mapToOpenwhydUser,
  } = require('.');

  const auth0 = new Auth0Wrapper(env); // throws if required env vars are missing

  return {
    /**
     * Attach /login, /logout, and /signup routes to Express.js application server.
     * @param {import('express').Express} app
     * @param {string} urlPrefix
     */
    injectExpressRoutes(app, urlPrefix) {
      // attach /login, /logout, and /callback routes to the baseURL
      app.use(auth0.makeExpressAuthMiddleware(urlPrefix));

      // redirects to Auth0's sign up dialog
      app.get(
        '/signup',
        auth0.makeSignupRoute({
          returnTo: '/register', // so we can create the user in our database too
        }),
      );
    },

    getAuthenticatedUser(request) {
      const oidcUser = getAuthenticatedUser(request);
      if (!oidcUser) {
        // @ts-ignore // introduced for legacy auth/session, still used for whydUid
        delete request.session;
      }
      return oidcUser ? mapToOpenwhydUser(oidcUser) : null;
    },

    hasJustLoggedIn(request) {
      return hasJustLoggedIn(request);
    },

    async sendPasswordChangeRequest(email) {
      await auth0.sendPasswordChangeRequest(email);
    },

    /**
     * @param {string} userId
     * @param {string} username
     * @returns {Promise<{ usernameTaken: boolean }>} usernameTaken is true if Auth0 already has that username for another account.
     */
    async setUserHandle(userId, username) {
      try {
        await auth0.patchUser(userId, { username });
      } catch (err) {
        if (err.message.endsWith('The specified new username already exists'))
          return { usernameTaken: true }; // expected user error => not logged
        console.trace('failed to send username change to Auth0:', err);
      }
      return { usernameTaken: false };
    },

    async setUserEmail(userId, email) {
      await auth0.patchUser(userId, { email }).catch((err) => {
        if (
          !err.message.endsWith(
            'User with old email does not exist in Auth0 database',
          )
        ) {
          // this happens when the email address has already been updated <= workaround to cover a bug in our settings page
          console.trace('failed to pass new user email to Auth0:', err);
        }
      });
    },

    /**
     * @param {string} userId
     * @param {string} name
     * @throws {ManagementApiError} e.g. if name is too short
     */
    async setUserProfileName(userId, name) {
      await auth0.patchUser(userId, { name });
    },

    /**
     * Never throws: Openwhyd does not depend on the picture stored by Auth0.
     * @param {string} userId
     * @param {string} pictureUrl - absolute URL
     */
    async setUserPicture(userId, pictureUrl) {
      await auth0
        .patchUser(userId, { picture: pictureUrl })
        .catch((err) =>
          console.error(
            `[auth0] failed to update the picture of user ${userId}: ${err.message}`,
          ),
        );
    },

    /**
     * @param {string} userId
     * @throws {ManagementApiError} if the user could not be deleted from Auth0
     */
    async deleteUser(userId) {
      await auth0.deleteUser(userId).catch((err) => {
        // already deleted, e.g. when retrying after another step of the deletion failed
        if (err.statusCode !== 404) throw err;
      });
    },
  };
};
