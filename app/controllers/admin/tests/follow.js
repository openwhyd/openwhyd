// usage: run from http://localhost:8080/admin/test
// TODO: turn this script into a proper integration test and move it outside of the app

const followModel = require('../../../models/follow.js');
const { logError } = require('../../../lib/log-error.js');

exports.makeTests = function (p) {
  const testVars = {};

  return [
    [
      'fetchUserSubscriptions',
      function fetchSubscriptions(cb) {
        //console.time("fetchUserSubscriptions");
        followModel
          .fetchUserSubscriptions(p.loggedUser.id, function (subscriptions) {
            testVars.uidList = [p.loggedUser.id];
            for (const i in subscriptions.subscriptions)
              if (subscriptions.subscriptions[i].id)
                testVars.uidList.push(
                  ('' + subscriptions.subscriptions[i].id).replace('/u/', ''),
                );
            //console.timeEnd("fetchUserSubscriptions");
            cb(true);
          })
          .catch((err) => {
            logError('[admin.tests] fetchUserSubscriptions', err);
            cb(false);
          });
      },
    ],
    [
      'fetchSubscriptionArray == fetchUserSubscriptions',
      function fetchSubscriptions(cb) {
        //console.time("fetchSubscriptionArray");
        followModel
          .fetchSubscriptionArray(p.loggedUser.id)
          .then((subscriptions) => {
            subscriptions.push(p.loggedUser.id);
            //console.timeEnd("fetchSubscriptionArray");
            cb(subscriptions.sort().join() === testVars.uidList.sort().join());
          })
          .catch((err) => {
            logError('[admin.tests] fetchSubscriptionArray', err);
            cb(false);
          });
      },
    ],
  ];
};
