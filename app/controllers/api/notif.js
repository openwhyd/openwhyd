/**
 * notif controller
 * returns user's notifications
 * @author adrienjoly, whyd
 */

const notifModel = require('../../models/notif');
const { logError } = require('../../lib/log-error.js');
//var formidable = require('formidable'); // for POST request handling

exports.handlePostRequest = async function (request, postParams, response) {
  request.logToConsole('notif.controller', postParams);

  const uId = request.getUid();
  switch (postParams.action) {
    case 'test':
      var TEST_USER = {
        _id: '000000000000',
        id: '000000000000',
        name: 'test user',
      };
      // don't rely on the callback: it's not called if one of the users is not found
      await notifModel.subscribedToUser(TEST_USER.id, uId);
      response.renderJSON({ ok: true });
      break;
    case 'deleteAll':
      // can take time for users who have many notifications => respond without waiting
      notifModel
        .clearUserNotifs(uId)
        .catch((err) => logError(`[api.notif] deleteAll, uId: ${uId}`, err));
      response.renderJSON({ ok: true });
      break;
    case 'delete':
      notifModel
        .clearUserNotifsForPost(uId, postParams.pId)
        .catch((err) =>
          logError(
            `[api.notif] delete, uId: ${uId}, pId: ${postParams.pId}`,
            err,
          ),
        );
      response.renderJSON({ ok: true });
      break;
    default:
      console.log('warning: unrecognized action');
      response.badRequest();
  }
};

exports.controller = async function (req, reqParams, res) {
  //req.logToConsole("notif.controller", reqParams);
  const user = await req.checkLogin(/*res*/);
  if (!user) return res.legacyRender(); // replace by render(null) if user not logged

  if (req.method.toLowerCase() === 'post') {
    await exports.handlePostRequest(req, req.body, res);
  } else res.renderJSON(await notifModel.getUserNotifs(user.id));
};
