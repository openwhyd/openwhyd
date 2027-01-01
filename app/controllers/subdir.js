//@ts-check

/**
 * subdir controller
 * maps to another controller, based on the path
 * @author adrienjoly, whyd
 */

exports.controller = function (request, reqParams, response, features) {
  const path = request.url.split('?')[0];
  const splitted = path.split('/');
  const subDir = splitted[1];
  const ctrName = splitted[2];

  let controller;
  try {
    const safeCtrPath = `./${subDir}/${ctrName}`.replace(/\.\./g, '');
    controller = require(safeCtrPath).controller;
  } catch (err) {
    // most likely: there is no controller for this path
  }
  if (typeof controller !== 'function') {
    response.notFound();
    return;
  }
  // return the promise, if any, so that errors are handled by Application.js
  return controller(request, reqParams, response, features);
};
