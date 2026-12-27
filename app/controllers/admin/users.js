/**
 * user management console
 * @author adrienjoly, whyd
 **/

const snip = require('../../snip.js');
const { toObjectIdOrNull } = require('../../models/mongodb.js');
const userModel = require('../../models/user.js');
const AdminLists = require('../../templates/adminLists.js').AdminLists;

// ACTION HANDLERS

/** @typedef {{auth?: import('../../lib/my-http-wrapper/http/AuthFeatures.js').AuthFeatures}} Features */

/** @type {Record<string, (params: any, cb: (any) => void, features: Features) => void>} */
const handlers = {
  rename: function (p, cb, features) {
    if (p._id && p.name)
      userModel.renameUser(features, p._id, p.name, function (result) {
        result = result || {};
        if (result.error) console.trace('user rename error:', result.error);
        else result.message = 'The user name has been set to ' + p.name;
        cb(result);
      });
    else cb({ error: 'missing arguments' });
  },
  delete: function (p, cb, features) {
    const id = p._id && p._id.join ? p._id[0] : p._id;
    if (id) {
      console.log('delete user ', id);
      userModel.delete(features, { _id: id }, function (res) {
        res = res || {};
        res.json = JSON.parse(JSON.stringify(res));
        cb(res);
      });
    } else cb({ error: 'missing arguments' });
  },
};

// SEARCH

const MAX_USERS = 600;

/**
 * @param {unknown} q - id, email address or handle of a user. Other types than string are ignored, to prevent NoSQL injection.
 * @returns {string} empty string => no filter
 */
const cleanSearchQuery = (q) => (typeof q === 'string' ? q.trim() : '');

// some emails are stored with uppercase characters
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };

/** @param {string} q */
function makeUserCriteria(q) {
  if (!q) return {};
  const criteria = [{ email: q }, { handle: q }];
  // 24 characters => 12-character strings are valid ObjectIds too, but can be handles
  const _id = q.length === 24 ? toObjectIdOrNull(q) : null;
  return { $or: _id ? [{ _id }, ...criteria] : criteria };
}

// ADMIN CONSOLE TEMPLATES

async function renderItem(item) {
  let date = item.date || item._id.getTimestamp();
  date =
    date.getDate() + '/' + (date.getMonth() + 1) + '/' + date.getFullYear();
  return {
    id: item.id || item._id,
    name: item.name,
    nameSuffix: item.handle ? ' (' + snip.htmlEntities(item.handle) + ')' : '',
    href: '/u/' + (item.id || item._id),
    info: [
      /*"Email: " +*/ snip.htmlEntities(item.email),
      //	(item.handle ? "handle: " + item.handle : null),
      `Registered on ${date} - <a href="/admin/users?action=export&_id=${item._id}">export (JSON)</a>`,
      (item.iBy
        ? 'invited by ' +
          snip.htmlEntities(
            (await userModel.fetchUserNameById(item.iBy)) || 'unknown',
          )
        : '') +
        (item.iPo ? ' from <a href="/c/' + item.iPo + '">post</a>' : '') +
        (item.iPg ? ' from <a href="' + item.iPg + '">page</a>' : '') +
        (item.iRf ? ' via <a href="' + item.iRf + '">referrer</a>' : ''),
    ],
  };
}

const renderSearchForm = (q) =>
  [
    '<form method="get" action="/admin/users">',
    `<input type="search" name="q" value="${snip.htmlEntities(q)}" placeholder="id, email or handle" autocapitalize="off" />`,
    '<input type="submit" value="search" />',
    q ? '<a href="/admin/users">show latest users</a>' : '',
    '</form>',
  ].join('\n');

/**
 * @param {any[]} items
 * @param {string} q
 */
async function renderTemplate(items, q) {
  const users = [];
  for (const i in items) users.push(await renderItem(items[i]));

  const console = new AdminLists();
  console.addHtml(renderSearchForm(q));
  console.addWideList(
    users,
    q ? `Users found: ${users.length}` : `Latest ${MAX_USERS} users`,
    users.length ? ['rename', 'delete'] : null,
    {},
  );

  // the handler will be called AFTER the confirmation dialog
  console.addScript(
    [
      '$("input[value=rename]").click(function(e){',
      '	e.preventDefault();',
      '	var _id = getSelectedCheckbox(document.querySelector(".wideList form")._id).shift();', // take the first selected item
      '	var oldName = $("input[value="+_id+"]").parent().find(".itemName").text().trim();',
      '	if (!oldName)',
      '		return alert("You must check a user first, then click on rename.");',
      '	var newName = prompt("Enter the new name for this user", oldName);',
      '	if (newName && confirm("Please confirm that " + oldName + " will be renamed to " + newName))',
      '		window.location.href="?action=rename&_id="+_id+"&name="+encodeURIComponent(newName);',
      '	else',
      '		alert("aborted rename request");',
      '	return false;',
      '});',
    ].join('\n'),
  );

  return console.renderPage({
    title: 'whyd user management console',
    refreshQuery: q && `q=${encodeURIComponent(q)}&`, // keep the search results when refreshing
  });
}

// MAIN CONTROLLER / REQUEST HANDLING CODE

exports.handleRequest = async function (
  request,
  reqParams,
  response,
  features,
) {
  request.logToConsole('admin/users.controller', reqParams);

  // make sure an admin is logged, or return an error page
  const user = await request.checkAdmin(response);
  if (!user) return;

  function renderResult(result) {
    result = result || {};
    if (result.json) {
      response.renderJSON(result.json);
      return;
    }
    const html =
      result.html ||
      (result.error
        ? '<h1>error</h1><p>' + result.error + '</p>'
        : '<h1>success</h1><p>' + result.message + '</p>') +
        'Go <a href="/admin/users">back to user management console</a>';
    response.legacyRender(html, null, { 'content-type': 'text/html' });
  }

  reqParams = reqParams || {};

  if (reqParams.action === 'export') {
    await userModel.renderDataExport(response, reqParams._id);
    return;
  }

  const handler = reqParams.action && handlers[reqParams.action];

  if (handler === handlers.delete && request.method.toLowerCase() !== 'post') {
    console.warn(
      `[admin.users] rejected user deletion: not a POST request, admin uId: ${user.id}`,
    );
    response.badRequest('User deletion requires a POST request');
  } else if (handler) handler(reqParams, renderResult, features);
  else {
    const q = cleanSearchQuery(reqParams.q);
    const users = await userModel.fetchMulti(makeUserCriteria(q), {
      sort: [['_id', 'desc']],
      limit: MAX_USERS,
      ...(q && { collation: CASE_INSENSITIVE }),
    });
    renderResult({ html: await renderTemplate(users, q) });
  }
};

/** @param {Features} features */
exports.controller = async function (request, getParams, response, features) {
  //request.logToConsole("admin/users.controller", request.method);
  if (request.method.toLowerCase() === 'post') {
    //var form = new formidable.IncomingForm();
    //form.parse(request, function(err, postParams) {
    //	if (err) console.log(err);
    await exports.handleRequest(
      request,
      request.body /*postParams*/,
      response,
      features,
    );
    //});
  } else await exports.handleRequest(request, getParams, response, features);
};
