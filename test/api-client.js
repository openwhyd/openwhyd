const util = require('node:util');
const assert = require('node:assert');
const { fetchWithJar, cookieJar } = require('./native-fetch');

const URL_PREFIX = 'http://localhost:8080';

const EXPECTED_RTK = 7; // cf app/controllers/invite.js

function fetchRequest(method, options, callback) {
  const { url, uri, jar, form, json, body, formData, headers } =
    typeof options === 'string' ? { url: options } : options;
  fetchWithJar(url || uri, {
    method,
    jar,
    form,
    json,
    body,
    formData,
    headers,
  })
    .then(async (response) => {
      const responseHeaders = Object.fromEntries(response.headers);
      responseHeaders['set-cookie'] = response.headers.getSetCookie();
      let responseBody = await response.text();
      if (json) {
        try {
          responseBody = JSON.parse(responseBody);
        } catch {
          // like `request`, keep the raw body when it is not valid JSON
        }
      }
      // mimic the shape of `request`'s response object
      return {
        statusCode: response.status,
        headers: responseHeaders,
        body: responseBody,
      };
    })
    // call back outside of the promise chain, so that errors thrown by the
    // callback (e.g. failed assertions) are not caught and passed to it again
    .then(
      (response) => process.nextTick(callback, null, response, response.body),
      (error) => process.nextTick(callback, error),
    );
}

// AUTH

function extractCookieJar(response) {
  const jar = cookieJar();
  if (((response.headers || {})['set-cookie'] || []).length) {
    jar.setCookie(response.headers['set-cookie'][0]);
  }
  return jar;
}

exports.logout = function logout(jar, callback) {
  exports.get(jar, `/login?action=logout&ajax=1`, function (error, res) {
    assert.ifError(error);
    assert.equal(res.response.statusCode, 200);
    callback(
      error,
      Object.assign({}, res, { jar: extractCookieJar(res.response) }),
    );
  });
};

exports.loginAs = function loginAs(user, callback) {
  const email = encodeURIComponent(user.email);
  const url = `/login?action=login&ajax=1&email=${email}&md5=${user.md5}`;
  exports.get(null, url, function (error, res) {
    assert.ifError(error); // TODO: pass error to callback
    assert.equal(res.response.statusCode, 200); // TODO: pass error to callback
    const jar = extractCookieJar(res.response);
    const loggedIn = !!jar.getCookieString(URL_PREFIX);
    callback(error, Object.assign({}, res, { jar, loggedIn }));
  });
};

exports.signupAs = async function signupAs(user, callback) {
  const body = await new Promise((resolve, reject) =>
    fetchRequest(
      'GET',
      { url: `${URL_PREFIX}/api/signup/rTk/${EXPECTED_RTK}` },
      (error, response, body) => (error ? reject(error) : resolve(body)),
    ),
  );
  const sTk = body.split('value="').pop().split('"')[0];
  fetchRequest(
    'POST',
    {
      url: `${URL_PREFIX}/register`,
      json: true,
      body: Object.assign(
        {
          ajax: 1,
          sTk,
        },
        user,
      ),
    },
    function (error, response, body) {
      assert.ifError(error); // TODO: pass error to callback
      assert.equal(response.statusCode, 200); // TODO: pass error to callback
      const jar = extractCookieJar(response);
      const loggedIn = !!jar.getCookieString(URL_PREFIX);
      callback(error, { response, body, jar, loggedIn });
    },
  );
};
// HTTP request wrappers

exports.getRaw = function (jar, url, callback) {
  fetchRequest(
    'GET',
    { jar, url: `${URL_PREFIX}${url}` },
    function (error, response, body) {
      callback(error, { response, body });
    },
  );
};

exports.get = function (jar, url, callback) {
  exports.getRaw(jar, url, function (error, { response, body }) {
    let parsedBody = undefined;
    try {
      parsedBody = JSON.parse(body);
    } catch (e) {
      error = error || e;
    }
    callback(error, { response, body: parsedBody, jar });
  });
};

exports.postRaw = function (jar, url, body, callback) {
  fetchRequest(
    'POST',
    { jar, url: `${URL_PREFIX}${url}`, body, json: typeof body === 'object' },
    (error, response, body) => callback(error, { response, body }),
  );
};

// USER

