//@ts-check

/** Deletes a user account and all the data attached to it. */

const { ObjectId } = require('mongodb');
const { getOwnedDocsQueries } = require('./exportUserData.js');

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
  const notifs = await notifCollection
    .find({
      $or: ['lov', 'reposters', 'uIdLast'].map((field) => ({
        [field]: { $in: ids },
      })),
    })
    .toArray();
  for (const { _id, n, ...notif } of notifs) {
    const field = notif.lov ? 'lov' : 'reposters';
    const users = notif[field] ?? [];
    const others = users.filter((id) => String(id) !== uId);
    const newCount = n - (users.length - others.length);
    if (others.length === 0 || newCount < 1)
      await notifCollection.deleteOne({ _id });
    else
      await notifCollection.updateOne(
        { _id },
        { $set: { [field]: others, n: newCount, uIdLast: others.at(-1) } },
      );
  }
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

    // 2. data owned by the user
    const repostedPostIds = await collections.post
      .find({ uId, 'repost.uId': { $exists: true, $ne: uId } })
      .project({ 'repost.pId': 1 })
      .map((post) => String(post.repost.pId))
      .toArray();
    for (const [col, query] of Object.entries(ownedDocs))
      await collections[col].deleteMany(query);
    if (user.email) await collections.email.deleteOne({ _id: user.email });

    // 3. references to the user, from the data of other users
    const decrements = repostedPostIds.filter(ObjectId.isValid).map((pId) => ({
      updateOne: {
        filter: { _id: new ObjectId(pId) },
        update: { $inc: { nbR: -1 } },
      },
    }));
    if (decrements.length) await collections.post.bulkWrite(decrements);
    await collections.post.updateMany(likedPosts, pullUser('lov'));
    await collections.post.updateMany(repostsByOthers, {
      $unset: { repost: 1 },
    });

    // 4. notifications: emitted by the user, then received by the user
    await collections.notif.deleteMany({
      $or: [{ _id: `/u/${uId}` }, { img: `/img/u/${uId}` }],
    });
    await removeFromGroupedNotifs(collections.notif, uId);
    await collections.notif.updateMany({ uId }, pullUser('uId'));
    await collections.notif.deleteMany({ uId: { $size: 0 } });
    clearNotifsCache();

    // 5. search index and files
    await deleteFromSearchIndex(
      uId,
      (user.pl ?? []).map((playlist) => playlist.id),
    );
    await deleteImages(
      uId,
      await getOwnedProfileImages(collections.user, user),
    );

    // 6. the user document comes last, so that a failed deletion can be retried
    await collections.user.deleteOne({ _id });
  };
