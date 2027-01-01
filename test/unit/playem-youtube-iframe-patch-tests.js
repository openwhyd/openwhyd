const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const VIDEO_ID = 'abcdefghijk';
const SCRIPT_PATH = path.join(
  __dirname,
  '../../public/js/playem-youtube-iframe-patch.js',
);

/** Loads the script in a fake web page, where YouTube's API is simulated. */
function makePlayer() {
  const seekCalls = []; // calls to YouTube's seekTo(), from the direct player
  const iframeCalls = []; // messages sent to the fallback iframe
  let position = 0;
  let iframeOrigin;
  let onMessage;

  function YoutubePlayer(eventHandlers) {
    this.isReady = true;
    this.label = 'Youtube';
    this.trackInfo = {};
    this.handlers = eventHandlers;
    YoutubePlayer.instance = this;
  }
  YoutubePlayer.prototype = {
    play() {
      this.player = {
        seekTo: (...args) => seekCalls.push(args),
        destroy() {}, // eslint-disable-line @typescript-eslint/no-empty-function
      };
    },
    stop() {}, // eslint-disable-line @typescript-eslint/no-empty-function
    getTrackPosition: (callback) => callback(position),
    setTrackPosition(pos) {
      this.player.seekTo(pos); // same as playemjs
    },
  };

  const window = {
    YoutubePlayer,
    location: { href: 'https://openwhyd.org/', protocol: 'https:' },
    addEventListener: (_, handler) => (onMessage = handler),
  };
  const context = vm.createContext({
    window,
    console: { log() {}, warn() {}, error() {} }, // eslint-disable-line @typescript-eslint/no-empty-function
    document: {
      createElement: () => ({
        style: {},
        setAttribute(name, value) {
          if (name === 'src' && value) iframeOrigin = new URL(value).origin;
        },
        contentWindow: {
          postMessage: (message) => iframeCalls.push(JSON.parse(message)),
        },
      }),
    },
  });
  // in a web page, global variables are properties of window
  Object.defineProperty(context, 'YoutubePlayer', {
    get: () => window.YoutubePlayer,
  });
  vm.runInContext(fs.readFileSync(SCRIPT_PATH, 'utf8'), context);

  const player = new context.YoutubeIframePlayer(
    {},
    {
      playerContainer: {
        appendChild() {}, // eslint-disable-line @typescript-eslint/no-empty-function
        removeChild() {}, // eslint-disable-line @typescript-eslint/no-empty-function
      },
    },
  );
  const receiveFromIframe = (code) =>
    onMessage({
      origin: iframeOrigin,
      data: JSON.stringify({ code, data: ['(player)'] }),
    });
  return {
    player,
    seekCalls,
    getIframeSeeks: () =>
      iframeCalls
        .filter(({ code }) => code === 'setTrackPosition')
        .map(({ data }) => data[0]),
    setPosition: (pos) => (position = pos),
    emitDirectError: (code) =>
      YoutubePlayer.instance.handlers.onError(YoutubePlayer.instance, {
        source: 'YoutubePlayer',
        code: { data: code },
      }),
    startFallback() {
      receiveFromIframe('onApiReady');
      receiveFromIframe('onPlaying');
    },
  };
}

describe('playem-youtube-iframe-patch', () => {
  it('should allow YouTube to seek to a part that is not buffered yet', () => {
    const { player, seekCalls } = makePlayer();
    player.play(VIDEO_ID);
    player.setTrackPosition(160);
    assert.deepStrictEqual(seekCalls, [[160, true]]);
  });

  it('should resume from the requested position if YouTube fails after seeking', () => {
    const { player, emitDirectError, startFallback, getIframeSeeks } =
      makePlayer();
    player.play(VIDEO_ID);
    player.setTrackPosition(160);
    emitDirectError(5);
    startFallback();
    assert.deepStrictEqual(getIframeSeeks(), [160]);
  });

  it('should resume from the current position if YouTube fails during playback', () => {
    const {
      player,
      setPosition,
      emitDirectError,
      startFallback,
      getIframeSeeks,
    } = makePlayer();
    player.play(VIDEO_ID);
    setPosition(42);
    player.getTrackPosition();
    emitDirectError(5);
    startFallback();
    assert.deepStrictEqual(getIframeSeeks(), [42]);
  });

  it('should start from the beginning if YouTube refuses to play the video', () => {
    const { player, emitDirectError, startFallback, getIframeSeeks } =
      makePlayer();
    player.play('previousVideo');
    player.setTrackPosition(160);
    player.play(VIDEO_ID);
    emitDirectError(150);
    startFallback();
    assert.deepStrictEqual(getIframeSeeks(), []);
  });
});
