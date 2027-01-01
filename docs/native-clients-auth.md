# Authentication for native / 3rd-party clients

**Decision:** we go with Option A below (dedicated Auth0 Native application + Authorization Code Flow with PKCE). Other options are kept for reference.

On openwhyd.org, all authentication is delegated to Auth0. The legacy `POST /login?action=login` (email + MD5) only works on Openwhyd servers that run **without** the `AUTH0_*` env vars (see [legacy-login-flow.md](./legacy-login-flow.md)). It does not work for accounts hosted on Auth0.

## What already exists

- **Read-only access**: the [Data Export API](./API.md#openwhyd-data-export-api) needs no authentication.
- **Write access (partial)**: API v2 endpoints (see `app/api-v2/endpoints/`) require an Auth0 JWT bearer access token with audience `${WHYD_URL_PREFIX}/api/v2/` and the scope of the endpoint. A valid token without that scope receives a 403 response.

| Endpoint                  | Scope            | Rate limit               |
| ------------------------- | ---------------- | ------------------------ |
| `POST /api/v2/postTrack`  | `post:track`     | 12 requests / min / user |
| `POST /api/v2/addComment` | `comments:write` | 6 requests / min / user  |

### Errors

When a request fails, endpoints respond with a JSON body: `{ "error": "<message>" }`. The message tells what went wrong and what to do. It may change, so clients should rely on the HTTP status:

| Status | Meaning                                                                 | What to do                                                                                                                                                                                                                                        |
| ------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | Invalid request, e.g. missing field or unsupported URL                  | Fix the request, as explained in the message. Don't retry as is.                                                                                                                                                                                  |
| `401`  | Missing, expired or invalid access token, or unknown user               | Refresh the access token, or log in again.                                                                                                                                                                                                        |
| `403`  | The access token lacks the scope of the endpoint                        | Request an access token that includes that scope.                                                                                                                                                                                                 |
| `404`  | The requested item (e.g. post) was not found                            | Don't retry.                                                                                                                                                                                                                                      |
| `429`  | Rate limit exceeded                                                     | Wait before retrying, for the number of seconds of the `Retry-After` header if provided.                                                                                                                                                          |
| `500`  | Unexpected error on our side                                            | Check whether the request was processed anyway (e.g. look for the track or comment) before retrying later, to avoid duplicates. If the problem persists, [open an issue](https://github.com/openwhyd/openwhyd/issues) with the time and endpoint. |
| `503`  | The access token could not be verified (authentication service is down) | Retry later with the same access token: no need to log in again.                                                                                                                                                                                  |

### `POST /api/v2/postTrack`

Posts a track on the profile of the authenticated user. JSON payload (no other field is accepted):

- `url` (string, required): URL of a track, from one of these sources:
  - YouTube, e.g. `https://www.youtube.com/watch?v=<id>` or `https://youtu.be/<id>`
  - SoundCloud, e.g. `https://soundcloud.com/<artist>/<track>`. Artist pages, playlists, private links and short links (`https://on.soundcloud.com/...`, as shared by the mobile app) are not accepted: follow the redirection of short links, and send the resulting URL.
  - Vimeo, e.g. `https://vimeo.com/<id>`. Unlisted videos can't be played on Openwhyd.
  - Dailymotion, e.g. `https://www.dailymotion.com/video/<id>` or `https://dai.ly/<id>`. These tracks can be posted, but not played on Openwhyd for now: our player still relies on Flash. Their page links to the video on Dailymotion.
- `title` (string, required): 200 characters maximum.
- `description` (string): 5000 characters maximum.
- `thumbnail` (string): URL of an image, starting with `https://`. If not provided, a generic image is displayed.
- `toPlaylistId` (number): id of one of the user's playlists.

Responds with `{ url }`, i.e. the page of the track on Openwhyd, or with one of the [errors](#errors) above.

### `POST /api/v2/addComment`

Adds a comment to an existing track, on behalf of the authenticated user. JSON payload (both fields are required, no other field is accepted):

- `pId` (string): id of the post (track) to comment.
- `text` (string): text of the comment, 5000 characters maximum. May include mentions, cf "syntax of a mention" in [API.md](./API.md).

```sh
curl -X POST https://openwhyd.org/api/v2/addComment \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "pId": "<post id>", "text": "Great track!" }'
```

Responds with the created comment, i.e. `{ _id, uId, uNm, pId, text }`, or with one of the [errors](#errors) above. Specific cases:

- `400`: missing field, invalid `pId`, text empty or too long.
- `404`: post not found.
- `429`: more than 6 requests in a minute (the `Retry-After` header tells how many seconds to wait), or less than 2 seconds after the user's previous comment on the same track.

## Chosen approach and alternatives considered

### Option A — Dedicated Auth0 "Native" application + PKCE (chosen)

Auth0 supports the OAuth 2.0 Authorization Code Flow with PKCE for native apps, and the Openwhyd API v2 already validates Auth0 access tokens.

Steps for an Openwhyd admin (Auth0 dashboard):

1. _Applications > Create Application_, type **Native**. Name it after the 3rd-party app.
2. Set **Allowed Callback URLs** / **Allowed Logout URLs** to the app's custom scheme or app link, e.g. `com.example.app://openwhyd.eu.auth0.com/android/com.example.app/callback`.
3. Under _Credentials_, keep the _Token Endpoint Authentication Method_ at `None` (public client, no secret is shared).
4. Under _APIs_, define the `post:track` and `comments:write` scopes on Openwhyd API v2 (audience `https://openwhyd.org/api/v2/`) and authorize the ones needed by this application.
5. Enable _Refresh Token Rotation_ and `offline_access`, so the app can keep users logged in.
6. Share with the developer: Auth0 domain, client ID, and API audience (no secret).

The app then runs the standard flow (e.g. with Auth0.Android / Auth0.swift / AppAuth): `GET /authorize?response_type=code&client_id=…&redirect_uri=…&audience=<API audience>&scope=openid profile offline_access post:track comments:write&code_challenge=…&code_challenge_method=S256`, followed by `POST /oauth/token`. The access token is then sent to `/api/v2/*`.

Server-side work: add more `/api/v2/*` endpoints (e.g. delete track, list own tracks, edit profile), cf [adding-api-v2-endpoints.md](./adding-api-v2-endpoints.md).

Pros: standard, secure, revocable per app, no credential handling by the app. Cons: one admin action per 3rd-party app; scope of API v2 is currently small.

Notes:

- New users need to signup via openwhyd.org.
- In order to fix "no connections enabled for the client" error, we had to "promote user connection to domain Level".
- In order to fix "userinfo audience is not allowed for this client" error, we had to tick "Allow this application to identify the user".
- The token resulting from authentication can only be used for V2 API endpoint (e.g. `post:track`, `comments:write`). Read-only requests can be made to the [Data export API](./API.md), using the provided user `id`.

### Option B (not chosen) — Shared client ID (no per-app registration)

Publish a single public Native Auth0 application for all community clients (same steps as A, with several allowed callback URLs or a generic one). Pros: no per-developer admin work. Cons: tokens cannot be revoked or rate-limited per app; all callback URLs are shared.

### Option C (not chosen) — Personal API tokens generated from the Openwhyd settings page

Users generate a long-lived token in their Openwhyd profile; the app sends it as `Authorization: Bearer`. Pros: simplest for users and developers, no Auth0 config. Cons: requires new server code (token storage with hashing, creation/revocation UI, an auth path next to the JWT one) and creates a new secret to protect. Not recommended before Option A is proven.

### Option D (not chosen) — Re-enable legacy email/password login for API clients

Not recommended: the app would have to collect passwords, Auth0 holds the password hashes (not MD5 anymore), and Auth0's Resource Owner Password grant is discouraged and disabled by default.

## Next steps

1. Maintainer (Auth0 admin): create the Native application as described in Option A, and send the Auth0 domain and client ID to the developer.
2. Developer: implement the PKCE login, then call `POST /api/v2/postTrack` to validate the end-to-end flow.
3. Maintainers: add further `/api/v2/*` endpoints as needed (optionally protected by scopes), and document them in [API.md](./API.md).
