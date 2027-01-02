//@ts-check

// WIP: Type definitions are incomplete and some may be wrong
/** @typedef {{ loggedUser: any, pageUrl?: string }} RequestContext */
/** @typedef {{ uid?: string, user?: { lnk: string, pl: unknown } }} RequestedUserData */
/** @typedef {{ playlistId?: string }} RequestedPlaylistData */
/** @typedef {{ after?: number | string, limit?: number | string }} PaginationParameters */
/** @typedef {{ bodyClass?: string, format?: string, displayPlaylistName?: boolean, embedW?: unknown, content?: string, callback?: string }} RenderingAttributes */
/** @typedef { RequestContext & RequestedUserData & RequestedPlaylistData & PaginationParameters & RenderingAttributes } FetchAndRenderOptions */

/**
 * LibUser class
 * fetchs and renders a user's library
 * @author adrienjoly, whyd
 **/

const config = require('../models/config.js');
const userModel = require('../models/user.js');
const followModel = require('../models/follow.js');
const postModel = require('../models/post.js');
const feedTemplate = require('../templates/feed.js');

const playlistRenderer = require('./LibUserPlaylist.js');
const profileRenderer = require('./LibUserProfile.js');

// DATA FETCHING HELPERS

async function fetchPlaylists(options) {
  return userModel.fetchPlaylists(options.user, {});
}

function fetchLikes(options, callback) {
  postModel.countLovedPosts(options.user.id, function (count) {
    options.user.nbLikes = count;
    callback();
  });
}

function fetchStats(options, callback) {
  followModel.countSubscriptions(options.user.id, function (nbSubscriptions) {
    followModel.countSubscribers(options.user.id, function (nbSubscribers) {
      options.subscriptions = {
        nbSubscriptions: nbSubscriptions,
        nbSubscribers: nbSubscribers,
      };
      followModel.get(
        { uId: options.loggedUser.id, tId: options.user.id },
        function (err, res) {
          options.user.isSubscribed = !!res;
          callback();
        },
      );
    });
  });
}

function fetchNbTracks(options, callback) {
  postModel.countUserPosts(options.user.id, function (nbPosts) {
    options.user.nbTracks =
      nbPosts > 9999 ? Math.floor(nbPosts / 1000) + 'k' : nbPosts;
    callback();
  });
}

// PAGE RENDERING

function generateMixpanelCode(options) {
  return /*options.uid == options.loggedUser.id ? "" :*/ [
    '<script>',
    ' window.Whyd.tracking.log("Visit profile", "' + options.uid + '");',
    '</script>',
  ].join('\n');
}

const bareFormats = new Set(['json', 'links']);

/**
 * Callers must handle the rejection of the returned promise, if any.
 * @param {FetchAndRenderOptions} options
 */
function fetchAndRender(options, callback) {
  options.bodyClass = '';

  populatePaginationParameters(options);

  const renderer = options.playlistId ? playlistRenderer : profileRenderer;
  return renderer.fetchAndRender(options, (err, posts) => {
    if (err) return callback(err);
    if (bareFormats.has(options.format)) return callback(posts);
    if (!options.format && !options.embedW) {
      renderer.prepareTemplate(options);
    }
    feedTemplate.renderFeedAsync(posts, options, callback);
  });
}

// MAIN FUNCTION

const LNK_URL_PREFIX = {
  fb: 'facebook.com/',
  tw: 'twitter.com/',
  sc: 'soundcloud.com/',
  yt: 'youtube.com/user/',
  igrm: 'instagram.com/',
};

