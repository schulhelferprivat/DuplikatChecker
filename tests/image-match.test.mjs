import assert from 'node:assert/strict';
import test from 'node:test';

import { extractFeatures, resizePlane } from '../src/image-features.js';
import { PAIR_STATUS } from '../src/image-groups.js';
import { compareImages, createMatchImage } from '../src/image-match.js';
import { createSyntheticImage, cropImage } from './helpers/synthetic-image.mjs';

const prepare = (image) => createMatchImage(image, extractFeatures(image));
const original = createSyntheticImage();

test('ein Zuschnitt wird unabhängig von Lage und Reihenfolge erkannt', () => {
  const sections = [
    { x: 0, y: 0, width: 420, height: 480 },
    { x: 183, y: 91, width: 401, height: 317 },
    { x: 0, y: 211, width: 640, height: 269 },
  ];
  sections.forEach((section) => {
    const cropped = prepare(cropImage(original, section));
    assert.equal(compareImages(prepare(original), cropped).status, PAIR_STATUS.SAME);
    assert.equal(compareImages(cropped, prepare(original)).status, PAIR_STATUS.SAME);
  });
});

test('gleich große, aber verschobene Zuschnitte werden richtig ausgerichtet', () => {
  const first = prepare(cropImage(original, { x: 0, y: 0, width: 560, height: 480 }));
  const second = prepare(cropImage(original, { x: 8, y: 0, width: 560, height: 480 }));
  assert.equal(compareImages(first, second).status, PAIR_STATUS.SAME);
});

test('ein verkleinerter Zuschnitt wird erkannt', () => {
  const section = cropImage(original, { x: 60, y: 40, width: 500, height: 400 });
  const scaled = createSyntheticImage({ width: 350, height: 280 });
  scaled.luma = resizePlane(section.luma, section.width, section.height, scaled.width, scaled.height);
  assert.equal(compareImages(prepare(original), prepare(scaled)).status, PAIR_STATUS.SAME);
});

test('eine kleine örtliche Änderung gilt als anderer Zustand', () => {
  const changed = createSyntheticImage({ changes: [{ x: 300, y: 200, columns: 14, rows: 14, value: 20 }] });
  assert.equal(compareImages(prepare(original), prepare(changed)).status, PAIR_STATUS.DIFFERENT);
  const croppedChange = cropImage(changed, { x: 120, y: 60, width: 450, height: 380 });
  assert.equal(compareImages(prepare(original), prepare(croppedChange)).status, PAIR_STATUS.DIFFERENT);
});

test('eine reine Farbänderung gilt als anderer Zustand', () => {
  const recolored = createSyntheticImage();
  for (let row = 100; row < 115; row += 1) recolored.cr.fill(200, row * recolored.chromaWidth + 150, row * recolored.chromaWidth + 165);
  assert.equal(compareImages(prepare(original), prepare(recolored)).status, PAIR_STATUS.DIFFERENT);
});

test('Bilder ohne gemeinsamen Inhalt passen nicht zusammen', () => {
  assert.equal(compareImages(prepare(original), prepare(createSyntheticImage({ seed: 2 }))).status, PAIR_STATUS.NONE);
});

test('winzige Bilder lassen sich ohne Fehler vergleichen', () => {
  const tiny = prepare(createSyntheticImage({ width: 32, height: 24 }));
  const single = prepare({ width: 1, height: 1, luma: new Uint8Array(1), chromaWidth: 1, chromaHeight: 1, cb: new Uint8Array(1), cr: new Uint8Array(1) });
  [[tiny, tiny], [tiny, single], [single, single], [prepare(original), single]].forEach(([first, second]) => {
    assert.ok(Object.values(PAIR_STATUS).includes(compareImages(first, second).status));
  });
});
