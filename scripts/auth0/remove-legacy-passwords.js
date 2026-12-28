// @ts-check

// Removes legacy password hashes (unsalted md5) from our database, for users who exist on Auth0.
// Hashes of other users are kept, as they are needed to import these users to Auth0.
//
// Usage, on the production server:
// 1. Export users from https://manage.auth0.com (User Management > Users > Import / Export),
//    in JSON format and with the "user_id" field at least => auth0-users.json.gz
// 2. Back up the "user" collection, using mongodump.
// 3. $ docker compose cp auth0-users.json.gz web:/tmp/
// 4. $ docker compose exec web node scripts/auth0/remove-legacy-passwords.js /tmp/auth0-users.json.gz
//    => only displays the number of hashes to be removed
// 5. Run it again, with `--apply` at the end => removes them
// 6. Once logins are verified, delete the backup and the export: they contain personal data.
//
// Requires the same MONGODB_* env vars as the web app.

const fs = require('node:fs');
const zlib = require('node:zlib');
const { MongoClient } = require('mongodb');

const AUTH0_PREFIX = 'auth0|'; // users from our database connection, i.e. who have a password on Auth0
const BATCH_SIZE = 1000;

/**
 * @param {string} filePath - JSON export from Auth0 (one user per line), gzipped or not
 * @returns {Set<string>} ids of users, as stored in our database
 */
function readAuth0UserIds(filePath) {
  const file = fs.readFileSync(filePath);
  const content = filePath.endsWith('.gz') ? zlib.gunzipSync(file) : file;
  const userIds = new Set();
  for (const line of content.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    const { user_id: userId } = JSON.parse(line);
    if (typeof userId !== 'string')
      throw new Error('user_id is missing from the export');
    if (userId.startsWith(AUTH0_PREFIX))
      userIds.add(userId.slice(AUTH0_PREFIX.length));
  }
  if (userIds.size === 0) throw new Error('no users found in the export');
  return userIds;
}

/**
 * @param {object} params
 * @param {import('mongodb').Collection<any>} params.userCollection
 * @param {Set<string>} params.auth0UserIds
 * @param {boolean} params.apply - if false, nothing is changed in the database
 */
async function removeLegacyPasswords({ userCollection, auth0UserIds, apply }) {
  const toRemove = [];
  const toKeep = [];
  const users = userCollection
    .find({ pwd: { $exists: true } })
    .project({ _id: 1 });
  for await (const { _id } of users)
    (auth0UserIds.has(`${_id}`) ? toRemove : toKeep).push(_id);

  let removed = 0;
  if (apply)
    for (let i = 0; i < toRemove.length; i += BATCH_SIZE) {
      const { modifiedCount } = await userCollection.updateMany(
        { _id: { $in: toRemove.slice(i, i + BATCH_SIZE) } },
        { $unset: { pwd: 1 } },
      );
      removed += modifiedCount;
    }
  return { toRemove, toKeep, removed };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const [filePath] = args.filter((arg) => arg !== '--apply');
  if (!filePath)
    throw new Error(
      'usage: remove-legacy-passwords.js <export file> [--apply]',
    );

  const {
    MONGODB_HOST = 'localhost',
    MONGODB_PORT = '27017',
    MONGODB_DATABASE,
    MONGODB_USER,
    MONGODB_PASS,
  } = process.env;
  if (!MONGODB_DATABASE) throw new Error('missing env var: MONGODB_DATABASE');

  const auth0UserIds = readAuth0UserIds(filePath);
  console.log(`${auth0UserIds.size} users found in the export from Auth0`);

  const auth =
    MONGODB_USER && MONGODB_PASS
      ? `${encodeURIComponent(MONGODB_USER)}:${encodeURIComponent(MONGODB_PASS)}@`
      : '';
  const client = new MongoClient(
    `mongodb://${auth}${MONGODB_HOST}:${MONGODB_PORT}/${MONGODB_DATABASE}`,
  );
  try {
    await client.connect();
    const userCollection = client.db(MONGODB_DATABASE).collection('user');
    const { toRemove, toKeep, removed } = await removeLegacyPasswords({
      userCollection,
      auth0UserIds,
      apply,
    });
    console.log(
      `${toRemove.length} password hashes of users who exist on Auth0`,
    );
    console.log(
      `${toKeep.length} password hashes to keep: users not found on Auth0, e.g. ${toKeep.slice(0, 10).join(', ') || 'none'}`,
    );
    console.log(
      apply
        ? `${removed} password hashes were removed`
        : 'nothing was changed. To remove these hashes, add --apply',
    );
  } finally {
    await client.close();
  }
}

module.exports = { readAuth0UserIds, removeLegacyPasswords };

if (require.main === module)
  main().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  });
