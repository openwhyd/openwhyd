//@ts-check

/**
 * openwhyd player
 * @author adrienjoly
 **/

const $ = window.jQuery;

window.playTrack = function () {
  return false;
};

window.showMessage =
  window.showMessage ||
  function (msg) {
    console.log('[showMessage]', msg);
  };

// configuration

const USING_IOS = navigator.userAgent.match(/(iPod|iPhone|iPad)/i);
const USING_ELECTRON = /openwhyd-electron/.test(navigator.userAgent);
const MAX_POSTS_TO_SHUFFLE = 200;

// utility functions

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- incomplete definition of window.console
if (undefined == window.console) window.console = { log: function () {} }; // eslint-disable-line @typescript-eslint/no-empty-function

function EventEmitter() {
  this._eventListeners = {};
}

EventEmitter.prototype.on = function (eventName, handler) {
  this._eventListeners[eventName] = (
    this._eventListeners[eventName] || []
  ).concat(handler);
};

EventEmitter.prototype.emit = function (eventName /*, args...*/) {
  const args = Array.prototype.slice.call(arguments, 1); // remove eventName from arguments, and make it an array
  const listeners = this._eventListeners[eventName];
  for (const i in listeners) listeners[i].apply(null, args);
};

function inheritEventEmitter(object) {
  const eventEmitter = new EventEmitter();
  for (const i in eventEmitter) object[i] = eventEmitter[i];
}

/////////////////////////////////////////////////////////////////////////////////

function ProgressBar(p = {}) {
  const updateBarOnDrag = p.updateBarOnDrag;
  this.value = p.value || 0;
  const $progressTrack = p.progressTrack;
  const $progressBar = $progressTrack.find('.progressBar');
  const $progressCursor = $progressTrack.find('.progressCursor');
  let draggingCursor = false;
  $progressTrack.mousedown(function (e) {
    //console.log("progresstrack.mousedown", e, $progressTrack);
    const min_x = $progressTrack.offset().left + 3;
    const width = $progressTrack.width();
    let offset_x = Math.min(width, Math.max(0, e.pageX - min_x));
    draggingCursor = true;
    function moveCursor(e) {
      $progressTrack.addClass('dragging');
      offset_x = Math.min(width, Math.max(0, e.pageX - min_x));
      $progressCursor.css('left', offset_x - 6 + 'px');
      if (updateBarOnDrag)
        $progressBar.css('width', 100 * (offset_x / width) + '%');
      p.onCursorMove && p.onCursorMove(offset_x / width);
    }
    $(document)
      .mousemove(moveCursor)
      .one('mouseup', (e) => {
        draggingCursor = false;
        $(document).unbind('mousemove');
        moveCursor(e);
        p.onChange((this.value = offset_x / width));
        setTimeout(function () {
          $progressTrack.removeClass('dragging');
        }, 1000);
      });
    return false;
  });
  this.setValue = function (newValue) {
    if (!isNaN(newValue)) {
      this.value = Math.min(1, Math.max(0, newValue));
      $progressBar.css('width', 100 * this.value + '%');
      if (!draggingCursor) {
        $progressCursor.css(
          'left',
          $progressTrack.width() * this.value - 6 + 'px',
        );
        p.onCursorMove && p.onCursorMove(this.value);
      }
    }
    return this.value;
  };
}

/////////////////////////////////////////////////////////////////////////////////

