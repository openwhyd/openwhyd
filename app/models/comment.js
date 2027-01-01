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
const { logError } = require('../lib/log-error.js');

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

/**
 * Run a function of notifModel, and wait for its callback.
 * If it fails, log the error, so that the next users are still notified.
 * @param {string} context
 * @param {(cb: () => void) => Promise<void>} sendNotif
 */
const notify = (context, sendNotif) =>
  new Promise((resolve) => {
    sendNotif(() => resolve(undefined)).catch((err) => {
      logError(`[comment] ${context}`, err);
      resolve(undefined);
    });
  });

async function notifyUsers(comment) {
  const post = await new Promise((resolve) =>
    postModel.fetchPostById(comment.pId, resolve),
  );
  if (!post?.uId || post.error) return; // e.g. post not found
  const notifiedUids = new Set();

  for (const uId of snip.extractMentions(comment.text)) {
    console.log('notif mentioned users');
    notifiedUids.add(uId);
    await notify(`notify mentioned user ${uId}`, (cb) =>
      notifModel.mention(post, comment, uId, cb),
    );
  }

  if (!notifiedUids.has(post.uId)) {
    console.log('notify post author');
    notifiedUids.add(post.uId);
    await notify(`notify post author ${post.uId}`, (cb) =>
      notifModel.comment(post, comment, cb),
    );
  }

  console.log('notify previous commenters');
  /** @type {any} */
  let comments;
  await exports.fetch(
    { pId: comment.pId, _id: { $lt: comment._id } },
    { fields: { uId: 1 } },
    (res) => {
      comments = res;
    },
  );
  if (!Array.isArray(comments)) return; // the error was already logged by fetch()
  for (const { uId } of comments) {
    if (notifiedUids.has(uId)) continue;
    notifiedUids.add(uId);
    await notify(`notify previous commenter ${uId}`, (cb) =>
      notifModel.commentReply(post, comment, uId, cb),
    );
  }
}

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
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
  const lastC = await new Promise((resolve) => exports.fetchLast(p, resolve));
  if (
    lastC &&
    lastC.uId == comment.uId &&
    Date.now() - lastC._id.getTimestamp() < MIN_COMMENT_DELAY
  ) {
    cb({ error: TOO_QUICK_ERROR });
    return;
  }
  // actual insert
  const res = await getCol().insertOne(comment);
  // no need to fetch the comment from the db: if that failed, the caller would never be called back
  cb?.({ _id: res.insertedId, ...comment });
  // let notifications run in the background => no await
  notifyUsers(comment).catch((err) =>
    logError(`[comment] notifyUsers, pId: ${comment.pId}`, err),
  );
};

/** Callers must handle the rejection of the returned promise, e.g. in case of database error. */
exports.delete = async function (p, cb) {
  p = p || {};
  const q = { _id: mongodb.ObjectId('' + p._id) };
  const comment = await getCol().findOne(q);
  if (!comment) {
    cb?.({ error: 'comment not found' });
    return;
  }
  const post = await new Promise((resolve) =>
    postModel.fetchPostById(comment.pId, resolve),
  );
  if (!post || post.error) {
    cb?.({ error: post ? post.error : 'post not found' });
    return;
  }
  if (p.uId != post.uId && comment.uId != p.uId) {
    cb?.({ error: 'you are not allowed to delete this comment' });
    return;
  }
  const result = await getCol().deleteOne(q);
  cb?.(result);
};
