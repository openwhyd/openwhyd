// $ npx mocha test/unit/tv-remote-tests.js

const assert = require('node:assert');
const { once } = require('node:events');
const express = require('express');

const { injectTvRemote } = require('../../app/lib/tv-remote.js');

const KEY = 'k'.repeat(32);
const PLAY = { action: 'play', playlist: '/adrien/playlist/61' };

describe('tv-remote', () => {
  let server;
  let remote;
  let url;

  async function start(key) {
    const app = express();
    app.use(express.json());
    remote = injectTvRemote(app, key);
    server = app.listen(0);
    await once(server, 'listening');
    url = `http://localhost:${server.address().port}/api/tv/orders`;
  }

  const listen = (key = KEY) =>
    fetch(url, { headers: { Authorization: `Bearer ${key}` } });

  const send = (order, key = KEY) =>
    fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(order),
    });

  afterEach(async () => {
    server.close();
    server.closeAllConnections(); // including the ones kept alive by fetch()
    await once(server, 'close');
  });

  for (const [name, key] of [
    ['missing', undefined],
    ['empty', ''],
    ['too short', 'k'.repeat(31)],
  ]) {
    it(`should be disabled if the key is ${name}`, async () => {
      await start(key);
      assert.strictEqual((await listen(key ?? '')).status, 404);
      assert.strictEqual((await send(PLAY, key ?? '')).status, 404);
    });
  }

  it('should reject requests without a valid key', async () => {
    await start(KEY);
    assert.strictEqual((await fetch(url)).status, 401);
    assert.strictEqual((await listen('wrong')).status, 401);
    assert.strictEqual((await send(PLAY, 'wrong')).status, 401);
  });

  it('should relay orders to all connected TVs', async () => {
    await start(KEY);
    const readers = [];
    for (let i = 0; i < 2; i++) {
      const response = await listen();
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      assert.strictEqual((await reader.read()).value, ': connected\n\n');
      readers.push(reader);
    }

    const response = await send({ ...PLAY, other: 'ignored' });
    assert.deepStrictEqual(await response.json(), { sentTo: 2 });
    for (const reader of readers)
      assert.strictEqual(
        (await reader.read()).value,
        `data: ${JSON.stringify(PLAY)}\n\n`,
      );
  });

  it('should tell if no TV is connected', async () => {
    await start(KEY);
    assert.strictEqual((await send(PLAY)).status, 503);
  });

  it('should forget TVs that disconnected', async () => {
    await start(KEY);
    const response = await listen();
    await response.body.cancel();
    while ((await send(PLAY)).status !== 503)
      await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('should disconnect TVs, to let the server shut down', async () => {
    await start(KEY);
    const response = await listen();
    remote.close();
    assert.strictEqual(await response.text(), ': connected\n\n');
  });

  for (const order of [
    {},
    { action: 'delete' },
    { action: ['play'], playlist: PLAY.playlist },
    { action: 'play' },
    { action: 'play', playlist: 'https://example.com/' },
    { action: 'play', playlist: '//example.com/playlist/1' },
    { action: 'play', playlist: '/adrien/playlist/61#x\n\ndata: {}' },
  ]) {
    it(`should reject ${JSON.stringify(order)}`, async () => {
      await start(KEY);
      assert.strictEqual((await send(order)).status, 400);
    });
  }
});
