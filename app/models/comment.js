/**
 * comment model
 * comments on posts
 * @author: adrienjoly, whyd
 **/

const snip = require('../snip.js');
const mongodb = require('../models/mongodb.js');
const postModel = require('../models/post.js');
const notifModel = require('../models/notif.js');
const { fetchUserNameById } = require('./user.js');

const MIN_COMMENT_DELAY = 2000; // min 2 seconds between comments

const MAX_COMMENT_LENGTH = 5000; // in characters (unicode code points), to protect our database
exports.MAX_COMMENT_LENGTH = MAX_COMMENT_LENGTH;

const TOO_QUICK_ERROR =
  "You're commenting too quickly! Please try again in a few seconds.";
exports.TOO_QUICK_ERROR = TOO_QUICK_ERROR;

function getCol() {
  return mongodb.collections['comment'];
}

function stringify(a) {
  return '' + a;
}

exports.fetchLast = function (p, cb) {
  p = p || {};
  if (!p.pId) cb({ error: 'missing field: pId' });
  else
    getCol()
      .findOne({ pId: '' + p.pId }, { sort: [['_id', 'desc']] })
      .then(cb, (err) => cb({ error: err }));
};

exports.fetch = async function (q, p, cb) {
  q = q || {};
  p = p || {};
  p.sort = p.sort || [['_id', 'asc']];
  if (q._id)
    q._id = q._id.push
      ? { $in: q._id.map(mongodb.ObjectId) }
      : typeof q._id == 'string'
        ? mongodb.ObjectId(q._id)
        : q._id;
  if (q.pId)
    q.pId = {
      $in: (q.pId.push ? q.pId : [q.pId]).map(/*mongodb.ObjectId*/ stringify),
    };
  const { fields } = p ?? {};
  delete p.fields;
  let results;
  try {
    results = await getCol()
      .find(q, p)
      .project(fields ?? {})
      .toArray();
  } catch (err) {
    console.error('comment.fetch failed:', err.message);
    cb?.({ error: err });
    return;
  }
  cb?.(results);
};

function notifyUsers(comment) {
  postModel.fetchPostById(comment.pId, function (post) {
    if (!post?.uId || post.error) return; // e.g. post not found
    const notifiedUidSet = {};
    const todo = [];
    // notif mentioned users
    const mentionedUsers = snip.extractMentions(comment.text);
    if (mentionedUsers.length)
      todo.push(function (cb) {
        console.log('notif mentioned users');
        snip.forEachArrayItem(
          mentionedUsers,
          function (mentionedUid, next) {
            notifiedUidSet[mentionedUid] = true;
            notifModel.mention(post, comment, mentionedUid, next);
          },
          cb,
        );
      });
    // notify post author
    todo.push(function (cb) {
      if (notifiedUidSet[post.uId]) {
        cb();
        return;
      }
      console.log('notify post author');
      notifiedUidSet[post.uId] = true;
      notifModel.comment(post, comment, cb);
    });
    // notify previous commenters
    todo.push(function (cb) {
      console.log('notify previous commenters');
      exports.fetch(
        { pId: comment.pId, _id: { $lt: comment._id } },
        { fields: { uId: 1 } },
        function (comments = []) {
          const commentsByUid = snip.excludeKeys(
            snip.groupObjectsBy(comments, 'uId'),
            notifiedUidSet,
          );
          snip.forEachArrayItem(
            Object.keys(commentsByUid),
            function (uId, next) {
              notifiedUidSet[uId] = true;
              notifModel.commentReply(post, comment, uId, next);
            },
            cb,
          );
        },
      );
    });
    snip.forEachArrayItem(todo, function (fct, next) {
      fct(next);
    });
  });
}

exports.insert = async function (p, cb) {
  p = p || {};
  const comment = {
    uId: p.uId,
    uNm: await fetchUserNameById(p.uId) /*p.uNm*/,
    pId: /*mongodb.ObjectId*/ '' + p.pId,
    text: (p.text || '').trim(),
  };
  // checking parameters
  for (const f in comment)
    if (!comment[f]) {
      cb({ error: 'missing field: ' + f });
      return;
    }
  if ([...comment.text].length > MAX_COMMENT_LENGTH) {
    cb({
      error: `Your comment is too long (maximum: ${MAX_COMMENT_LENGTH} characters)`,
    });
    return;
  }
  // make sure user is not spamming
  exports.fetchLast(p, function (lastC) {
    if (
      lastC &&
      lastC.uId == comment.uId &&
      new Date() - lastC._id.getTimestamp() < MIN_COMMENT_DELAY
    )
      cb({ error: TOO_QUICK_ERROR });
    // actual insert
    else
      getCol()
        .insertOne(comment)
        .then(
          function (res) {
            // no need to fetch the comment from the db: if that failed, the caller would never be called back
            cb?.({ _id: res.insertedId, ...comment });
            notifyUsers(comment);
          },
          (err) => cb({ error: err }),
        );
  });
};

exports.delete = function (p, cb) {
  p = p || {};
  const q = { _id: mongodb.ObjectId('' + p._id) };
  getCol()
    .findOne(q)
    .then(
      function (comment) {
        if (!comment) {
          cb?.({ error: 'comment not found' });
          return;
        }
        postModel.fetchPostById(comment.pId, (post) => {
          if (!post || post.error) {
            cb && cb({ error: post ? post.error : 'post not found' });
            return;
          }
          if (p.uId != post.uId && comment.uId != p.uId) {
            cb && cb({ error: 'you are not allowed to delete this comment' });
            return;
          }
          getCol()
            .deleteOne(q)
            .then(cb, (err) => cb({ error: err }));
        });
      },
      (err) => cb({ error: err }),
    );
};
