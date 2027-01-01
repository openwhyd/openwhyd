// @ts-check

const commentModel = require('../../models/comment.js');
const { fetchPostOrThrow } = require('../posts.js');
const { ErrorWithStatusCode } = require('../../lib/ErrorWithStatusCode.js');

/**
 * @type {import('../../domain/api/Features.js').AddComment}
 */
async function addComment(user, addCommentRequest) {
  const { pId, text } = addCommentRequest;

  if (!text.trim()) {
    throw new ErrorWithStatusCode(400, 'invalid parameter: text is empty');
  }

  const post = await fetchPostOrThrow(pId);

  const comment = await new Promise((resolve, reject) => {
    const insertion = commentModel.insert(
      {
        uId: user.id,
        pId: String(post._id), // instead of the provided pId, which may contain uppercase letters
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

/** @type {import('../types.ts').Endpoint<import('../../domain/api/Features.js').AddCommentRequest>} */
module.exports = {
  name: 'addComment',
  scope: 'comments:write',
  maxRequestsPerMinute: 6,
  requestSchema: {
    type: 'object',
    properties: {
      pId: { type: 'string' },
      text: { type: 'string', maxLength: commentModel.MAX_COMMENT_LENGTH },
    },
    required: ['pId', 'text'],
    additionalProperties: false,
  },
  handler: addComment,
};