function WhydPlayer() {
  // Playem ignores the preferences passed to its constructor => defaults apply:
  // it loops, and gives 10 seconds for tracks to (try to) start playing
  window.playem = new window.Playem();
  let currentTrack = null;
  let isPlaying = false;
  let isShuffle = false;
  inheritEventEmitter(this); // adds on() and emit() methods

  // utility functions

  function setPageTitlePrefix(symbol) {
    const spacePos = window.document.title.indexOf(' ');
    if (spacePos < 3)
      window.document.title = window.document.title.substr(spacePos + 1);
    window.document.title = symbol + ' ' + window.document.title;
  }

  // ui init

  let div = document.getElementById('whydPlayer');
  if (!div) {
    document.body.appendChild(document.createElement('div')).id = 'whydPlayer';
    div = document.getElementById('whydPlayer');
    //div.appendChild(document.createElement('div')).id = "playerContainer";
    div.appendChild(document.createElement('div')).innerHTML = [
      '<div class="buttons">',
      '	<button id="btnPrev" onclick="whydPlayer.prev()"></button>',
      '	<button id="btnPlay" onclick="whydPlayer.playPause()"></button>',
      '	<button id="btnNext" onclick="whydPlayer.next()"></button>',
      '</div>',
      //	'<span id="trackPoster">(none)</span>',
      '<div class="progressPanel">',
      '	<div id="btnLike" class="button" onclick="whydPlayer.like()"><div></div></div>',
      '	<div id="btnRepost" class="button" onclick="whydPlayer.repost()"><div></div></div>',
      '	<span id="trackTitle">(none)</span>',
      '	<div id="progressTrack" class="progressTrack">',
      '		<div id="progressBar" class="progressBar"></div>',
      '		<div id="progressCursor" class="progressCursor"></div>',
      '	</div>',
      '	<div id="progressTimer"></div>',
      '</div>',
      '<div id="btnShuffle" onclick="whydPlayer.toggleShuffle()"><div></div></div>',
      '<div class="volumePanel">',
      '	<div class="volume less"></div>',
      '	<div id="volumeTrack" class="progressTrack">',
      '		<div class="progressBar"></div>',
      '		<div class="progressCursor"></div>',
      '	</div>',
      '	<div class="volume more"></div>',
      '</div>',
    ].join('\n');
  }

  const $body = $('body');
  const $trackTitle = $('#trackTitle');
  const $trackNumber = $('#trackNumber');
  const $trackSrc = $('#trackSrc');

  function setState(state, $post) {
    // var loading = state == 'loading';
    isPlaying = state == 'playing';

    $body.toggleClass('playing', isPlaying);

    const classes = $body.attr('class').split(' ');
    for (const i in classes)
      if (classes[i].startsWith('playing_')) $body.removeClass(classes[i]);
    $body.addClass('playing_' + currentTrack.playerName);

    $trackSrc.attr('href', currentTrack.metadata.url);

    // for invisible embeds (e.g. soundcloud)
    $('.post .play')
      .removeClass('loading')
      .removeClass('playing')
      .removeClass('paused');
    if ($post) $post.find('.play').addClass(state);

    // for visible embeds (e.g. youtube)
    $('#playBtnOverlay')
      .removeClass('loading')
      .removeClass('playing')
      .removeClass('paused')
      .addClass(state);
  }

  if (typeof document.hasFocus === 'function' && !USING_ELECTRON) {
    let hadFocus = true,
      wasPlaying = false;
    const updateFocusState = () => {
      const hasFocus = document.hasFocus();
      if (hasFocus !== hadFocus) {
        if (!hasFocus) {
          // user just left Openwhyd => page lost focus
          wasPlaying = isPlaying;
          // if (isPlaying) window.playem.pause();
        } else if (hasFocus) {
          // user just came back to Openwhyd
          if (wasPlaying) {
            // window.playem.resume();
            if (window.showMessage) {
              window.showMessage(
                'Your web browser may prevent some tracks from playing in the background.' +
                  ' For a better experience, consider installing <a href="https://openwhyd.org/download"' +
                  ' target="_blank">Openwhyd Desktop App</a> 👌',
                false,
              );
            }
          }
        }
        hadFocus = hasFocus;
      }
    };
    updateFocusState();
    setInterval(updateFocusState, 500);
  }

  const $progressTimer = $('#progressTimer'),
    $trackDragPos = $('#trackDragPos');

  const progressBar = new ProgressBar({
    progressTrack: $('#progressTrack'),
    onCursorMove: function (pos) {
      if (pos && currentTrack.trackDuration) {
        $trackDragPos.text(formatTime(currentTrack.trackDuration * pos));
        $trackDragPos.css({
          left: 100 * pos + '%',
          'margin-left': '-' + $trackDragPos.width() / 2 + 'px',
        });
      }
    },
    onChange: function (pos) {
      window.playem.seekTo(pos);
      setProgress(pos);
    },
  });

  function formatTime(secTotal) {
    const mn = Math.floor(secTotal / 60);
    const sec = '' + Math.floor(secTotal - mn * 60);
    return '' + mn + ':' + (sec.length < 2 ? '0' : '') + sec;
  }

  function setProgress(progress) {
    if (progress && !isNaN(progress) && currentTrack.trackDuration) {
      progressBar.setValue(progress);
      $progressTimer.text(
        formatTime(currentTrack.trackDuration * progress) +
          ' / ' +
          formatTime(currentTrack.trackDuration),
      );
    }
  }

  const $volumeTrack = $('#volumeTrack');
  if ($volumeTrack.length) {
    let prevVolumeLevel = 1.0;
    const $volumeBtn = $('.volume').click(function () {
      setVolume(volumeBar.value > 0.01 ? 0 : prevVolumeLevel);
    });
    const setVolume = (pos) => {
      window.playem.setVolume(pos);
      volumeBar.setValue(pos);
      $volumeBtn.toggleClass('mute', pos < 0.01);
      $volumeBtn.toggleClass('half', pos < 0.5);
      if (pos > 0.1) prevVolumeLevel = pos;
      return pos;
    };
    var volumeBar = new ProgressBar({
      value: 1.0,
      updateBarOnDrag: true,
      progressTrack: $volumeTrack,
      onChange: setVolume,
    });
  }

  // data provider

  const shortcuts = {
    '/yt/': window.location.protocol + '//youtube.com/v/',
    '/sc/': window.location.protocol + '//soundcloud.com/',
    '/dm/': window.location.protocol + '//dailymotion.com/video/',
    '/vi/': window.location.protocol + '//vimeo.com/',
    '/ja/': window.location.protocol + '//jamendo.com/track/',
    '/sp/': window.location.protocol + '//open.spotify.com/track/',
    '/dz/': window.location.protocol + '//www.deezer.com/track/',
    // TODO: bandcamp?
  };

  function addTrackByEid(eId, metadata) {
    eId = '' + eId;
    const src =
      (shortcuts[eId.substr(0, 4)] || eId.substr(0, 4)) + eId.substr(4);
    const track = window.playem.addTrackByUrl(src, metadata);
    if (!track.player) {
      console.warn('addTrackByEid, track was not recognized:', track);
      $(metadata.post).addClass('disabled');
    }
    return track;
  }

  function addTrackFromAnchor(e) {
    const post = e.parentNode;
    const authorHtml = ($(post).find('.author') || [])[0];
    const title = (post.getElementsByTagName('h2') || [])[0];
    addTrackByEid(e.dataset ? e.dataset.eid : e.getAttribute('data-eid'), {
      title: title ? title.innerHTML : null,
      url: e.getAttribute('href'),
      authorHtml: authorHtml ? authorHtml.innerHTML : null,
      post: post,
      img: $(post).find('.thumb > img').first().attr('src'),
      pid: $(post).attr('data-pid'),
      eid: $(post).attr('data-eid'),
      isLoved: !!(post.dataset
        ? post.dataset.loved
        : post.getAttribute('data-loved')),
    });
  }

  function populateTracksFromPosts() {
    console.log('populating track list...');
    window.playem.clearQueue();
    const posts = $('.post:visible');
    for (let i = 0; i < posts.length; ++i)
      addTrackFromAnchor(posts[i].getElementsByTagName('a')[0]);
    const playQueue = window.playem.getQueue();
    if (isShuffle && playQueue && playQueue.length) shuffleArray(playQueue);
    //console.log("shuffled?", isShuffle, playQueue.length, playQueue.map(function(a){return a.index;}));
    return playQueue;
  }

  let $post = null;

  function highlightTrack(track) {
    $('.post').removeClass('playing');
    $post = $(
      track.metadata.post ||
        '.post:visible[data-pid=' + track.metadata.pid + ']',
    ).addClass('playing');
    $body.toggleClass('reduced', $post.length == 0 || $post.is(':hidden'));
    return $post;
  }

  function playTrack(index) {
    failedTracks.clear();
    window.playem.play(index);
  }

  function logTrackPlay() {
    if (currentTrack.yetToPublish) {
      currentTrack.yetToPublish = false;
      if (!currentTrack.metadata.pid) {
        return;
      }
      // ajax increment play counter
      const data = {
        action: 'incrPlayCounter',
        pId: currentTrack.metadata.pid,
        eId: currentTrack.metadata.eid,
        duration: currentTrack.trackDuration,
      };
      if (currentTrack.metadata.logData) {
        // error and fallback data
        data.logData = currentTrack.metadata.logData;
        if (typeof document.hasFocus === 'function') {
          data.logData.foc = document.hasFocus();
        }
        delete currentTrack.metadata.logData;
      }
      $.ajax({
        type: 'POST',
        url: '/api/post',
        contentType: 'application/json; charset=utf-8', // otherwise, jquery sends `prop[prop]` url-encoded entries that are not recognized by openwhyd's server
        data: JSON.stringify(data),
        success: function () {
          const $nbPlays = $post.find('.nbPlays');
          $nbPlays.text((parseInt($nbPlays.text()) || 0) + 1).show();
        },
      });
      currentTrack.metadata.tStart = new Date();
      // also send to google analytics
      window.Whyd.tracking.logTrackPlay(currentTrack.metadata.pid);
    }
  }

  // tracks that failed since the last playback request or progress,
  // to stop instead of looping endlessly when no track of the queue can be played
  const failedTracks = new Set();
  const getTrackKey = (track) => track.trackId || track.url;

  // handlers for events coming from Playem
  const playemEventHandlers = {
    onError: function (e) {
      if (currentTrack.metadata.logData) logTrackPlay();

      //Detect user agent for electron specific message
      let failedTrackMessage;
      if (USING_ELECTRON) {
        failedTrackMessage = 'Oops, we could not play this track...';
      } else {
        failedTrackMessage =
          'Oops, we could not play' +
          ' <a href="' +
          currentTrack.metadata.url +
          ' target="_blank">this track</a>...' +
          ' Please try with <a href="https://openwhyd.org/download"' +
          ' target="_blank">Openwhyd Desktop App</a> 👌';
      }

      window.showMessage && window.showMessage(failedTrackMessage, true);
      if (e && e.track) {
        console.log('cleaning track metadata before logging', e.track);
        // to prevent circular object
        e.eId = e.track.metadata.eid;
        e.pId = e.track.metadata.pid;
        e.trackUrl = e.track.url;
        delete e.track;
      }
      currentTrack.metadata.logData = {
        err: e || {}, // TODO: check that format is correct
      };
      logTrackPlay();
      failedTracks.add(getTrackKey(currentTrack));
      const queue = window.playem.getQueue();
      const canPlayAnother = queue.some(
        (track) => !failedTracks.has(getTrackKey(track)),
      );
      if (queue.length > 1 && canPlayAnother) window.playem.next();
      else {
        window.playem.stop();
        playemEventHandlers.onPause(); // stop() does not update the UI
      }
    },
    onReady: function () {
      // hide the player after init
      //$(playerContainer.parentNode).addClass("reduced");
      //populateTracksFromPosts();
    },
    onTrackChange: function (track) {
      currentTrack = track;
      currentTrack.yetToPublish = true;

      // display the play bar and the player
      $(div).show();
      $('#contentPane').addClass('withPlayer');
      setProgress();

      // update the current track title
      $trackTitle.html(track.metadata.title);
      $trackNumber.text(track.index + 1 + '. ');
      try {
        $trackTitle.ajaxify();
      } catch (e) {
        console.error(e);
      }
      $('#trackThumb').css(
        'background-image',
        "url('" + track.metadata.img + "')",
      );
      $('#btnLike').toggleClass('loved', track.metadata.isLoved);

      // highlight the post being played
      $post = highlightTrack(track);
      setState('loading', $post);
    },
    onPlay: () => {
      setState('playing', $post);
      setPageTitlePrefix('▶');
      $('#btnPlay').addClass('playing');

      this.emit('play', currentTrack);
      logTrackPlay();
    },
    onEnd: function () {
      if (window.user && window.user.lastFm)
        $.post(
          '/api/post',
          {
            action: 'scrobble',
            pId: currentTrack.metadata.pid,
            trackDuration: currentTrack.trackDuration,
            timestamp: Math.floor(
              currentTrack.metadata.tStart.getTime() / 1000,
            ),
          },
          function (res) {
            console.log('scrobbled to last.fm, baby!', res);
          },
        );
    },
    onPause: () => {
      setState('paused', $post);
      setPageTitlePrefix('❚❚');
      $('#btnPlay').removeClass('playing');
      this.emit('pause', currentTrack);
    },
    // todo: call from whydPlayer.onTrackChange() instead of exposing this function to playem
    loadMore: function (params, cb) {
      if (params || cb) return window.loadMore(params, cb);
      else if (!isShuffle) {
        const $btnLoadMore = $('.btnLoadMore:visible');
        if ($btnLoadMore.length) $btnLoadMore.click();
      }
    },
    onTrackInfo: function (info) {
      if (info.trackPosition > 0) failedTracks.clear();
      setProgress(Number(info.trackPosition) / Number(info.trackDuration));
    },
  };

  // log events from Playem before handling them
  const wrapLogger = (function () {
    // var lastLog = null;
    return function (evtName, handler) {
      return function (data) {
        console.debug(`[wrapLogger] ${evtName}`, data);
        // var playerName;
        // try {
        //   playerName = data.playerName;
        // } catch (e) {}
        // var log = evtName + (playerName ? ' (' + playerName + ')' : '');
        // if (log != lastLog) {
        //   console.log('%cevt: ' + log, 'color:#888');
        //   lastLog = log;
        // }
        handler.apply(null, arguments);
      };
    };
  })();

  // init whydPlayer DOM elements

  let playerContainer = document.getElementById('playerContainerSub');
  if (!playerContainer) {
    playerContainer = document.createElement('div');
    $(playerContainer).append(
      '<div id="playBtnOverlay" onclick="window.whydPlayer.playPause();">',
    );

    let $containerParent = $('#contentPane');
    if (!$containerParent.length) $containerParent = $body;

    $containerParent.prepend(
      $('<div id="playerContainer">').append(playerContainer),
    );
  }
  $('body').addClass('reduced');

  // init playem object, based on DOM elements

  for (const evtName in playemEventHandlers)
    window.playem.on(
      evtName,
      wrapLogger(evtName, playemEventHandlers[evtName]),
    );

  const genericHolder = document.createElement('div');
  genericHolder.id = 'genericholder';
  playerContainer.appendChild(genericHolder);

  const defaultDefaultParams = {
    playerId: 'genericplayer',
    origin: window.location.host || window.location.hostname || 'openwhyd.org',
    playerContainer: genericHolder,
  };

  // var inProduction = window.location.href.indexOf('//openwhyd.org') > -1;
  // var inTest = window.location.href.indexOf('//whyd.fr') > -1; // pre-production

  try {
    window.BandcampPatchedPlayer = function () {
      console.info('init BandcampPatchedPlayer');
      return window.BandcampPlayer.apply(this, arguments);
    };
    window.BandcampPatchedPlayer.prototype = window.BandcampPlayer.prototype;
    window.BandcampPatchedPlayer.prototype.play = function (id) {
      const requestedTrack = currentTrack;
      const isObsolete = () => currentTrack !== requestedTrack; // e.g. if the user skipped this track
      $.ajax({
        type: 'GET',
        url: '/api/bandcampExtractor',
        data: { eId: `/bc/${id}` },
        success: ({ streamURL, error } = {}) => {
          if (isObsolete()) return;
          if (error) {
            console.warn('bandcampExtractor error response:', error);
            this.clientCall('onError', this, {
              source: 'BandcampPatchedPlayer',
              error,
            });
          } else {
            this.playStreamUrl(streamURL);
          }
        },
        error: (err, textStatus, errorThrown) => {
          if (isObsolete()) return;
          console.error('bandcampExtractor error:', err);
          this.clientCall('onError', this, {
            source: 'BandcampPatchedPlayer',
            error: 'message' in err ? err.message : errorThrown || textStatus,
          });
        },
      });
    };
  } catch (err) {
    console.warn('failed to initialize BandcampPatchedPlayer:', err);
  }

  const PLAYERS = {
      // yt: inProduction ? 'YoutubeIframePlayer' : (inTest?'YoutubeIframePlayer':'YoutubeIframePlayer'),
      yt: 'YoutubeIframePlayer',
      sc: 'SoundCloudPlayer',
      dm: 'DailymotionPlayer',
      vi: 'VimeoPlayer',
      dz: 'DeezerPlayer',
      ja: 'JamendoPlayer',
      bc: window.BandcampPatchedPlayer
        ? 'BandcampPatchedPlayer'
        : 'BandcampPlayer',
      fi: 'AudioFilePlayer',
      sp: 'SpotifyPlayer',
    },
    /** @type {Record<string, any>} */
    players = {};

  for (const prefix in PLAYERS)
    players[prefix] = window.playem.addPlayer(
      window[PLAYERS[prefix]],
      defaultDefaultParams,
    );

  // skip MP3 files and Jamendo tracks that can't be loaded (e.g. 404), without waiting for the timeout
  for (const prefix of ['fi', 'ja']) {
    const player = players[prefix]; // based on SoundManager
    player.soundOptions.onload = function (success) {
      if (success || player.widget !== this) return;
      // ignore the previous track, if the next one was requested but is not loading yet
      if (player.embedVars.trackId !== currentTrack?.trackId) return;
      // this handler also cancels the timeout, and ignores errors if another player is active
      player.eventHandlers.onError(player, {
        code: 'load_error',
        source: PLAYERS[prefix],
      });
    };
  }

  // http://stackoverflow.com/questions/2450954/how-to-randomize-a-javascript-array
  function shuffleArray(array) {
    let currentIndex = array.length,
      temporaryValue,
      randomIndex;
    while (0 !== currentIndex) {
      randomIndex = Math.floor(Math.random() * currentIndex);
      currentIndex -= 1;
      temporaryValue = array[currentIndex];
      array[currentIndex] = array[randomIndex];
      array[currentIndex].index = currentIndex;
      array[randomIndex] = temporaryValue;
    }
    return array;
  }

  // ui-bound handlers

  const exports = {
    detectTrackByUrl: function (url) {
      for (const i in players) {
        const player = players[i];
        const eId = player.getEid(url);
        if (eId) return eId;
      }
    },
    fetchTrackByUrl: function (url, cb) {
      for (const playerId in players) {
        var player = players[playerId];
        var eId = player.getEid(url);
        if (eId) {
          const returnTrack = (track) => {
            track = track || {};
            track.playerLabel = player.label;
            track.eId = track.eId || '/' + playerId + '/' + (track.id || eId);
            cb(track);
          };
          if (!player.fetchMetadata) {
            returnTrack();
          } else {
            player.fetchMetadata(url, returnTrack);
          }
          return;
        }
      }
      cb();
    },
    toggleShuffle: function (value) {
      if (value != undefined && value == isShuffle) return isShuffle;
      isShuffle = !isShuffle;
      $body.toggleClass('isShuffle', isShuffle);
      if (isShuffle)
        window.loadMore({ limit: MAX_POSTS_TO_SHUFFLE }, function () {
          populateTracksFromPosts();
        });
      else populateTracksFromPosts(); // will shuffle the tracks
      if (isShuffle) {
        if (!isPlaying) playTrack(0);
      }
      return isShuffle;
    },
    getCurrentTrack: function () {
      return currentTrack;
    },
    pause: function () {
      if (currentTrack && isPlaying) window.playem.pause();
    },
    playPause: () => {
      if (!currentTrack) this.playAll();
      else if (isPlaying) this.pause();
      else if (failedTracks.has(getTrackKey(currentTrack))) {
        playTrack(null); // nothing to resume => try the current track again
      } else window.playem.resume();
    },
    next: function () {
      failedTracks.clear();
      window.playem.next();
    },
    prev: function () {
      failedTracks.clear();
      window.playem.prev();
    },
    playAll: (postNode) => {
      isShuffle = false;
      $body.removeClass('isShuffle');
      const trackList = populateTracksFromPosts();
      let trackNumber = 0;
      if (postNode)
        trackList.forEach((track, i) => {
          if (track.metadata.post == postNode) trackNumber = i;
        });
      if (currentTrack && currentTrack.metadata.post == postNode)
        this.playPause();
      else playTrack(trackNumber);
    },
    updateTracks: function () {
      populateTracksFromPosts();
    },
    like: function () {
      if (currentTrack.metadata)
        window.toggleLovePost(currentTrack.metadata.post.dataset.pid);
    },
    repost: function () {
      const post = currentTrack?.metadata?.post;
      if (!post) return;
      const pid = post.dataset.pid;
      if (pid) {
        window.publishPost(pid);
        return;
      }
      // track was not posted yet (e.g. on a /yt/<id> page) => add it by eId
      const $post = $(post);
      window.publishPost({
        eId: $post.find('.thumb').attr('data-eid'),
        title: $post.find('h2 a').first().text(),
        img: $post.find('.thumb img').first().attr('src'),
      });
    },
    comment: function () {
      if (currentTrack.metadata)
        window.goToPage('/c/' + currentTrack.metadata.post.dataset.pid);
    },
    refresh: function () {
      if (currentTrack) {
        /*var $post =*/ highlightTrack(currentTrack);
        setState(isPlaying ? 'playing' : 'loading', $post);
        $body.toggleClass('isShuffle', isShuffle);
      }
    },
    toggleFullscreen: function (toggle) {
      $body.removeClass('reduced').toggleClass('fullscreenVideo', toggle);
    },
    populateTracks: () => {
      populateTracksFromPosts();
      this.refresh();
    },
    setVolume: function (vol) {
      window.playem.setVolume(vol);
    },
  };

  for (const f in exports) this[f] = exports[f];

  //populateTracksFromPosts();
  return this; //exports;
}

/*loader.whenReady*/ (function () {
  console.log('Loading Playem...');
  window.whydPlayer = new WhydPlayer();
  window.playTrack = USING_IOS
    ? function () {
        return true;
      }
    : function (embedLink) {
        setTimeout(function () {
          window.whydPlayer.playAll(embedLink.parentNode);
        }, 10);
        return false;
      };
  if (window.location.href.includes('#autoplay')) window.whydPlayer.playAll();

  console.log('Playem is ready!');
})();
