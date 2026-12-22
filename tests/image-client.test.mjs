import assert from 'node:assert/strict';
import test from 'node:test';

import { findSimilarImages } from '../src/image-client.js';
import { MATCH_LEVEL, PAIR_STATUS } from '../src/image-groups.js';

const createImages = (persons) => persons.map((person, index) => ({ id: 10 + index, person, image: { width: 8, height: 8 } }));

function createWorkerFactory(respond) {
  const workers = [];
  return {
    workers,
    createWorker() {
      const worker = {
        requests: [],
        terminated: false,
        terminate() { this.terminated = true; },
        postMessage(message) {
          this.requests.push(message);
          const response = respond(message);
          if (response) queueMicrotask(() => this.onmessage?.({ data: response }));
        },
      };
      workers.push(worker);
      return worker;
    },
  };
}

const answer = (message) => {
  if (message.type === 'features') return { type: 'features', index: message.index, features: {} };
  if (message.type === 'load') return { type: 'loaded', index: message.index, deviation: 40 };
  const cells = new Uint8Array(8).fill(0xff);
  return {
    type: 'pairs',
    results: message.pairs.map(([a, b]) => ({
      a, b, status: PAIR_STATUS.SAME, coveredArea: 1, cellsA: cells, cellsB: cells, agreedA: cells, agreedB: cells,
    })),
  };
};

test('Bilder derselben Person werden nicht miteinander verglichen', async () => {
  const factory = createWorkerFactory(answer);
  const groups = await findSimilarImages(createImages(['a', 'a', 'b']), { ...factory, availableProcessors: 2 });
  const compared = factory.workers.flatMap(({ requests }) => requests.filter(({ type }) => type === 'pairs').flatMap(({ pairs }) => pairs));
  assert.deepEqual(compared, [[0, 2], [1, 2]]);
  assert.deepEqual(groups, [{ ids: [10, 11, 12], level: MATCH_LEVEL.STRONG, reason: null }]);
  assert.ok(factory.workers.every(({ terminated }) => terminated));
});

test('ohne vergleichbare Paare startet kein Worker', async () => {
  const factory = createWorkerFactory(answer);
  assert.deepEqual(await findSimilarImages(createImages(['a', 'a']), factory), []);
  assert.equal(factory.workers.length, 0);
});

test('der Fortschritt steigt bis zum Abschluss', async () => {
  const progress = [];
  await findSimilarImages(createImages(['a', 'b', 'c', 'd']), {
    ...createWorkerFactory(answer),
    availableProcessors: 4,
    onProgress: (share) => progress.push(share),
  });
  assert.deepEqual(progress, progress.slice().sort((a, b) => a - b));
  assert.equal(progress.at(-1), 1);
});

test('Abbruch, Zeitüberschreitung und Fehler beenden alle Worker', async () => {
  const images = createImages(['a', 'b', 'c']);
  const silent = createWorkerFactory(() => null);
  const controller = new AbortController();
  const aborted = findSimilarImages(images, { ...silent, availableProcessors: 4, signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, { name: 'AbortError' });

  const slow = createWorkerFactory(() => null);
  await assert.rejects(findSimilarImages(images, { ...slow, availableProcessors: 4, timeoutMs: 5 }), /zu lange gedauert/);

  const failing = createWorkerFactory(() => ({ type: 'error' }));
  await assert.rejects(findSimilarImages(images, { ...failing, availableProcessors: 4 }), /fehlgeschlagen/);

  [silent, slow, failing].forEach(({ workers }) => {
    assert.equal(workers.length, 3);
    assert.ok(workers.every(({ terminated }) => terminated));
  });
});
