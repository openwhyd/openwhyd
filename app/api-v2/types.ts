import type { User } from '../domain/user/types.ts';

/**
 * Declaration of an endpoint of the API v2, exposed as `POST /api/v2/<name>`.
 *
 * Authentication, rate limit, validation, errors and logs are handled by `OpenwhydApiV2.js`.
 * cf docs/adding-api-v2-endpoints.md
 */
export type Endpoint<RequestBody = unknown, ResponseBody = unknown> = {
  /** Last part of the endpoint's path, e.g. "addComment". */
  name: string;
  /** Scope that the access token must have, as defined on Auth0. */
  scope: string;
  /** Maximum number of requests per minute, for each user. */
  maxRequestsPerMinute: number;
  /** JSON Schema of the request's body. Must reject additional properties. */
  requestSchema: object;
  /**
   * Called with a valid request, from an authenticated user who has not exceeded the rate limit.
   * To reject a request, throw an `ErrorWithStatusCode` with a message intended for the caller.
   * Any other error is logged, and the caller receives a generic message.
   * @returns the body of the response
   */
  handler(user: User, request: RequestBody): Promise<ResponseBody>;
};
