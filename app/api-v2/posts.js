// @ts-check

const mongodb = require('../models/mongodb.js');
const postModel = require('../models/post.js');
const { ErrorWithStatusCode } = require('../lib/ErrorWithStatusCode.js');
const { makeLoggedUnexpectedError } = require('./errors.js');

/**
 * Fetch the post (i.e. track) that a request refers to.
 * @param {string} pId - as provided by the caller
 * @returns {Promise<any>} the post, as stored in the database
 * @throws {ErrorWithStatusCode} if the id is invalid, if the post does not exist, or if the database failed
 */
exports.fetchPostOrThrow = async (pId) => {
  if (!mongodb.isObjectId(pId)) {
    throw new ErrorWithStatusCode(400, 'invalid parameter: pId');
  }

  const post = await new Promise((resolve) =>
    postModel.fetchPostById(pId, resolve),
  );

  // fetchPostById() logs database errors, and then returns undefined instead of null
  if (post === undefined) {
    throw makeLoggedUnexpectedError();
  }

  if (!post) {
    throw new ErrorWithStatusCode(404, 'post not found');
  }

  return post;
};
