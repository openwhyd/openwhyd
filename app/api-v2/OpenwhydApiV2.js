// @ts-check

const { Ajv } = require('ajv');
const {
  auth,
  requiredScopes,
  InsufficientScopeError,
} = require('express-oauth2-jwt-bearer');
const { rateLimit } = require('express-rate-limit');

const { getUserIdFromOidcUser } = require('../lib/auth0/index.js');
const mongodb = require('../models/mongodb.js');
const {
  userCollection,
  UserNotFoundError,
} = require('../infrastructure/mongodb/UserCollection.js');
const { ErrorWithStatusCode } = require('../lib/ErrorWithStatusCode.js');
const { makeAuthenticationError, sendError } = require('./errors.js');
const { MAX_COMMENT_LENGTH } = require('../models/comment.js');

/** @type {import('ajv').JSONSchemaType<import('../domain/api/Features.js').PostTrackRequest>} */
// @ts-ignore type checking for JSONSchemaType can only work if strictNullChecks is enabled
const schema = {
  type: 'object',
  properties: {
    url: { type: 'string' },
    title: { type: 'string' },
    thumbnail: { type: 'string', nullable: true },
    description: { type: 'string', nullable: true },
    toPlaylistId: { type: 'number', nullable: true },
  },
  required: ['url', 'title'],
  additionalProperties: false,
};

/**
 * Parse track data from request's payload/body.
 * @param {import('express').Request['body']} requestBody
 */
function validatePostTrackRequest(requestBody) {
  const ajv = new Ajv();
  const validate = ajv.compile(schema);
  const postTrackRequest = validate(requestBody);
  if (!postTrackRequest)
    throw new ErrorWithStatusCode(
      400,
      `Invalid postTrack request: ${ajv.errorsText(validate.errors)}`,
    );
  // The type assertion below can be removed after enabling strictNullChecks and removing the ts-ignore above
  return /** @type {import('../domain/api/Features.js').PostTrackRequest} */ (
    requestBody
  );
}

exports.validatePostTrackRequest = validatePostTrackRequest;

/** @type {import('ajv').JSONSchemaType<import('../domain/api/Features.js').AddCommentRequest>} */
// @ts-ignore type checking for JSONSchemaType can only work if strictNullChecks is enabled
const addCommentSchema = {
  type: 'object',
  properties: {
    pId: { type: 'string' },
    text: { type: 'string', maxLength: MAX_COMMENT_LENGTH },
  },
  required: ['pId', 'text'],
  additionalProperties: false,
};

/**
 * Parse comment data from request's payload/body.
 * @param {import('express').Request['body']} requestBody
 */
function validateAddCommentRequest(requestBody) {
  const ajv = new Ajv();
  const validate = ajv.compile(addCommentSchema);
  const valid = validate(requestBody);
  if (!valid)
    throw new ErrorWithStatusCode(
      400,
      `Invalid addComment request: ${ajv.errorsText(validate.errors)}`,
    );
  return /** @type {import('../domain/api/Features.js').AddCommentRequest} */ (
    requestBody
  );
}

exports.validateAddCommentRequest = validateAddCommentRequest;

/**
 * @param {import('express').Express} app with json body parser
 * @param {{ issuerBaseURL: string, urlPrefix: string }} authParams
 * @param {{
 *   postTrack: import('../domain/api/Features.js').PostTrack,
 *   addComment?: import('../domain/api/Features.js').AddComment
 * }} features
 */
exports.injectOpenwhydAPIV2 = (app, authParams, features) => {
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
  async function getUserFromAuthorizationHeader(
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
  }

  const rateLimiter = rateLimit({
    windowMs: 5000, // 5 seconds
    limit: 1, // Limit each IP to 1 request per `window`
    message: { error: 'Too many requests, please try again later' },
    standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers.
    // store: ... , // by default, the memory store is used
  });

  app.post('/api/v2/postTrack', rateLimiter, async (request, response) => {
    try {
      console.log(`/api/v2/postTrack`);
      const user = await getUserFromAuthorizationHeader(
        request,
        response,
        'post:track',
      );

      const postTrackRequest = validatePostTrackRequest(request.body);
      console.log(`/api/v2/postTrack req:`, JSON.stringify(postTrackRequest));

      const { url } = await features.postTrack(user, postTrackRequest);
      response.status(200).json({ url });
    } catch (err) {
      sendError('/api/v2/postTrack', response, err);
    }
  });

  if (features.addComment) {
    // Applied after authentication, because requests are counted per user (not per IP).
    const addCommentRateLimiter = rateLimit({
      windowMs: 60 * 1000, // 1 minute
      limit: 6, // Limit each user to 6 requests per `window`
      skip: () => process.env.DISABLE_RATE_LIMIT === 'true', // cf app/lib/rate-limiting.js
      keyGenerator: (_, response) => response.locals.userId,
      handler: (_request, _response, next) =>
        next(
          new ErrorWithStatusCode(
            429,
            'Too many comments, please try again later',
          ),
        ),
      standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
      legacyHeaders: false, // Disable the `X-RateLimit-*` headers.
    });

    app.post('/api/v2/addComment', async (request, response) => {
      try {
        console.log('/api/v2/addComment');

        const user = await getUserFromAuthorizationHeader(
          request,
          response,
          'comments:write',
        );

        response.locals.userId = user.id; // for addCommentRateLimiter
        await new Promise((resolve, reject) =>
          addCommentRateLimiter(request, response, (err) =>
            err ? reject(err) : resolve(null),
          ),
        );

        const addCommentRequest = validateAddCommentRequest(request.body);

        const comment = await features.addComment(user, addCommentRequest);
        response.status(200).json(comment);
      } catch (err) {
        sendError('/api/v2/addComment', response, err);
      }
    });
  }
};
