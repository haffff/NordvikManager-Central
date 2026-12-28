'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { cleanImage, ImageFileError } = require('../services/content/imageFile');
const { prepareImage } = require('../services/content/images');

// What gets stored of an uploaded image: the same picture, nothing about who made it where.

const SECRET = 'secret-camera-name';
const noise = () => {
  const width = 90; const height = 40;
  const data = Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => (i * 7919) % 251));
  return sharp(data, { raw: { width, height, channels: 3 } });
};
const withExif = (orientation) => noise().keepIccProfile().withIccProfile('p3')
  .withExif({ IFD0: { Make: SECRET, ...(orientation ? { Orientation: String(orientation) } : {}) } })
  .withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><a>${SECRET}</a></x:xmpmeta>`);
const pixels = (data) => sharp(data).raw().toBuffer();

for (const format of ['png', 'jpeg', 'webp']) {
  test(`${format}: metadata goes, the picture and its colours stay`, async () => {
    const original = await withExif().toFormat(format).toBuffer();
    assert.ok(original.includes(SECRET), 'the test image carries metadata');
    const { type, data } = cleanImage(original);
    assert.equal(type, format);
    assert.ok(!data.includes(SECRET));
    const info = await sharp(data).metadata();
    assert.equal(info.exif, undefined);
    assert.equal(info.xmp, undefined);
    assert.ok(info.icc, 'the colour profile stays');
    assert.deepEqual(await pixels(data), await pixels(original));
    assert.deepEqual(cleanImage(data).data, data, 'cleaning a clean file changes nothing');
  });

  test(`${format}: a file that ends early is refused`, async () => {
    const original = await noise().toFormat(format).toBuffer();
    assert.throws(() => cleanImage(original.subarray(0, original.length - 40)), ImageFileError);
  });

  test(`${format}: what's hidden behind the picture is dropped`, async () => {
    const original = await noise().toFormat(format).toBuffer();
    assert.ok(!cleanImage(Buffer.concat([original, Buffer.from(SECRET)])).data.includes(SECRET));
  });
}

test('progressive and restart-marker JPEGs, and PNGs and WebPs with transparency, keep their picture', async () => {
  const clear = noise().ensureAlpha(0.5);
  for (const file of [
    await noise().jpeg({ progressive: true }).toBuffer(),
    await noise().jpeg({ mozjpeg: true }).toBuffer(),
    await clear.clone().png({ palette: true }).toBuffer(),
    await clear.clone().webp().toBuffer(),
    await clear.clone().webp({ lossless: true }).toBuffer(),
  ]) assert.deepEqual(await pixels(cleanImage(file).data), await pixels(file));
});

test("a rotated photo keeps its rotation, and its size is the one it's seen at", async () => {
  const photo = await withExif().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Make: SECRET } }).jpeg().toBuffer();
  assert.equal((await sharp(photo).metadata()).orientation, 6);
  const image = await prepareImage(photo);
  assert.ok(!image.data.includes(SECRET));
  assert.equal((await sharp(image.data).metadata()).orientation, 6);
  assert.deepEqual([image.width, image.height], [40, 90]);
  const thumbnail = await sharp(image.thumbnail).metadata();
  assert.deepEqual([thumbnail.width, thumbnail.height], [40, 90]);
});

test('only still PNG, JPEG and WebP images are taken, whatever the file says it is', async () => {
  const frames = { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } };
  const twoFrames = Buffer.from(Array.from({ length: 8 * 16 * 3 }, (_, i) => (i < 192 ? 0 : 255)));
  const animated = await sharp(twoFrames, frames).webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.throws(() => cleanImage(animated), /Animated/);
  for (const other of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('<html></html>'),
    await noise().gif().toBuffer(), await noise().tiff().toBuffer(), Buffer.alloc(0)]) {
    assert.throws(() => cleanImage(other), /Only PNG, JPEG and WebP/);
  }
});

test('an image of more than 80 megapixels is refused from its header', async () => {
  const png = await noise().png().toBuffer();
  png.writeUInt32BE(20000, 16);
  png.writeUInt32BE(20000, 20);
  await assert.rejects(prepareImage(png), ImageFileError);
  const huge = await sharp({ create: { width: 9000, height: 9000, channels: 3, background: '#123' } }).png().toBuffer();
  await assert.rejects(prepareImage(huge), /9000 x 9000: at most 80 megapixels/);
});

test('a file with the right structure but a damaged picture is refused', async () => {
  const png = await noise().png().toBuffer();
  const at = png.indexOf('IDAT') + 10;
  png.fill(0xaa, at, at + 200);
  await assert.rejects(prepareImage(png), /damaged/);
});
