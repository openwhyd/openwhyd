# Where to find what

Index of the files that are the most often needed to change Openwhyd. Add an entry when something took time to find, remove it when it's not true anymore.

## Requests

| What                                                             | Where                                                                                                                                                                                              |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes => controllers                                            | `config/app.route` (`{_subCtr}` routes go through `app/controllers/subdir.js`, e.g. `/api/user` => `app/controllers/api/user.js`)                                                                  |
| Express app, body parsing, rate limiting                         | `app/lib/my-http-wrapper/http/Application.js`, `app/lib/rate-limiting.js`                                                                                                                          |
| Logged in user, `checkLogin()`, `checkAdmin()`, response helpers | `app/models/logging.js`                                                                                                                                                                            |
| Admins (from `WHYD_ADMIN_*` env vars)                            | `app/models/config.js`                                                                                                                                                                             |
| Auth0: login, signup, user updates                               | `app/lib/auth0/`. It is used when `AUTH0_ISSUER_BASE_URL` is set (e.g. production), otherwise legacy auth is used (most tests). New Auth0 users are saved by `app/controllers/private/register.js` |
| API v2 (OAuth)                                                   | `app/api-v2/`                                                                                                                                                                                      |
| Admin pages                                                      | `app/controllers/admin/`, `app/templates/adminLists.js`                                                                                                                                            |
| Startup, app parameters, dependency injection                    | `app.js`                                                                                                                                                                                           |

Legacy endpoints are called with parameters from the query string (`GET`) or body (`POST`), and select an action from the `action` parameter. Actions that change data must require `POST`.

## Data

MongoDB 3.6. Collections and indexes are created by `config/initdb.js` on startup, test users by `config/initdb_testing.js`. User ids are stored as strings, except for `user._id`.

| Collection        | Content                                                                                                                                                   | Model                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `user`            | profile, preferences, playlists (`pl: [{ id, name }]`)                                                                                                    | `app/models/user.js`     |
| `post`            | tracks: `uId` + `uNm` (author), `eId` (source), `pl` (playlist), `lov` (ids of users who like it), `repost: { pId, uId, uNm }`, `nbR` (number of reposts) | `app/models/post.js`     |
| `comment`         | `uId` + `uNm` (author), `pId` (post)                                                                                                                      | `app/models/comment.js`  |
| `follow`          | `uId` (subscriber) => `tId` (subscribed to)                                                                                                               | `app/models/follow.js`   |
| `activity`        | likes: `id` (who), `like: { pId, id }` (post and its author)                                                                                              | `app/models/activity.js` |
| `notif`           | notifications: `uId` (recipients), see the comment at the top of the model                                                                                | `app/models/notif.js`    |
| `invite`, `email` | invites sent (`iBy`), signup list                                                                                                                         | `app/models/user.js`     |

- Uploaded images: `app/controllers/uploadedFile.js`, `app/infrastructure/ImageStorage.js`
- Search index: `app/models/search.js`, implemented by `searchAlgolia.js` if `ALGOLIA_*` env vars are set
- Emails: `app/models/notifEmails.js`, `app/templates/notif.js`

## Client

- Page layout: `app/templates/mainTemplate.js`. Other templates: `app/templates/*.html`
- Main script: `public/js/whyd.js`. Settings page: `app/templates/settings.html` + `public/js/settings.js`

## Tests

| Type                              | Location                                                              | Database |
| --------------------------------- | --------------------------------------------------------------------- | -------- |
| Unit                              | `test/unit/`                                                          | no       |
| Integration (models and features) | `test/integration/`                                                   | yes      |
| API                               | `test/api/`, using `test/api-client.js` and `test/OpenwhydTestEnv.js` | yes      |
| End-to-end                        | `cypress/e2e/` (legacy auth), `cypress/e2e-auth/` (Auth0)             | yes      |

Test users: `ADMIN_USER` and `DUMMY_USER`, from `test/fixtures.js`.

## More documentation

- `docs/API.md`: public API
- `docs/INSTALL.md`: installation, environment variables
- `docs/hexagonal-architecture-migration.md`: structure of `app/domain/` and `app/infrastructure/`
- `docs/native-clients-auth.md`, `docs/legacy-login-flow.md`: authentication
