//@ts-check

/** Deletes a user account and all the data attached to it. */

const { ObjectId } = require('mongodb');
const { getOwnedDocsQueries } = require('./exportUserData.js');

const BATCH_SIZE = 500;

// cf _id of notifications about a post, in app/models/notif.js
const POST_NOTIF_SUFFIXES = ['/loves', '/reposts', '/comments', '/replies'];

class UserNotFoundError extends Error {
  constructor() {
    super('user not found');
  }
}

exports.UserNotFoundError = UserNotFoundError;

/**
 * @typedef {object} Dependencies
 * @property {Record<string, import('mongodb').Collection<any>>} collections
 * @property {(userId: string, playlistIds: (string | number)[]) => Promise<void>} deleteFromSearchIndex
 * @property {(userId: string, imagePaths: string[]) => Promise<void>} deleteImages
 * @property {() => void} clearNotifsCache
 * @property {(userId: string) => Promise<void>} [deleteAuthUser] - must reject if the user could not be deleted from the identity provider
 */

/**
 * Lists the images of the user's profile that no other user refers to.
 * @param {import('mongodb').Collection<any>} userCollection
 * @param {any} user
 */
async function getOwnedProfileImages(userCollection, user) {
  const paths = [];
  for (const field of ['img', 'cvrImg']) {
    const path = user[field];
    if (typeof path !== 'string') continue;
    const otherUser = await userCollection.findOne(
      { _id: { $ne: user._id }, [field]: path },
      { projection: { _id: 1 } },
    );
    if (!otherUser) paths.push(path);
  }
  return paths;
}

/**
 * Likes (and reposts) of a post are grouped in a single notification, with their
 * number (`n`), the list of users, and the last one (`uIdLast`).
 * => update these fields instead of deleting the likes of other users.
 * @param {import('mongodb').Collection<any>} notifCollection
 * @param {string} uId - id of the user to remove
 */
async function removeFromGroupedNotifs(notifCollection, uId) {
  const ids = [uId, new ObjectId(uId)];
  const query = {
    $or: ['lov', 'reposters', 'uIdLast'].map((field) => ({
      [field]: { $in: ids },
    })),
  };
  const notifs = await notifCollection
    .find(query)
    .project({ _id: 1 })
    .toArray();
  for (const { _id } of notifs) {
    let notif;
    // other users can like the post in the meantime => only write if the
    // notification has not changed since it was read, otherwise read it again
    while ((notif = await notifCollection.findOne({ _id, ...query }))) {
      const field = notif.lov ? 'lov' : 'reposters';
      const users = notif[field] ?? [];
      const others = users.filter((id) => String(id) !== uId);
      const n = notif.n - (users.length - others.length);
      const unchanged = {
        _id,
        [field]: notif[field] ?? null,
        n: notif.n ?? null,
      };
      if (others.length === 0 || n < 1)
        await notifCollection.deleteOne(unchanged);
      else
        await notifCollection.updateOne(unchanged, {
          $set: { [field]: others, n, uIdLast: others.at(-1) },
        });
    }
  }
}

/**
 * @template T
 * @param {T[]} items
 */
function* inBatches(items) {
  for (let i = 0; i < items.length; i += BATCH_SIZE)
    yield items.slice(i, i + BATCH_SIZE);
}

/**
 * Updates the number of reposts of the tracks that the user has reposted.
 * It's computed from the reposts of other users instead of being decremented,
 * so that running it several times gives the same result.
 * @param {import('mongodb').Collection<any>} postCollection
 * @param {string} uId
 */
async function excludeFromRepostCounts(postCollection, uId) {
  const pIds = await postCollection.distinct('repost.pId', {
    uId,
    'repost.uId': { $ne: uId },
  });
  for (const batch of inBatches(pIds)) {
    const counts = await postCollection
      .aggregate([
        { $match: { 'repost.pId': { $in: batch }, uId: { $ne: uId } } },
        // authors who re-posted their own track are not counted, cf post.rePost()
        {
          $project: {
            pId: '$repost.pId',
            other: { $ne: ['$uId', '$repost.uId'] },
          },
        },
        { $match: { other: true } },
        { $group: { _id: '$pId', count: { $sum: 1 } } },
      ])
      .toArray();
    const countByPostId = new Map(
      counts.map(({ _id, count }) => [String(_id), count]),
    );
    const updates = batch
      .map(String)
      .filter((pId) => ObjectId.isValid(pId))
      .map((pId) => ({
        updateOne: {
          filter: { _id: new ObjectId(pId) },
          update: { $set: { nbR: countByPostId.get(pId) ?? 0 } },
        },
      }));
    if (updates.length) await postCollection.bulkWrite(updates);
  }
}

