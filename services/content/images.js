'use strict';

const { cleanImage, ImageFileError } = require('./imageFile');

// An uploaded image made ready to store: checked, without metadata, and with its thumbnail.
// Making the thumbnail reads the whole picture, so a damaged file fails here. It is read in
// strips: some 100 MB for a map of 8192 x 8192.

const MAX_PIXELS = 80_000_000;
const THUMBNAIL_SIDE = 480;

/** sharp has a native part, which a host may not run: Central then works, without uploads. */
function loadSharp() {
  const sharp = require('sharp');
  sharp.concurrency(1);
  sharp.cache(false);
  return sharp;
}

/** Null when images can be processed here, else why not. */
async function imagesProblem() {
  try {
    await loadSharp()({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).webp().toBuffer();
    return null;
  } catch (error) {
    return error.message.split('\n')[0];
  }
}

let last = Promise.resolve();
/** One picture at a time, however many are uploaded, so together they can't use up the memory. */
function inTurn(work) {
  const result = last.then(work);
  last = result.catch(() => {});
  return result;
}

/** { type, data, thumbnail, width, height }. Throws ImageFileError when it can't be shared. */
function prepareImage(upload) {
  const { type, data } = cleanImage(upload);
  return inTurn(async () => {
    const sharp = loadSharp();
    try {
      const info = await sharp(data, { limitInputPixels: false }).metadata();
      if (info.width * info.height > MAX_PIXELS) {
        throw new ImageFileError(`The image is ${info.width} x ${info.height}: at most ${MAX_PIXELS / 1e6} megapixels can be shared.`);
      }
      const thumbnail = await sharp(data, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
        .autoOrient()
        .resize(THUMBNAIL_SIDE, THUMBNAIL_SIDE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const { width, height } = info.autoOrient ?? info;
      return { type, data, thumbnail, width, height };
    } catch (error) {
      if (error instanceof ImageFileError) throw error;
      throw new ImageFileError('The image could not be read. It may be damaged.');
    }
  });
}

module.exports = { prepareImage, imagesProblem, MAX_PIXELS };

// npm run check:images: whether this host can do it, with a map of 8192 x 8192.
if (require.main === module) {
  (async () => {
    const problem = await imagesProblem();
    if (problem) throw new Error(problem);
    const map = await loadSharp()({ create: { width: 8192, height: 8192, channels: 3, background: '#556b2f' } }).jpeg().toBuffer();
    const start = Date.now();
    await prepareImage(map);
    console.log(`Images work here: a thumbnail of an 8192 x 8192 map took ${Date.now() - start} ms.`);
  })().catch((error) => {
    console.error(`Images don't work here, so content uploads won't either: ${error.message}`);
    process.exitCode = 1;
  });
}
