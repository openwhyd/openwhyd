// usage: run from http://localhost:8080/admin/test
// TODO: turn this script into a proper integration test and move it outside of the app

const postModel = require('../../../models/post.js');
const followModel = require('../../../models/follow.js');
const { logError } = require('../../../lib/log-error.js');

function hashPosts(posts) {
  let hash = '';
  for (const i in posts) hash += posts[i]._id;
  //console.log("HASH", hash);
  return hash;
}

const onError = (testName, cb) => (err) => {
  logError(`[admin.tests] ${testName}`, err);
  cb(false);
};

exports.makeTests = function (p) {
  const testVars = {},
    OPTIONS = {
      limit: 1000,
    };
  return [
    [
      'fetchSubscriptionArray',
      function fetchSubscriptions(cb) {
        //console.time("fetchSubscriptionArray");
        followModel
          .fetchSubscriptionArray(p.loggedUser.id, function (subscriptions) {
            testVars.uidList = subscriptions.concat([p.loggedUser.id]);
            //console.timeEnd("fetchSubscriptionArray");
            cb(true);
          })
          .catch(onError('fetchSubscriptionArray', cb));
      },
    ],
    [
      'fetchByAuthorsOld',
      function (cb) {
        //console.time("fetchByAuthors_v1");
        postModel
          .fetchByAuthorsOld(testVars.uidList, OPTIONS, function (res) {
            //console.timeEnd("fetchByAuthors_v1");
            // console.log('=> fetchedByAuthorsOld: ', res.length, 'posts');
            testVars.hashedResult = hashPosts(res);
            cb(true);
          })
          .catch(onError('fetchByAuthorsOld', cb));
      },
    ],
    [
      'fetchByAuthors',
      function (cb) {
        //console.time("fetchByAuthors_v2");
        postModel
          .fetchByAuthors(testVars.uidList, OPTIONS, function (res) {
            //console.timeEnd("fetchByAuthors_v2");
            // console.log('=> fetchedByAuthors:', res.length, 'posts');
            cb(testVars.hashedResult === hashPosts(res));
          })
          .catch(onError('fetchByAuthors', cb));
      },
    ],
  ];
};
