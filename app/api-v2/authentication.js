// @ts-check

const {
  auth,
  requiredScopes,
  InsufficientScopeError,
} = require('express-oauth2-jwt-bearer');

const { getUserIdFromOidcUser } = require('../lib/auth0/index.js');
const mongodb = require('../models/mongodb.js');
const {
  userCollection,
  UserNotFoundError,
} = require('../infrastructure/mongodb/UserCollection.js');
const { ErrorWithStatusCode } = require('../lib/ErrorWithStatusCode.js');
const { makeAuthenticationError } = require('./errors.js');

/**
 * @param {{ issuerBaseURL: string, urlPrefix: string }} authParams
 */
exports.makeAuthenticator = (authParams) => {
  const useAuth = auth({
    issuerBaseURL: authParams.issuerBaseURL, // identifier of the Auth0 account
    audience: `${authParams.urlPrefix}/api/v2/`, // identifier of Openwhyd API v2, as set on Auth0
    tokenSigningAlg: 'RS256', // as provided by Auth0's quickstart, after creating the API
  });

  /**
   * Read the JWT Access Token from the Authorization header and return the corresponding user, if valid.
   * @param {import('express').Request} request
   * @param {import('express').Response} response
   * @param {string} requiredScope
   * @throws {ErrorWithStatusCode} if token is invalid or lacks the required scope
   */
  return async function getUserFromAuthorizationHeader(
    request,
    response,
    requiredScope,
  ) {
    // Call the auth middleware programmatically to check the access token, and intercept errors
    // (e.g. InvalidTokenError), so they can be handled by caller, instead of by Express.
    await new Promise((resolve, reject) =>
      useAuth(request, response, (err) =>
        err ? reject(makeAuthenticationError(err)) : resolve(),
      ),
    );
    await new Promise((resolve, reject) =>
      requiredScopes(requiredScope)(request, response, (err) => {
        if (err instanceof InsufficientScopeError)
          return reject(
            new ErrorWithStatusCode(
              403,
              `Your access token lacks the "${requiredScope}" scope. Please request a new one that includes it.`,
            ),
          );
        if (err) return reject(err);
        resolve(null);
      }),
    );
    // Successful requests will have the following properties added to them:
    // - auth.token: The raw JWT token.
    // - auth.header: The decoded JWT header.
    // - auth.payload: The decoded JWT payload.
    // cf https://github.com/auth0/node-oauth2-jwt-bearer/blob/main/packages/express-oauth2-jwt-bearer/src/index.ts#L73
    const userId = getUserIdFromOidcUser(request.auth?.payload ?? {});
    const unknownUser = new ErrorWithStatusCode(
      401,
      'The user of this access token was not found on Openwhyd. Please sign up on openwhyd.org, or log in with another account.',
    );
    if (!userId || !mongodb.isObjectId(userId)) throw unknownUser;
    try {
      return await userCollection.getByUserId(userId);
    } catch (err) {
      throw err instanceof UserNotFoundError ? unknownUser : err;
    }
  };
};
