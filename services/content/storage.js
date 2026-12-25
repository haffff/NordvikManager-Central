'use strict';

const crypto = require('crypto');
const { createLocalStorage } = require('./localStorage');

/** Where content files are kept, as config.content says (CONTENT_STORAGE). */
function createStorage({ storage, dir, s3 }) {
  if (storage !== 's3') return createLocalStorage(dir);
  return require('./s3Storage').createS3Storage(s3);
}

/** Stores, reads, lists and removes a small file, and tries its link; throws with what doesn't work. */
async function checkStorage(storage) {
  const key = `${crypto.randomUUID()}.json`;
  const data = Buffer.from('{"check":true}');
  const step = async (name, work) => {
    try { return await work(); } catch (error) { throw new Error(`${name}: ${error.reason ?? error.message}`, { cause: error }); }
  };
  await step('storing a file', () => storage.put(key, data));
  try {
    await step('reading it', async () => {
      const chunks = [];
      for await (const chunk of (await storage.read(key))?.stream ?? []) chunks.push(chunk);
      if (!Buffer.concat(chunks).equals(data)) throw new Error("it isn't what was stored");
    });
    await step('listing the files', async () => {
      if (!(await storage.list()).some((file) => file.key === key)) throw new Error("the new file isn't listed");
    });
    const link = await storage.link?.(key);
    if (link) {
      await step('downloading it with a signed link', async () => {
        const res = await fetch(link);
        if (!Buffer.from(await res.arrayBuffer()).equals(data)) throw new Error(`the answer was ${res.status}`);
      });
    }
    if (storage.openAddress) {
      await step('making sure the bucket is private', async () => {
        const res = await fetch(storage.openAddress(key));
        await res.body?.cancel();
        if (res.ok) throw new Error('anyone can download the files without a link. Turn off public access to the bucket');
      });
    }
  } finally {
    await step('removing it', () => storage.remove(key));
  }
}

module.exports = { createStorage, checkStorage };

// npm run check:storage: whether the storage in .env works.
if (require.main === module) {
  const { content } = require('../../config/config');
  const where = content.storage === 's3' ? `the bucket "${content.s3.bucket}" at ${content.s3.endpoint}` : content.dir;
  checkStorage(createStorage(content)).then(
    () => console.log(`The storage for shared content works: ${where}.`),
    (error) => {
      console.error(`The storage for shared content doesn't work (${where}). Failed at ${error.message}.`);
      process.exitCode = 1;
    },
  );
}
