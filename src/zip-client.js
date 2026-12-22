import { FILE_TIMEOUTS } from './file-guards.js';

const WORKER_URL = new URL('./zip-worker.js', import.meta.url);

export function analyzeZip(data, {
  signal,
  timeoutMs = FILE_TIMEOUTS.ZIP_ANALYSIS_MS,
  createWorker = () => new Worker(WORKER_URL, { type: 'module' }),
} = {}) {
  return new Promise((resolve, reject) => {
    const createAbortError = () => new DOMException('Der Vorgang wurde abgebrochen.', 'AbortError');
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const worker = createWorker();
    let timeout = 0;
    const finish = (settle, value) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      settle(value);
    };
    const abort = () => finish(reject, createAbortError());
    worker.onmessage = ({ data: message }) => {
      if (message?.type === 'result') finish(resolve, message.records);
      else finish(reject, new Error(message?.message || 'Die ZIP-Analyse ist fehlgeschlagen.'));
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      finish(reject, new Error('Die ZIP-Analyse konnte nicht ausgeführt werden.'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => {
      finish(reject, new Error('Die ZIP-Analyse hat zu lange gedauert. Bitte mit einem kleineren ZIP erneut versuchen.'));
    }, timeoutMs);
    worker.postMessage(data, [data.buffer]);
  });
}
