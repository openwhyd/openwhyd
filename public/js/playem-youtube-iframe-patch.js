/* globals YoutubePlayer */

// this file patches playemjs' Youtube player, so that it first tries to stream
// tracks directly from the current domain name (e.g. openwhyd.org), and falls
// back to streaming them from an iframe hosted on a different domain name
// (CloudFront) if YouTube refuses to play the video from the current domain
// (e.g. error 150: some videos can't be embedded on some domains).
//
// the fallback iframe loads YoutubePlayerIframe.html or YoutubePlayerIframeLocal.html,
// based on the domain name where openwhyd is running (local or production),
// which will load whydRemotePlayer.js so that openwhyd can control the playback.
//

// Override window.initYT (defined by playem-min.js in production) to not require
// YOUTUBE_API_KEY. The YouTube Data API is no longer needed; metadata is fetched
// via oEmbed (see the oEmbed section below).
window.initYT = function () {
  // No-op: YouTube Data API loading is skipped.
  // The YouTube iframe player API is loaded directly by playem-all.js (see update there).
};

function YoutubeIframePlayer() {
  return YoutubeIframePlayer.super_.apply(this, arguments);
}

(function () {
  const isLocal =
    window.location.href.indexOf('http://localhost:') === 0 ||
    /^https?:\/\/(\w+)\.openwhyd\.(\w+)(:8080)?\//.test(window.location.href);

  const IFRAME_HOST = isLocal
      ? window.location.href.substr(0, window.location.href.indexOf('/', 10))
      : window.location.protocol + '//d3qdgup1c3urcq.cloudfront.net', // CDN cached of Openwhyd's static resources (html and js files), available through a different domain name.
    IFRAME_PATH = isLocal
      ? '/html/YoutubePlayerIframeLocal.html'
      : '/html/YoutubePlayerIframe.html'; // same file, except it explicitly loads playem-all.js and whydRemotePlayer.js from the openwhyd.org domain

  // cf https://developers.google.com/youtube/iframe_api_reference#onError
  const YOUTUBE_ERRORS = {
    2: 'invalid video id',
    5: 'HTML5 player error',
    100: 'video not found, removed or private',
    101: 'video owner does not allow embedding on this domain',
    150: 'video owner does not allow embedding on this domain',
    153: 'missing embedder identity (referrer)',
  };

  // errors that would also happen when playing from the fallback iframe
  const ERRORS_WITHOUT_FALLBACK = [2, 100];

  // turns errors from YoutubePlayer ({ source, code: YT event }) into a
  // serializable object that can be logged (js console, datadog) and stored.
  function normalizeYoutubeError(error, details) {
    const err = error || {};
    const code =
      err.code && typeof err.code === 'object' ? err.code.data : err.code;
    return Object.assign(
      {
        source: err.source || 'YoutubePlayer',
        code: code,
        message: YOUTUBE_ERRORS[code] || 'unknown YouTube error',
      },
      details,
    );
  }

  // plays YouTube videos from an iframe hosted on IFRAME_HOST
  function RemotePlayer(eventHandlers, embedVars) {
    const that = this;
    this.iframeReady = false;
    this.eventHandlers = eventHandlers || {};
    this.embedVars = embedVars || {};
    this.label = 'Youtube';
    window.addEventListener('message', function (e) {
      if (e.origin !== IFRAME_HOST) return;
      let message, args;
      try {
        message = JSON.parse(e.data);
        // data is an array or a serialized `arguments` object: {"0":…, "1":…}
        args = Object.keys(message.data)
          .sort(function (a, b) {
            return a - b;
          })
          .map(function (key) {
            return message.data[key] === '(player)' ? that : message.data[key];
          });
      } catch (err) {
        console.warn('skipping message with invalid data:', e.data);
        return;
      }
      that.iframeReady = true;
      if (message.code === 'onApiReady')
        that.safeCall('play', that.embedVars.videoId);
      else that.safeClientCall.apply(that, [message.code].concat(args));
    });
    this.isReady = true;
    this.safeClientCall('onApiReady', this);
  }

  RemotePlayer.prototype.safeCall = function (fctName) {
    if (!this.iframeReady)
      return console.warn('YT-iframe not ready => ignoring call to', fctName);
    try {
      const args = Array.apply(null, arguments).slice(1); // exclude first arg (fctName)
      this.iframe.contentWindow.postMessage(
        JSON.stringify({ code: fctName, data: args }),
        IFRAME_HOST + IFRAME_PATH,
      );
    } catch (e) {
      console.error('YT safecall error', e, e.stack);
    }
  };

  RemotePlayer.prototype.safeClientCall = function (fctName) {
    try {
      if (this.eventHandlers[fctName])
        this.eventHandlers[fctName].apply(
          null,
          Array.prototype.slice.call(arguments, 1),
        );
    } catch (e) {
      console.error('YT safeclientcall error', e.stack);
    }
  };

  RemotePlayer.prototype.getEid = function (url) {
    if (
      /(youtube\.com\/(v\/|embed\/|(?:.+)?[?&]v=)|youtu\.be\/)([a-zA-Z0-9_-]+)/.test(
        url,
      ) ||
      /\/yt\/([a-zA-Z0-9_-]+)/.test(url) ||
      /youtube\.com\/attribution_link\?.*v%3D([^ %]+)/.test(url)
    )
      return RegExp.lastParen;
  };

  RemotePlayer.prototype.play = function (id) {
    const that = this;
    this.iframeReady = false;
    this.embedVars.videoId = id;
    this.embedVars.playerId = this.embedVars.playerId || 'ytplayer';
    this.iframe = document.createElement('iframe');
    this.iframe.id = this.embedVars.playerId;
    const settings = {
      width: this.embedVars.width || '200',
      height: this.embedVars.height || '200',
      //origin: this.embedVars.origin
    };
    this.iframe.style.border = '0';
    this.iframe.style.width = '100%';
    this.iframe.style.height = '100%';
    this.iframe.onload = function () {
      that.iframeReady = true;
    };
    this.iframe.setAttribute('allow', 'autoplay'); // required by chrome, see https://stackoverflow.com/a/48747474/592254
    this.iframe.setAttribute(
      'src',
      IFRAME_HOST +
        IFRAME_PATH +
        '?' +
        Object.keys(settings)
          .map(function (p) {
            return p + '=' + encodeURIComponent(settings[p]);
          })
          .join('&'),
    );
    this.embedVars.playerContainer.appendChild(this.iframe);
  };

  RemotePlayer.prototype.pause = function () {
    this.safeCall('pause');
  };

  RemotePlayer.prototype.resume = function () {
    this.safeCall('resume');
  };

  RemotePlayer.prototype.stop = function () {
    this.iframeReady = false;
    this.safeCall('stop');
    try {
      this.iframe.setAttribute('src', '');
      this.embedVars.playerContainer.removeChild(this.iframe);
    } catch (e) {
      console.log('youtube iframe stop:');
    }
  };

  RemotePlayer.prototype.getTrackPosition = function () {
    this.safeCall('getTrackPosition'); // -> will call onTrackInfo()
  };

  RemotePlayer.prototype.setTrackPosition = function (pos) {
    this.safeCall('setTrackPosition', pos);
  };

  RemotePlayer.prototype.setVolume = function (vol) {
    this.safeCall('setVolume', vol);
  };

  // YoutubePlayer listens to YouTube events through global callbacks
  // (window.onYoutubeStateChange and window.onYoutubeError) that each new
  // instance replaces, e.g. the ones created by postBox.js to fetch metadata.
  // => restore the callbacks of the YoutubePlayer used for playback.
  let directPlayerCallbacks = null;
  const OriginalYoutubePlayer = window.YoutubePlayer;
  window.YoutubePlayer = function YoutubePlayer() {
    const result = OriginalYoutubePlayer.apply(this, arguments);
    if (directPlayerCallbacks) Object.assign(window, directPlayerCallbacks);
    return result;
  };
  window.YoutubePlayer.prototype = OriginalYoutubePlayer.prototype;
  window.YoutubePlayer.super_ = OriginalYoutubePlayer.super_;

  // plays YouTube videos directly from the current domain (YoutubePlayer from
  // playemjs), and falls back to RemotePlayer if YouTube refuses to play them.
  function Player(eventHandlers, embedVars) {
    this.label = 'Youtube';
    this.eventHandlers = eventHandlers || {};
    this.embedVars = embedVars || {};
    this.active = null; // player currently in use: this.direct or this.remote
    this.direct = new YoutubePlayer(
      this.makeEventHandlers('direct'),
      this.embedVars,
    );
    directPlayerCallbacks = {
      onYoutubeStateChange: window.onYoutubeStateChange,
      onYoutubeError: window.onYoutubeError,
    };
    this.remote = new RemotePlayer(
      this.makeEventHandlers('remote'),
      this.embedVars,
    );
    this.isReady = true;
    this.safeClientCall('onApiReady', this);
  }

  Player.prototype.safeClientCall = RemotePlayer.prototype.safeClientCall;
  Player.prototype.getEid = RemotePlayer.prototype.getEid;

  // read by playemjs, e.g. to get the duration of the track being played
  Object.defineProperty(Player.prototype, 'trackInfo', {
    get: function () {
      return (this.active && this.active.trackInfo) || {};
    },
  });

  // returns event handlers that forward events from this.direct or
  // this.remote to playemjs, as if they were emitted by this player.
  Player.prototype.makeEventHandlers = function (kind) {
    const that = this;
    const handlers = {};
    [
      'onApiReady',
      'onEmbedReady',
      'onBuffering',
      'onPlaying',
      'onPaused',
      'onEnded',
      'onTrackInfo',
      'onError',
    ].forEach(function (evt) {
      handlers[evt] = function (playerOrTrackInfo, error) {
        // this player already notified playemjs that its api is ready,
        // and events from a player that is not in use anymore are irrelevant
        if (evt === 'onApiReady' || that.active !== that[kind]) return;
        if (evt === 'onPlaying' && kind === 'remote' && that.resumeAt) {
          that.remote.setTrackPosition(that.resumeAt);
          that.resumeAt = null;
        }
        if (evt === 'onError') that.handleError(kind, error);
        else if (evt === 'onTrackInfo')
          that.safeClientCall(evt, playerOrTrackInfo);
        else that.safeClientCall(evt, that);
      };
    });
    return handlers;
  };

  Player.prototype.handleError = function (kind, rawError) {
    const videoId = this.embedVars.videoId;
    const error = normalizeYoutubeError(rawError, {
      videoId: videoId,
      via: kind === 'direct' ? window.location.host : IFRAME_HOST,
    });
    if (kind === 'direct' && ERRORS_WITHOUT_FALLBACK.indexOf(error.code) < 0) {
      console.warn(
        `YouTube error ${error.code} (${error.message}) on video ${videoId} from ${error.via} => retrying from ${IFRAME_HOST}`,
      );
      const resumeAt = this.lastPosition; // reset by play()
      this.playRemote(videoId);
      this.resumeAt = resumeAt; // don't restart the track from the beginning
    } else {
      this.safeClientCall('onError', this, error);
    }
  };

  Player.prototype.stopDirect = function () {
    this.direct.stop();
    try {
      this.direct.player.destroy(); // removes YouTube's iframe
    } catch (e) {
      // the player was not embedded yet
    }
  };

  Player.prototype.playRemote = function (id) {
    if (this.active === this.direct) this.stopDirect();
    this.active = this.remote;
    this.remote.play(id);
  };

  Player.prototype.play = function (id) {
    this.stop();
    this.lastPosition = null;
    this.resumeAt = null;
    if (this.direct.isReady) {
      this.active = this.direct;
      this.direct.play(id);
    } else {
      // YouTube's iframe api is not loaded yet, or could not be loaded
      this.playRemote(id);
    }
  };

  Player.prototype.stop = function () {
    if (this.active === this.direct) this.stopDirect();
    else if (this.active) this.active.stop();
    this.active = null;
  };

  ['pause', 'resume', 'setVolume'].forEach(function (fctName) {
    Player.prototype[fctName] = function () {
      if (this.active) this.active[fctName].apply(this.active, arguments);
    };
  });

  Player.prototype.getTrackPosition = function (callback) {
    if (!this.active) return;
    this.active.getTrackPosition((pos) => {
      this.lastPosition = pos;
      if (callback) callback(pos);
    });
  };

  Player.prototype.setTrackPosition = function (pos) {
    this.lastPosition = pos;
    if (this.resumeAt) this.resumeAt = pos; // the fallback is still loading
    // allowSeekAhead is required to seek to a part that is not buffered yet
    if (this.active === this.direct) this.direct.player.seekTo?.(pos, true);
    else if (this.active) this.active.setTrackPosition(pos);
  };

  Player.prototype.fetchMetadata = YoutubePlayer.prototype.fetchMetadata;
  Player.prototype.searchTracks = YoutubePlayer.prototype.searchTracks;
  YoutubeIframePlayer.prototype = Player.prototype;
  YoutubeIframePlayer.super_ = Player;
})();