/**
 * Deletes the notifications that link to the tracks, playlists or profile of the user.
 * @param {Dependencies["collections"]} collections
 * @param {string} uId
 */
async function deleteNotifsAboutUser(collections, uId) {
  await collections.notif.deleteMany({
    $or: [
      { _id: `/u/${uId}` },
      { img: `/img/u/${uId}` },
      { href: new RegExp(`^/u/${uId}(/|$)`) },
    ],
  });
  const pIds = (await collections.post.distinct('_id', { uId })).map(String);
  for (const batch of inBatches(pIds))
    await collections.notif.deleteMany({
      $or: [
        {
          _id: {
            $in: batch.flatMap((pId) =>
              POST_NOTIF_SUFFIXES.map((suffix) => `${pId}${suffix}`),
            ),
          },
        },
        { href: { $in: batch.map((pId) => `/c/${pId}`) } },
      ],
    });
}

/** @param {Dependencies} dependencies */
exports.makeDeleteUserAccount =
  ({
    collections,
    deleteFromSearchIndex,
    deleteImages,
    clearNotifsCache,
    deleteAuthUser,
  }) =>
  /**
   * If a step fails, the user document is still there => deletion can be retried.
   * @param {string} uId
   * @throws {UserNotFoundError}
   */
  async (uId) => {
    const _id = new ObjectId(uId);
    const user = await collections.user.findOne({ _id });
    if (!user) throw new UserNotFoundError();

    const ownedDocs = getOwnedDocsQueries(uId);
    const likedPosts = { lov: uId };
    /** @type {(field: string) => any} */
    const pullUser = (field) => ({ $pull: { [field]: uId } });
    const repostsByOthers = { 'repost.uId': uId, uId: { $ne: uId } };

    // 1. identity provider, before deleting any data: if it fails, nothing is lost.
    // (if that account was left behind, logging in would re-create the profile)
    await deleteAuthUser?.(uId);

    // 2. references to the user and their tracks, from the data of other users.
    // (before deleting the tracks, because they are needed again when retrying)
    await excludeFromRepostCounts(collections.post, uId);
    await collections.post.updateMany(likedPosts, pullUser('lov'));
    await collections.post.updateMany(repostsByOthers, {
      $unset: { repost: 1 },
    });
    await deleteNotifsAboutUser(collections, uId);
    await removeFromGroupedNotifs(collections.notif, uId);

    // 3. notifications received by the user
    await collections.notif.updateMany({ uId }, pullUser('uId'));
    await collections.notif.deleteMany({ uId: { $size: 0 } });
    clearNotifsCache();

    // 4. data owned by the user
    const deleteOwnedDocs = async () => {
      for (const [col, query] of Object.entries(ownedDocs))
        await collections[col].deleteMany(query);
    };
    await deleteOwnedDocs();
    if (user.email) {
      // these collections contain normalized email addresses, cf app/models/email.js
      const emails = [user.email, user.email.trim().toLowerCase()];
      await collections.email.deleteMany({ _id: { $in: emails } });
      await collections.invite.deleteMany({ email: { $in: emails } });
    }

    // 5. search index and files
    await deleteFromSearchIndex(
      uId,
      (user.pl ?? []).map((playlist) => playlist.id),
    );
    await deleteImages(
      uId,
      await getOwnedProfileImages(collections.user, user),
    );

    // 6. the user document, after all the other data, so that a failed deletion can be retried
    await collections.user.deleteOne({ _id });

    // 7. from now on, the user's sessions are rejected => delete what they may
    // have added from another tab or device while their data was being deleted
    await deleteOwnedDocs();
  };
