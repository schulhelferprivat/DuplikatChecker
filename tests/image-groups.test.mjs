import assert from 'node:assert/strict';
import test from 'node:test';

import { groupSimilarImages, MATCH_LEVEL, PAIR_STATUS, WEAK_REASON } from '../src/image-groups.js';

const CELL_BYTES = 8;
const TEMPLATE = Uint8Array.from({ length: CELL_BYTES }, (_, index) => (index < 5 ? 0xff : 0));
const COMPLETE = new Uint8Array(CELL_BYTES).fill(0xff);

const createImages = (count, getPerson = (id) => `person-${id}`) => (
  Array.from({ length: count }, (_, id) => ({ id, person: getPerson(id), deviation: 40 }))
);
const createPair = (a, b, status, cells, coveredArea = 1) => ({
  a, b, status, coveredArea, cellsA: cells, cellsB: cells, agreedA: cells, agreedB: cells,
});
const createPairs = (images, describe) => images.flatMap((first, index) => (
  images.slice(index + 1)
    .filter((second) => second.person !== first.person)
    .map((second) => describe(first.id, second.id))
));

test('eine einzelne Kopie zwischen verschiedenen Lösungen ist ein deutlicher Treffer', () => {
  const images = createImages(12);
  const pairs = createPairs(images, (a, b) => (a === 2 && b === 7
    ? createPair(a, b, PAIR_STATUS.SAME, COMPLETE)
    : createPair(a, b, PAIR_STATUS.DIFFERENT, TEMPLATE)));
  assert.deepEqual(groupSimilarImages(images, pairs), [{ ids: [2, 7], level: MATCH_LEVEL.STRONG, reason: null }]);
});

test('eine bei vielen Personen gleiche Lösung ist nur ein schwacher Hinweis', () => {
  const images = createImages(12);
  const pairs = createPairs(images, (a, b) => (b < 6
    ? createPair(a, b, PAIR_STATUS.SAME, COMPLETE)
    : createPair(a, b, PAIR_STATUS.DIFFERENT, TEMPLATE)));
  assert.deepEqual(groupSimilarImages(images, pairs), [
    { ids: [0, 1, 2, 3, 4, 5], level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.COMMON },
  ]);
});

test('Randstreifen einer gemeinsamen Lösung machen einzelne Paare nicht auffällig', () => {
  const images = createImages(7);
  const pairs = createPairs(images, (a, b) => {
    if (b > 4) return createPair(a, b, PAIR_STATUS.DIFFERENT, new Uint8Array(CELL_BYTES));
    return createPair(a, b, PAIR_STATUS.SAME, b === 4 && a === 3 ? COMPLETE : TEMPLATE);
  });
  assert.deepEqual(groupSimilarImages(images, pairs), [
    { ids: [0, 1, 2, 3, 4], level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.COMMON },
  ]);
});

test('ein Ausschnitt der gemeinsamen Vorlage verbindet verschiedene Lösungen nicht', () => {
  const images = createImages(12);
  const pairs = createPairs(images, (a, b) => createPair(a, b, a === 0 ? PAIR_STATUS.SAME : PAIR_STATUS.DIFFERENT, TEMPLATE));
  assert.deepEqual(groupSimilarImages(images, pairs), []);
});

test('in kleinen Gruppen entscheidet allein die Übereinstimmung', () => {
  const images = createImages(3);
  const pairs = createPairs(images, (a, b) => createPair(a, b, PAIR_STATUS.SAME, COMPLETE));
  assert.deepEqual(groupSimilarImages(images, pairs), [{ ids: [0, 1, 2], level: MATCH_LEVEL.STRONG, reason: null }]);
});

test('perspektivische und inhaltsarme Übereinstimmungen bleiben schwache Hinweise', () => {
  const images = createImages(4);
  const sparse = Uint8Array.from({ length: CELL_BYTES }, (_, index) => (index ? 0 : 0x07));
  const pairs = [
    createPair(0, 1, PAIR_STATUS.PERSPECTIVE, COMPLETE),
    createPair(2, 3, PAIR_STATUS.SAME, sparse, 0.6),
  ];
  assert.deepEqual(groupSimilarImages(images, pairs).map(({ ids, level, reason }) => [ids, level, reason]), [
    [[0, 1], MATCH_LEVEL.WEAK, WEAK_REASON.PERSPECTIVE],
    [[2, 3], MATCH_LEVEL.WEAK, WEAK_REASON.LOW_CONTENT],
  ]);
});

test('schwache Hinweise verketten keine Bilder, die nicht zueinander passen', () => {
  const images = createImages(3);
  const pairs = [
    createPair(0, 1, PAIR_STATUS.PERSPECTIVE, COMPLETE),
    createPair(1, 2, PAIR_STATUS.PERSPECTIVE, COMPLETE),
    createPair(0, 2, PAIR_STATUS.DIFFERENT, TEMPLATE),
  ];
  assert.equal(groupSimilarImages(images, pairs)[0].ids.length, 2);
});
