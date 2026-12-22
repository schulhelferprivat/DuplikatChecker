import assert from 'node:assert/strict';
import test from 'node:test';

import { analyzeZip } from '../src/zip-client.js';

function createWorkerStub() {
  return {
    terminated: false,
    postMessage(data, transfer) { this.posted = { data, transfer }; },
    terminate() { this.terminated = true; },
  };
}

test('ein Ergebnis beendet den Worker', async () => {
  const worker = createWorkerStub();
  const data = new Uint8Array(4);
  const result = analyzeZip(data, { createWorker: () => worker });
  assert.deepEqual(worker.posted.transfer, [data.buffer]);
  worker.onmessage({ data: { type: 'result', records: ['eintrag'] } });
  assert.deepEqual(await result, ['eintrag']);
  assert.equal(worker.terminated, true);
});

test('Abbruch, Zeitüberschreitung und Fehler beenden den Worker', async () => {
  const aborted = createWorkerStub();
  const controller = new AbortController();
  const abortedResult = analyzeZip(new Uint8Array(4), { signal: controller.signal, createWorker: () => aborted });
  controller.abort();
  await assert.rejects(abortedResult, { name: 'AbortError' });
  assert.equal(aborted.terminated, true);

  const slow = createWorkerStub();
  await assert.rejects(analyzeZip(new Uint8Array(4), { timeoutMs: 5, createWorker: () => slow }), /zu lange gedauert/);
  assert.equal(slow.terminated, true);

  const failing = createWorkerStub();
  const failingResult = analyzeZip(new Uint8Array(4), { createWorker: () => failing });
  failing.onmessage({ data: { type: 'error', message: 'Beispielfehler' } });
  await assert.rejects(failingResult, /Beispielfehler/);
  assert.equal(failing.terminated, true);
});

test('ein bereits abgebrochener Auftrag startet keinen Worker', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(analyzeZip(new Uint8Array(4), {
    signal: controller.signal,
    createWorker: () => assert.fail('darf keinen Worker starten'),
  }), { name: 'AbortError' });
});
