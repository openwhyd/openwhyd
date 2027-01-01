# Adding an endpoint to the API v2

Endpoints of the API v2 are called by 3rd-party clients on behalf of a user (cf [native-clients-auth.md](./native-clients-auth.md)). Each of them is declared in its own file, in `app/api-v2/endpoints/`. They are all exposed as `POST /api/v2/<name>`.

`app/api-v2/OpenwhydApiV2.js` takes care of what is common to all endpoints: access token, scope, rate limit, validation of the request, errors and logs.

## 1. Declare the endpoint

Create `app/api-v2/endpoints/<name>.js`, then add it to the list in `app/api-v2/endpoints/index.js`:

```js
// @ts-check

const { ErrorWithStatusCode } = require('../../lib/ErrorWithStatusCode.js');
const { fetchPostOrThrow } = require('../posts.js');

/** @type {import('../types.ts').Endpoint<{ pId: string }>} */
module.exports = {
  name: 'deleteTrack',
  scope: '<scope>', // as defined on Auth0
  maxRequestsPerMinute: 12, // for each user
  requestSchema: {
    type: 'object',
    properties: { pId: { type: 'string' } },
    required: ['pId'],
    additionalProperties: false,
  },
  handler: async (user, { pId }) => {
    const post = await fetchPostOrThrow(pId);
    if (post.uId !== user.id)
      throw new ErrorWithStatusCode(403, 'you can only delete your own tracks');
    // ...
    return { deleted: true }; // body of the response
  },
};
```

Rules to follow:

- **Scope**: reuse an existing one only if its description on Auth0 covers what the endpoint does, because users have already granted it to some applications.
- **Permissions**: the handler must check that the user is allowed to read or change the requested item. A valid access token is not enough.
- **Errors that the caller can act on**: throw an `ErrorWithStatusCode`. Its message is sent as is: tell what to do, and don't include technical details.
- **Other errors**: let them be thrown. They are logged, and the caller receives a generic 500 response. Make sure that errors passed to the callbacks of our models are not ignored.
- **Text fields**: set a `maxLength`.

## 2. Test it

Create `test/functional/<name>-api.tests.js`, based on [the tests of `addComment`](../test/functional/addComment-api.tests.js). `itBehavesLikeAnApiV2Endpoint()` checks the common rules, so you only need to write the tests that are specific to your endpoint.

```sh
npx mocha test/functional/<name>-api.tests.js --exit
```

## 3. Document it

Add the endpoint to the table of [native-clients-auth.md](./native-clients-auth.md), and describe its request, its response and its specific errors.

## 4. Before releasing it (maintainers)

If the endpoint requires a new scope, define it on Auth0 (_APIs > Openwhyd API v2 > Permissions_), and authorize it for the client applications that need it. Otherwise, they will receive 403 responses.