function populatePaginationParameters(options) {
  options.fetchParams = {
    after: options.after,
    before: options.before,
    limit: options.limit,
    // JSON lists of a user's posts are cheap to fetch, and clients (e.g. m.openwhyd.org) need to load many of them (up to a higher cap)
    isJson: options.format === 'json',
  };
  if (options.embedW)
    options.fetchParams.limit = process.appParams.nbTracksPerPlaylistEmbed;
  else if (options.limit && typeof options.limit !== 'number') {
    if (typeof options.limit === 'string')
      options.fetchParams.limit = parseInt(options.limit);
    else if (typeof options.limit === 'object' && options.limit.push)
      options.fetchParams.limit = parseInt(options.limit.pop());
    // keep only the last value
    // see https://github.com/openwhyd/openwhyd/issues/89
  }
}

function renderUserLinks(lnk) {
  // clean social links
  for (const i in lnk) lnk[i] = ('' + lnk[i]).trim();

  // for each social link, detect username and rebuild URL
  for (const i in LNK_URL_PREFIX)
    if (lnk[i]) {
      const parts = lnk[i].split('?').shift().split('/');
      lnk[i] = ''; // by default, if no username was found
      let username = '';
      while (!(username = parts.pop()));
      //for (let j=parts.length-1; j>-1; --j)
      //	if (parts[j]) {
      lnk[i] = LNK_URL_PREFIX[i] + username; //parts[j];
      //break;
      //	}
    }

  // make sure URLs are valid
  for (const i in lnk)
    if (lnk[i]) {
      const lnkBody = '//' + lnk[i].split('//').pop();
      if (i == 'home') {
        const isHttps = lnk[i].match(/^https:\/\//);
        lnk[i] = (isHttps ? 'https' : 'http') + ':' + lnkBody;
      } else {
        lnk[i] = lnkBody;
      }
    } else delete lnk[i];

  if (lnk.home)
    lnk.home = {
      url: lnk.home,
      renderedUrl: lnk.home.split('//').pop().split('/').shift(), //uiSnippets.shortenURLs(lnk.home).replace("...", "")
    };
}

function renderResponse(feed, options, lib, user) {
  if (options.callback) {
    const safeCallback = options.callback.replace(/[^a-z0-9_]/gi, '');
    const data = options.showPlaylists ? options.playlists : feed;
    lib.renderOther(
      safeCallback + '(' + JSON.stringify(data) + ')',
      'application/javascript',
    );
  } else if (options.format == 'links') {
    lib.renderOther(
      feed
        .map(function (p) {
          return config.translateEidToUrl((p || {}).eId);
        })
        .join('\n'),
      'text/text',
    );
  } else if (options.showPlaylists && options.format == 'json') {
    lib.renderJson(options.playlists);
  } else if (options.format == 'json') {
    lib.renderJson(feed);
  } else if (!feedTemplate.shouldRenderWholeProfilePage(options)) {
    lib.render({ html: feed });
  } else
    lib.renderPage(
      user,
      null /*sidebarHtml*/,
      generateMixpanelCode(options) + feed,
    );
}

/** @param {{ options: FetchAndRenderOptions, render: (unknown) => void }} lib */
async function renderUserLibrary(lib, user) {
  const options = lib.options;

  if (user == null) return lib.render({ errorCode: 'USER_NOT_FOUND' });

  options.pageUrl = options.pageUrl.replace(
    '/' + user.handle,
    '/u/' + user._id,
  );

  options.uid = '' + user._id;
  options.user = user;
  options.displayPlaylistName = !options.playlistId;

  if (options.user && options.user.lnk) renderUserLinks(options.user.lnk);

  // prepend required fetching operations in head of the call chain
  if (feedTemplate.shouldRenderWholeProfilePage(options)) {
    options.user.pl = await fetchPlaylists(options);
    await new Promise((resolve) => fetchStats(options, resolve));
    await new Promise((resolve) => fetchLikes(options, resolve));
    await new Promise((resolve) => fetchNbTracks(options, resolve));
  }
  const feed = await new Promise((resolve, reject) => {
    Promise.resolve(fetchAndRender(options, resolve)).catch(reject);
  });
  renderResponse(feed, options, lib, user);
}

exports.render = renderUserLibrary;
