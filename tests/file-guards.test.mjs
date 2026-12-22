import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertImageDimensionsAtMost,
  exceedsZipCompressionRatio,
  FILE_LIMITS,
  readImageDimensions,
  validateZipFile,
} from '../src/file-guards.js';
import { AVIF_GRADIENT_BASE64 } from './helpers/avif-image.mjs';

const zipSignature = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);

test('die Kompressionsraten-Heuristik verschont kleine, gut komprimierbare Dateien', () => {
  assert.equal(exceedsZipCompressionRatio(50, 40 * 1024), false);
  assert.equal(exceedsZipCompressionRatio(10_000, 10_000 * (FILE_LIMITS.ZIP_MAX_COMPRESSION_RATIO - 50)), false);
  assert.equal(exceedsZipCompressionRatio(10_000, 10_000 * (FILE_LIMITS.ZIP_MAX_COMPRESSION_RATIO + 50)), true);
  assert.equal(exceedsZipCompressionRatio(null, 10 * 1024 * 1024), false);
});

test('Bilder mit zu vielen Bildpunkten werden anhand des Dateikopfs abgelehnt', () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer);
  view.setUint32(16, 1200);
  view.setUint32(20, 800);
  assert.deepEqual(assertImageDimensionsAtMost(readImageDimensions(png)), { width: 1200, height: 800 });
  view.setUint32(16, 12_000);
  view.setUint32(20, 8_000);
  assert.throws(() => assertImageDimensionsAtMost(readImageDimensions(png)), /zu viele Bildpunkte/);
});

test('JPEG-Abmessungen werden trotz Füllbytes und längenloser Marker gelesen', () => {
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xff, 0x01,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    0x0b, 0xb8, 0x0f, 0xa0,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  ]);
  assert.deepEqual(readImageDimensions(jpeg), { width: 4000, height: 3000 });
});

test('AVIF-Abmessungen werden gelesen und begrenzt', () => {
  const avif = Uint8Array.from(Buffer.from(AVIF_GRADIENT_BASE64, 'base64'));
  assert.deepEqual(readImageDimensions(avif), { width: 400, height: 300 });
  const sizeOffset = Buffer.from(avif).indexOf('ispe') + 8;
  const view = new DataView(avif.buffer);
  view.setUint32(sizeOffset, 12_000);
  view.setUint32(sizeOffset + 4, 8_000);
  assert.throws(() => assertImageDimensionsAtMost(readImageDimensions(avif)), /zu viele Bildpunkte/);
});

test('die Bildgröße von AVIF-Sequenzen wird aus der Spur gelesen', () => {
  const createBox = (type, ...parts) => {
    const content = Buffer.concat(parts.map((part) => Buffer.from(part)));
    const header = Buffer.alloc(8);
    header.writeUInt32BE(content.length + 8);
    header.write(type, 4, 'latin1');
    return Buffer.concat([header, content]);
  };
  const trackHeader = Buffer.alloc(84);
  trackHeader.writeUInt32BE(12_000 * 65_536, 76);
  trackHeader.writeUInt32BE(8_000 * 65_536, 80);
  const sequence = Buffer.concat([
    createBox('ftyp', 'avis', Buffer.alloc(4)),
    createBox('moov', createBox('trak', createBox('tkhd', trackHeader))),
  ]);
  assert.deepEqual(readImageDimensions(sequence), { width: 12_000, height: 8_000 });
});

test('beschädigte AVIF-Dateien liefern keine Abmessungen', () => {
  const avif = Uint8Array.from(Buffer.from(AVIF_GRADIENT_BASE64, 'base64'));
  const emptyBoxes = avif.slice(0, 60);
  emptyBoxes.fill(0, 32);
  assert.equal(readImageDimensions(avif.slice(0, 60)), null);
  assert.equal(readImageDimensions(emptyBoxes), null);
});

test('nur ZIP-Dateien mit passender Endung, Signatur und Größe werden angenommen', async () => {
  const valid = new File([zipSignature], 'abgaben.zip', { type: 'application/zip' });
  assert.equal(await validateZipFile(valid), valid);
  await assert.rejects(validateZipFile(new File([zipSignature], 'abgaben.txt')), /gültige ZIP-Datei/);
  await assert.rejects(validateZipFile(new File(['kein ZIP'], 'abgaben.zip')), /kein gültiger ZIP-Container/);
  await assert.rejects(validateZipFile(valid, { maxBytes: 3 }), /zu groß/);
});
