// Usage:
// $ ALGOLIA_APP_ID="XXXXX" ALGOLIA_API_KEY="YYYYY" npx jest test/3rd-party/algoliasearch.test.js

const { randomUUID } = require('node:crypto');
const util = require('node:util');
const algoliasearch = require('algoliasearch');

const CLEANUP_TIMEOUT = 45 * 1000; // override jest timeout, to leave algolia enough time to apply requested changes

const DUMMY_POST = {
  _id: 'xyz',
  name: 'a post',
};

// CI runs share the same Algolia application => each run uses its own indexes,
// so they don't read nor delete each other's documents.
const TEST_PREFIX = 'openwhyd-test-';
const INDEX_PREFIX = `${TEST_PREFIX}${randomUUID()}-`;
const ONE_DAY = 24 * 60 * 60 * 1000;

/** Delete the indexes of this run, and the ones left by runs that were interrupted. */
async function deleteTestIndexes() {
  const client = algoliasearch(
    process.env.ALGOLIA_APP_ID,
    process.env.ALGOLIA_API_KEY,
  );
  const { items } = await client.listIndices();
  const toDelete = items.filter(
    ({ name, updatedAt }) =>
      name.startsWith(INDEX_PREFIX) ||
      (name.startsWith(TEST_PREFIX) &&
        Date.now() - new Date(updatedAt).getTime() > ONE_DAY),
  );
  await Promise.all(
    toDelete.map(({ name }) => client.initIndex(name).delete().wait()),
  );
}

describe('Algolia search wrapper', () => {
  let searchModel;

  const cleanUp = async () => {
    await util.promisify(searchModel.deleteAllDocs)('post');
    await util.promisify(searchModel.deleteAllDocs)('playlist');
    await util.promisify(searchModel.deleteAllDocs)('user');
  };

  // init with provided credentials + clean up
  beforeAll(async function () {
    expect(process.env).toHaveProperty('ALGOLIA_APP_ID');
    expect(process.env).toHaveProperty('ALGOLIA_API_KEY');
    process.env.ALGOLIA_INDEX_PREFIX = INDEX_PREFIX;
    searchModel = require('../../app/models/searchAlgolia.js');
    await cleanUp();
  }, CLEANUP_TIMEOUT);

  afterAll(deleteTestIndexes, CLEANUP_TIMEOUT);

  it('should fail to delete unknown type of documents', async () => {
    const promise = util.promisify(searchModel.deleteAllDocs)('whatever');
    await expect(promise).rejects.toThrow('invalid type');
  });

  it('should fail to index a post if name is missing', async () => {
    const promise = util.promisify(searchModel.indexTyped)('post', {
      _id: 'xyz',
    });
    await expect(promise).rejects.toThrow('indexTyped: missing parameters');
  });

  it('should count number of documents per index', async () => {
    const count = await new Promise((resolve) =>
      searchModel.countDocs('post', resolve),
    );
    await expect(count).toBe(0);
  });

  it('should hit an indexed post, when searching posts', async () => {
    const post = DUMMY_POST;
    const result = await util.promisify(searchModel.indexTyped)('post', post);
    expect(result).toMatchObject({ items: [post] });

    const posts = await new Promise((resolve) =>
      searchModel.query({ _type: 'post', q: '' }, resolve),
    );
    expect(posts).toMatchObject({ hits: [post] });
  });

  it('should hit an indexed post, when searching all types of documents', async () => {
    const post = DUMMY_POST;
    const result = await util.promisify(searchModel.indexTyped)('post', post);
    expect(result).toMatchObject({ items: [post] });

    const posts = await new Promise((resolve) =>
      searchModel.query({ q: '' }, resolve),
    );
    expect(posts).toMatchObject({ hits: [post] });
  });

  it(
    'should delete all the documents of a user, and only these',
    async () => {
      const [leaver, other] = [
        'aaaaaaaaaaaaaaaaaaaaaaa1',
        'aaaaaaaaaaaaaaaaaaaaaaa2',
      ];
      const index = util.promisify(searchModel.indexTyped);
      for (const uId of [leaver, other]) {
        await index('user', { _id: uId, name: uId });
        await index('post', { _id: `post-${uId}`, name: 'a track', uId });
        await index('playlist', { _id: `${uId}_0`, name: 'a playlist' });
      }

      await util.promisify(searchModel.deleteUserDocs)(leaver, [0]);

      const listIds = async (_type) => {
        const { hits } = await new Promise((resolve) =>
          searchModel.query({ _type, q: '' }, resolve),
        );
        return hits.map(({ _id }) => _id);
      };
      expect(await listIds('user')).toEqual([other]);
      expect(await listIds('playlist')).toEqual([`${other}_0`]);
      const posts = await listIds('post');
      expect(posts).toContain(`post-${other}`);
      expect(posts).not.toContain(`post-${leaver}`);
    },
    CLEANUP_TIMEOUT,
  );
});
