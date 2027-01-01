// @ts-check

const mongodb = require('../../models/mongodb.js');
const postModel = require('../../models/post.js');
const commentModel = require('../../models/comment.js');
const { makeLoggedUnexpectedError } = require('../errors.js');
const { ErrorWithStatusCode } = require('../../lib/ErrorWithStatusCode.js');

/**
 * @type {import('../../domain/api/Features.js').AddComment}
 */
async function addComment(user, addCommentRequest) {
  const { pId, text } = addCommentRequest;

  if (!mongodb.isObjectId(pId)) {
    throw new ErrorWithStatusCode(400, 'invalid parameter: pId');
  }

  if (!text.trim()) {
    throw new ErrorWithStatusCode(400, 'invalid parameter: text is empty');
  }

  const canonicalPostId = pId.toLowerCase();

  const post = await new Promise((resolve) =>
    postModel.fetchPostById(canonicalPostId, resolve),
  );

  // fetchPostById() logs database errors, and then returns undefined instead of null
  if (post === undefined) {
    throw makeLoggedUnexpectedError();
  }

  if (!post) {
    throw new ErrorWithStatusCode(404, 'post not found');
  }

  const comment = await new Promise((resolve, reject) => {
    const insertion = commentModel.insert(
      {
        uId: user.id,
        pId: canonicalPostId,
        text,
      },
      (result) => {
        if (result?.error) {
          const error = result.error;
          reject(
            error === commentModel.TOO_QUICK_ERROR
              ? new ErrorWithStatusCode(429, error)
              : new Error(error.message || String(error)),
          );
        } else {
          resolve(result);
        }
      },
    );

    insertion.catch(reject);
  });

  if (!comment) {
    throw new Error('failed to add comment');
  }

  return comment;
}

exports.addComment = addComment;
