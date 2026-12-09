// $ npx mocha test/unit/notifEmails-tests.js

const assert = require('node:assert');
const userModel = require('../../app/models/user.js');
const emailModel = require('../../app/models/email.js');
const notifTemplate = require('../../app/templates/notif.js');
const notifEmails = require('../../app/models/notifEmails.js');

describe('notifEmails.js', function () {
  describe('sendCommentReply()', function () {
    const OWNER_ID = 'owner_uid';
    const RECIPIENT_ID = 'recipient_uid';
    const post = { _id: 'post_id', uId: OWNER_ID, name: 'some track' };
    const comment = { uId: 'commenter_uid', uNm: 'Commenter', text: 'hi' };

    let prefsByUid;
    let sentTo;
    const originals = {};

    beforeEach(() => {
      sentTo = [];
      originals.fetchUser = userModel.fetchAndProcessUserById;
      originals.email = emailModel.email;
      originals.generate = notifTemplate.generateCommentReply;
      userModel.fetchAndProcessUserById = async (uId) => ({
        id: uId,
        name: uId,
        email: `${uId}@example.com`,
        pref: prefsByUid[uId],
      });
      emailModel.email = (to, subject, text, html, name, cb) => {
        sentTo.push(to);
        cb?.({ ok: true });
      };
      notifTemplate.generateCommentReply = async () => ({ subject: 'reply' });
    });

    afterEach(() => {
      userModel.fetchAndProcessUserById = originals.fetchUser;
      emailModel.email = originals.email;
      notifTemplate.generateCommentReply = originals.generate;
    });

    const sendCommentReply = () =>
      new Promise((resolve) =>
        notifEmails.sendCommentReply(post, comment, RECIPIENT_ID, resolve),
      );

    it("should not email a recipient who disabled reply emails, even if the track's owner allows them", async () => {
      prefsByUid = { [OWNER_ID]: { emRep: 0 }, [RECIPIENT_ID]: { emRep: -1 } };
      const res = await sendCommentReply();
      assert.deepEqual(sentTo, []);
      assert(res?.warn, 'should warn that the email was not sent');
    });

    it("should email a recipient who allows reply emails, even if the track's owner disabled them", async () => {
      prefsByUid = { [OWNER_ID]: { emRep: -1 }, [RECIPIENT_ID]: { emRep: 0 } };
      await sendCommentReply();
      assert.deepEqual(sentTo, [`${RECIPIENT_ID}@example.com`]);
    });
  });
});
