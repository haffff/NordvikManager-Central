'use strict';

const fsp = require('fs/promises');
const path = require('path');

// Content files in a folder of this server. s3Storage.js offers the same:
//   put(key, buffer)   stores a file, whole or not at all
//   read(key)          { stream, size }, or null when it isn't there
//   remove(key)        fine when it isn't there
//   list()             [{ key, partial, modifiedAt (ms) }]; partial: left by a put cut short
//   removePartial(key) removes such a leftover
//   link(key)          only S3: an address to download the file at, or null
// Keys are made by contentService, never from what a user typed.

const KEY = /^[0-9a-f-]{36}(\.thumb)?\.(png|jpeg|webp|json)$/;

function createLocalStorage(folder) {
  const fileOf = (key) => {
    if (!KEY.test(key)) throw new Error(`Not a content key: ${key}`);
    return path.join(folder, key);
  };
  const missing = (error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  };

  return {
    async put(key, buffer) {
      const file = fileOf(key);
      await fsp.mkdir(folder, { recursive: true });
      await fsp.writeFile(`${file}.part`, buffer);
      await fsp.rename(`${file}.part`, file);
    },
    async read(key) {
      const handle = await fsp.open(fileOf(key)).catch(missing);
      if (!handle) return null;
      const { size } = await handle.stat();
      return { stream: handle.createReadStream(), size };
    },
    async remove(key) {
      await fsp.unlink(fileOf(key)).catch(missing);
    },
    // Only files of ours (an interrupted .part too): whatever else is in the folder stays.
    async list() {
      const names = (await fsp.readdir(folder).catch(missing)) ?? [];
      const found = [];
      for (const name of names) {
        const key = name.replace(/\.part$/, '');
        if (!KEY.test(key)) continue;
        const stat = await fsp.stat(path.join(folder, name)).catch(missing);
        if (stat) found.push({ key, partial: name !== key, modifiedAt: stat.mtimeMs });
      }
      return found;
    },
    async removePartial(key) {
      await fsp.unlink(`${fileOf(key)}.part`).catch(missing);
    },
  };
}

module.exports = { createLocalStorage, KEY };
