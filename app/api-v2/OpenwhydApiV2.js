// @ts-check

const { Ajv } = require('ajv');
const { rateLimit } = require('express-rate-limit');

const { ErrorWithStatusCode } = require('../lib/ErrorWithStatusCode.js');
const { makeAuthenticator } = require('./authentication.js');
const { sendError } = require('./errors.js');

/** @typedef {import('./types.ts').Endpoint} Endpoint */

/**
 * Requests are counted per user (not per IP address) => to be called after authentication.
 * @param {Endpoint} endpoint
 */
function makeRateLimiter({ maxRequestsPerMinute }) {
  const rateLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    limit: maxRequestsPerMinute,
    skip: () => process.env.DISABLE_RATE_LIMIT === 'true', // cf app/lib/rate-limiting.js
    keyGenerator: (_, response) => response.locals.userId,
    handler: (_request, _response, next) =>
      next(
        new ErrorWithStatusCode(
          429,
          'Too many requests, please try again later',
        ),
      ),
    standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers.
  });

  /**
   * @param {import('express').Request} request
   * @param {import('express').Response} response
   * @param {string} userId
   * @throws {ErrorWithStatusCode} if the user has exceeded the rate limit
   */
  return async function checkRateLimit(request, response, userId) {
    response.locals.userId = userId; // for keyGenerator
    await new Promise((resolve, reject) =>
      rateLimiter(request, response, (err) =>
        err ? reject(err) : resolve(null),
      ),
    );
  };
}

/**
 * @param {Endpoint} endpoint
 */
function makeRequestValidator({ name, requestSchema }) {
  const ajv = new Ajv();
  const validate = ajv.compile(requestSchema);

  /**
   * @param {import('express').Request['body']} requestBody
   * @throws {ErrorWithStatusCode} if the request does not comply with the schema
   */
  return function checkRequestBody(requestBody) {
    if (!validate(requestBody))
      throw new ErrorWithStatusCode(
        400,
        `Invalid ${name} request: ${ajv.errorsText(validate.errors)}`,
      );
  };
}

/**
 * @param {import('express').Express} app with json body parser
 * @param {{ issuerBaseURL: string, urlPrefix: string }} authParams
 * @param {Endpoint[]} endpoints
 */
exports.injectOpenwhydAPIV2 = (app, authParams, endpoints) => {
  const getUserFromAuthorizationHeader = makeAuthenticator(authParams);

  for (const endpoint of endpoints) {
    const path = `/api/v2/${endpoint.name}`;
    const checkRateLimit = makeRateLimiter(endpoint);
    const checkRequestBody = makeRequestValidator(endpoint);

    app.post(path, async (request, response) => {
      try {
        const user = await getUserFromAuthorizationHeader(
          request,
          response,
          endpoint.scope,
        );
        console.log(`${path}, uId: ${user.id}`);
        await checkRateLimit(request, response, user.id);
        checkRequestBody(request.body);
        response.status(200).json(await endpoint.handler(user, request.body));
      } catch (err) {
        sendError(path, response, err);
      }
    });
  }
};
