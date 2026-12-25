'use strict';

// What an image file really is, told from its bytes, and the file without its metadata
// (EXIF with GPS and camera, XMP, comments, embedded previews, anything after the picture).
// It works on the file's structure and never decodes the picture, so its quality stays and
// a big map costs no memory (re-encoding one of 8192 x 8192 takes some 900 MB).
//
// Kept: what the picture needs to look right (colour profile, transparency, a JPEG's rotation).

class ImageFileError extends Error {}

const BROKEN = 'The file is damaged or not a complete image.';
const ANIMATED = "Animated images aren't supported. Use a still picture.";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 'png', 'jpeg', 'webp' or null, whatever the file is called. */
function imageType(data) {
  if (data.length >= 8 && data.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'bKGD', 'pHYs']);

function cleanPng(data) {
  const parts = [PNG_SIGNATURE];
  for (let at = 8; ;) {
    if (at + 12 > data.length) throw new ImageFileError(BROKEN);
    const end = at + 12 + data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    if (end > data.length || (at === 8 && type !== 'IHDR')) throw new ImageFileError(BROKEN);
    if (type === 'acTL') throw new ImageFileError(ANIMATED);
    if (PNG_KEPT.has(type)) parts.push(data.subarray(at, end));
    if (type === 'IEND') return Buffer.concat(parts);
    at = end;
  }
}

const EXIF_ROTATION = 0x0112;
const EXIF_GPS = 0x8825;

/** A number in EXIF data's first directory, or null when it isn't there. */
function exifValue(exif, tag) {
  const tiff = exif.toString('latin1', 0, 6) === 'Exif\0\0' ? exif.subarray(6) : exif;
  if (tiff.length < 8) return null;
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (at) => (at + 2 <= tiff.length ? (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at)) : 0);
  const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0, count = u16(ifd); i < count && ifd + 2 + i * 12 + 12 <= tiff.length; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === tag) return u16(entry + 8);
  }
  return null;
}

/** The rotation (1 to 8) in a JPEG's EXIF segment, 1 when it has none. */
function exifOrientation(segment) {
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0') return 1;
  const value = exifValue(segment, EXIF_ROTATION);
  return value >= 1 && value <= 8 ? value : 1;
}

/** Whether a picture's metadata (sharp's exif and xmp) says where it was taken. */
const hasLocation = ({ exif, xmp }) => (!!exif && exifValue(exif, EXIF_GPS) !== null) || (!!xmp && xmp.includes('GPSLatitude'));

// An EXIF segment with nothing but the rotation.
const orientationSegment = (value) => Buffer.from([
  0xff, 0xe1, 0x00, 0x22, ...Buffer.from('Exif\0\0', 'latin1'),
  0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8,
  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, value, 0, 0,
  0, 0, 0, 0,
]);

function keepsJpegSegment(marker, body) {
  if (marker === 0xfe) return false; // comment
  if (marker < 0xe0 || marker > 0xef) return true; // tables and the picture itself
  const name = body.toString('latin1', 0, 12);
  if (marker === 0xe0) return name.startsWith('JFIF\0') && body.length === 14; // longer: with a preview
  if (marker === 0xe2) return name.startsWith('ICC_PROFILE\0');
  return marker === 0xee && name.startsWith('Adobe');
}

function cleanJpeg(data) {
  const parts = [data.subarray(0, 2)];
  let orientation = 1;
  let scanned = false;
  let at = 2;
  while (at < data.length) {
    if (data[at] !== 0xff) throw new ImageFileError(BROKEN);
    while (data[at + 1] === 0xff) at++; // padding
    const marker = data[at + 1];
    if (marker === 0xd9) {
      if (!scanned) throw new ImageFileError(BROKEN);
      parts.push(Buffer.from([0xff, 0xd9]));
      if (orientation !== 1) parts.splice(1, 0, orientationSegment(orientation));
      return Buffer.concat(parts);
    }
    if (at + 4 > data.length) break;
    const end = at + 2 + data.readUInt16BE(at + 2);
    if (end > data.length || end < at + 4) break;
    const body = data.subarray(at + 4, end);
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(body);
    if (keepsJpegSegment(marker, body)) parts.push(data.subarray(at, end));
    at = end;
    if (marker === 0xda) {
      // The picture's data runs to the next marker (FF 00 and FF D0 to D7 are part of it).
      scanned = true;
      const start = at;
      for (;;) {
        at = data.indexOf(0xff, at);
        if (at < 0 || at + 1 >= data.length) throw new ImageFileError(BROKEN);
        const next = data[at + 1];
        if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) break;
        at += 2;
      }
      parts.push(data.subarray(start, at));
    }
  }
  throw new ImageFileError(BROKEN);
}

const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP']);
const WEBP_ANIMATED = 0x02;
const WEBP_METADATA = 0x08 | 0x04; // EXIF, XMP

function cleanWebp(data) {
  const end = 8 + data.readUInt32LE(4);
  if (end > data.length) throw new ImageFileError(BROKEN);
  const parts = [];
  for (let at = 12; at + 8 <= end;) {
    const type = data.toString('latin1', at, at + 4);
    const size = data.readUInt32LE(at + 4);
    const next = at + 8 + size + (size % 2);
    if (at + 8 + size > end) throw new ImageFileError(BROKEN);
    if (type === 'ANIM' || type === 'ANMF') throw new ImageFileError(ANIMATED);
    if (WEBP_KEPT.has(type)) {
      const chunk = Buffer.alloc(next - at);
      data.copy(chunk, 0, at, at + 8 + size);
      if (type === 'VP8X' && size > 0) {
        if (chunk[8] & WEBP_ANIMATED) throw new ImageFileError(ANIMATED);
        chunk[8] &= ~WEBP_METADATA;
      }
      parts.push(chunk);
    }
    at = next;
  }
  if (!parts.length) throw new ImageFileError(BROKEN);
  const body = Buffer.concat(parts);
  const header = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([header, body]);
}

const CLEAN = { png: cleanPng, jpeg: cleanJpeg, webp: cleanWebp };

/** { type, data }: the image without its metadata. Throws ImageFileError saying what's wrong. */
function cleanImage(data) {
  const type = imageType(data);
  if (!type) throw new ImageFileError('Only PNG, JPEG and WebP images can be shared.');
  return { type, data: CLEAN[type](data) };
}

module.exports = { imageType, cleanImage, hasLocation, ImageFileError };
