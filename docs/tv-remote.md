# TV remote

Allows a smartphone shortcut or a voice assistant to start a playlist on a TV app (e.g. on a Chromecast with Google TV), even if the TV is asleep and not reachable from the Internet.

The TV app keeps a connection open to Openwhyd, which relays orders to it. Orders are not stored: they are lost if no TV is connected.

This is an experiment for a single household: all TVs and remote controls share the same key.

## Setup

1. Generate a key: `openssl rand -hex 32`
2. Set it as `TV_REMOTE_KEY` in the environment of the server, then restart it. The feature is disabled if that variable is not set, or shorter than 32 characters.
3. Enter the same key in the TV app and in the remote controls.

To revoke access, change the key and restart the server.

## API

All requests must include the `Authorization: Bearer <TV_REMOTE_KEY>` header. Never pass the key in the URL: URLs are logged.

### `GET /api/tv/orders`

Waits for orders, as [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events). A comment is sent every 25 seconds, to keep the connection alive.

### `POST /api/tv/orders`

Sends an order to connected TVs. Parameters (JSON or form data):

- `action`: `play`, `pause` (toggles between pause and playback) or `next`
- `playlist`: path of a playlist, required for `play` (e.g. `/adrien/playlist/61`)

```sh
curl https://openwhyd.org/api/tv/orders \
  -H "Authorization: Bearer $TV_REMOTE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "action": "play", "playlist": "/adrien/playlist/61" }'
```

Responses:

- `200`: `{ "sentTo": <number of TVs> }`
- `400`: invalid order
- `401`: missing or invalid key
- `429`: too many requests
- `503`: no TV is connected
