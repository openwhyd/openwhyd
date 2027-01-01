const assert = require('node:assert');

const SCRIPT_PATH = require.resolve('../../public/js/whydRemotePlayer.js');

describe('whydRemotePlayer', () => {
  afterEach(() => {
    delete global.window;
    delete global.document;
    delete global.parent;
    delete global.YoutubePlayer;
  });

  it('should allow YouTube to seek to a part that is not buffered yet', () => {
    const seekCalls = []; // calls to YouTube's seekTo()
    let onMessage;
    const element = { appendChild: () => undefined };
    global.YoutubePlayer = function YoutubePlayer() {
      this.player = { seekTo: (...args) => seekCalls.push(args) };
      this.setTrackPosition = (pos) => this.player.seekTo(pos); // same as playemjs
    };
    global.document = {
      body: element,
      createElement: () => ({}),
      getElementById: () => element,
      getElementsByTagName: () => [element],
    };
    global.window = {
      location: {
        href: 'https://cdn.example/html/YoutubePlayerIframe.html?width=200',
        protocol: 'https:',
      },
      addEventListener: (_, handler) => (onMessage = handler),
    };
    delete require.cache[SCRIPT_PATH];
    require(SCRIPT_PATH);

    onMessage({
      origin: 'https://openwhyd.org',
      data: JSON.stringify({ code: 'setTrackPosition', data: [160] }),
    });
    assert.deepStrictEqual(seekCalls, [[160, true]]);
  });
});