exports.getMyPosts = function (jar, callback) {
  fetchRequest(
    'GET',
    { jar, url: `${URL_PREFIX}/me?format=json` },
    function (error, response, body) {
      assert.ifError(error);
      assert.equal(response.statusCode, 200);
      callback(error, { response, body, posts: JSON.parse(body), jar });
      // => body: {"errorCode":"USER_NOT_FOUND","error":"User not found..."} ???
    },
  );
};

exports.getUser = function (jar, body, callback) {
  // TODO: pass body parameters
  exports.get(jar, `/api/user`, function (error, res) {
    assert.ifError(error);
    assert.equal(res.response.statusCode, 200);
    callback(error, res);
  });
};

/** Documentation: https://openwhyd.github.io/openwhyd/API.html#set-user-data */
exports.setUser = function (jar, body, callback) {
  fetchRequest(
    'POST',
    {
      jar,
      url: `${URL_PREFIX}/api/user`,
      json: true,
      body,
    },
    function (error, response, body) {
      assert.ifError(error);
      assert.equal(response.statusCode, 200);
      callback(error, { response, body, jar });
    },
  );
};

// /api/post

exports.addPost = async function (jar, reqBody) {
  const { response, body } = await new Promise((resolve, reject) =>
    fetchRequest(
      'POST',
      {
        jar,
        url: `${URL_PREFIX}/api/post`,
        json: true,
        body: Object.assign({ action: 'insert' }, reqBody),
      },
      function (error, resp, resBody) {
        if (error) reject(error);
        else resolve({ response: resp, body: resBody });
      },
    ),
  );
  assert.equal(
    response.statusCode,
    200,
    body?.error?.message ?? body?.error ?? body,
  );
  return { response, body, jar };
};

exports.addComment = function (jar, body, callback) {
  fetchRequest(
    'POST',
    {
      jar,
      url: `${URL_PREFIX}/api/post`,
      json: true,
      body: Object.assign({ action: 'addComment' }, body),
    },
    function (error, response, body) {
      assert.ifError(error);
      assert.equal(response.statusCode, 200);
      callback(error, { response, body, jar });
    },
  );
};

exports.deletePost = async function (jar, postId) {
  const { response, body } = await new Promise((resolve, reject) =>
    fetchRequest(
      'POST',
      {
        jar,
        url: `${URL_PREFIX}/api/post`,
        json: true,
        body: Object.assign({ action: 'delete' }, { _id: postId }),
      },
      function (error, response, body) {
        if (error) reject(error);
        else resolve({ response, body });
      },
    ),
  );
  assert.equal(response.statusCode, 200, body);
  return { response, body, jar };
};

exports.getPlaylist = function (jar, plId, callback) {
  exports.get(jar, `/api/playlist?id=${plId}`, callback);
};

exports.getPlaylistTracks = function (jar, uId, plId, callback) {
  // TODO: define a version that accepts parameters (limit, after, before...)
  exports.get(jar, `/${uId}/playlist/${plId}?format=json`, callback);
};

/**
 * Requests the deletion of an uploaded file.
 * @param {*} jar
 * @param {string} id - name of the uploaded file
 * @returns {Promise<{ response: { statusCode: number }, body: any }>}
 */
exports.deleteUploadedFile = function (jar, id) {
  return new Promise((resolve, reject) =>
    fetchRequest(
      'POST',
      {
        jar,
        url: `${URL_PREFIX}/upload`,
        form: { action: 'delete', id },
        json: true,
      },
      (error, response, body) =>
        error ? reject(error) : resolve({ response, body }),
    ),
  );
};

/**
 * Uploads an image.
 * @param {*} jar
 * @param {import('fs').ReadStream} dataStream - e.g. fs.createReadStream(__dirname + '/attachment1.jpg')
 * @returns {{ mime: string, path: string, thumbs: Record<string, string> }} - e.g. { mime: 'image/jpeg', path: 'upload_data/aea7b2adefac48afaaa465c00_180x', thumbs: { '180x': 'upload_data/e645c9f60b93ddbecde73bc00_180x' } }
 */
exports.uploadImage = async function (jar, dataStream) {
  const formData = { postImg: dataStream };
  const url = `${URL_PREFIX}/upload`;
  const res = await util.promisify((options, callback) =>
    fetchRequest('POST', options, callback),
  )({ url, formData, jar });
  return JSON.parse(res.body).postImg;
};