// Replace YouTube Data API calls with YouTube oEmbed API to avoid quota usage.
// oEmbed does not require an API key and has no daily quota limit.
(function () {
  const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
  const CACHE_KEY_PREFIX = 'yt_meta_';

  function getCachedMetadata(videoId) {
    try {
      const raw = localStorage.getItem(CACHE_KEY_PREFIX + videoId);
      if (!raw) return null;
      const item = JSON.parse(raw);
      if (item?.ts && Date.now() - item.ts < CACHE_TTL_MS) return item.data;
    } catch {
      // Ignore storage errors (e.g. private mode, storage full)
    }
    return null;
  }

  function setCachedMetadata(videoId, data) {
    try {
      localStorage.setItem(
        CACHE_KEY_PREFIX + videoId,
        JSON.stringify({ data, ts: Date.now() }),
      );
    } catch {
      // Ignore storage errors
    }
  }

  function fetchMetadataViaOEmbed(id, cb) {
    const cached = getCachedMetadata(id);
    if (cached) return cb(cached);

    const videoUrl =
      'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
    const oEmbedUrl =
      'https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent(videoUrl);
    const track = {
      id: id,
      eId: '/yt/' + id,
      img: 'https://i.ytimg.com/vi/' + id + '/default.jpg',
      url: videoUrl,
      playerLabel: 'Youtube',
    };
    fetch(oEmbedUrl)
      .then(function (res) {
        return res.ok
          ? res.json()
          : Promise.reject(new Error('HTTP ' + res.status));
      })
      .then(function (data) {
        if (data && data.title) {
          track.title = data.title;
          if (data.thumbnail_url) track.img = data.thumbnail_url;
        }
        setCachedMetadata(id, track);
        cb(track);
      })
      .catch(function (err) {
        console.warn('oEmbed fetch failed for YouTube video', id, err);
        cb(track); // return partial metadata on error
      });
  }

  function fetchMetadata(url, cb) {
    const id = this.getEid(url);
    if (!id) return cb();
    fetchMetadataViaOEmbed(id, cb);
  }

  function searchTracksViaOEmbed(query, limit, cb) {
    if (!cb) return;
    if (limit === 1) {
      fetchMetadataViaOEmbed(query, function (track) {
        cb(track ? [track] : []);
      });
    } else {
      // Full-text search is not supported via oEmbed; return empty results.
      console.warn(
        'searchTracks: full-text search is not supported via oEmbed (limit > 1)',
      );
      cb([]);
    }
  }

  YoutubePlayer.prototype.fetchMetadata = fetchMetadata;
  YoutubePlayer.prototype.searchTracks = searchTracksViaOEmbed;
  YoutubeIframePlayer.prototype.fetchMetadata = fetchMetadata;
  YoutubeIframePlayer.prototype.searchTracks = searchTracksViaOEmbed;
})();

// allows unit tests to load this file from Node.js
if (typeof module !== 'undefined') module.exports = YoutubeIframePlayer;
