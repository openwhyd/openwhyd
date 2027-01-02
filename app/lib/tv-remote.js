// @ts-check

/**
 * Relays playback orders (e.g. from a smartphone shortcut, or a voice assistant)
 * to a TV app that is waiting for them, cf docs/tv-remote.md.
 */

const crypto = require('node:crypto');
const { apiRateLimiter } = require('./rate-limiting.js');

const PATH = '/api/tv/orders';
const MIN_KEY_LENGTH = 32;
const MAX_LISTENERS = 5;
const HEARTBEAT_MS = 25 * 1000; // Cloudflare closes connections after 100 seconds of silence
const ACTIONS = ['play', 'pause', 'next'];
const RE_PLAYLIST = /^\/(u\/)?[\w.-]+\/playlist\/\d+$/;

const hash = (str) => crypto.createHash('sha256').update(str).digest();

/** @param {string} key */
function makeKeyChecker(key) {
  const expectedHash = hash(`Bearer ${key}`);
  return (
    /** @type {import('express').Request} */ req,
    /** @type {import('express').Response} */ res,
    /** @type {import('express').NextFunction} */ next,
  ) => {
    const actualHash = hash(req.get('authorization') ?? '');
    if (crypto.timingSafeEqual(actualHash, expectedHash)) next();
    else res.status(401).json({ error: 'invalid key' });
  };
}

/**
 * @param {Record<string, unknown>} body
 * @returns {{ action: string, playlist?: string } | undefined} undefined if the order is not valid
 */
function parseOrder({ action, playlist } = {}) {
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return undefined;
  if (action !== 'play') return { action };
  if (typeof playlist !== 'string' || !RE_PLAYLIST.test(playlist))
    return undefined;
  return { action, playlist };
}

/**
 * @param {import('express').Express} app with body parser
 * @param {string | undefined} key secret shared with the TV and remote controls
 * @returns {{ close: () => void }} to be called before closing the server
 */
exports.injectTvRemote = (app, key) => {
  /** @type {Set<import('express').Response>} */
  const listeners = new Set();
  const close = () => {
    for (const listener of listeners) listener.end();
  };

  if (!key) return { close }; // feature is disabled
  if (key.length < MIN_KEY_LENGTH) {
    console.warn(
      `[tv-remote] disabled: TV_REMOTE_KEY must have at least ${MIN_KEY_LENGTH} characters`,
    );
    return { close };
  }

  const checkKey = makeKeyChecker(key);

  // the TV waits for orders, as Server-Sent Events
  app.get(PATH, apiRateLimiter, checkKey, (_req, res) => {
    if (listeners.size >= MAX_LISTENERS) {
      res.status(503).json({ error: 'too many TVs are connected' });
      return;
    }
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
    });
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => res.write(': \n\n'), HEARTBEAT_MS);
    listeners.add(res);
    res.on('close', () => {
      clearInterval(heartbeat);
      listeners.delete(res);
    });
  });

  app.post(PATH, apiRateLimiter, checkKey, (req, res) => {
    const order = parseOrder(req.body);
    if (!order) {
      res.status(400).json({ error: 'invalid order' });
      return;
    }
    if (listeners.size === 0) {
      res.status(503).json({ error: 'no TV is connected' });
      return;
    }
    for (const listener of listeners)
      listener.write(`data: ${JSON.stringify(order)}\n\n`);
    res.json({ sentTo: listeners.size });
  });

  return { close };
};
