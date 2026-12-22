import { FILE_LIMITS, FILE_TIMEOUTS } from './file-guards.js';
import { groupSimilarImages } from './image-groups.js';

const WORKER_URL = new URL('./image-worker.js', import.meta.url);
const MAX_WORKERS = 4;
const PAIRS_PER_TASK = 12;
const BYTES_PER_PIXEL = 3.2;

export function readImagePixels(source, sourceWidth, sourceHeight) {
  const scale = Math.min(1, FILE_LIMITS.IMAGE_MATCH_EDGE / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const chromaWidth = Math.max(1, width >> 1);
  const chromaHeight = Math.max(1, height >> 1);
  const luma = new Uint8Array(width * height);
  const cb = new Uint8Array(chromaWidth * chromaHeight);
  const cr = new Uint8Array(chromaWidth * chromaHeight);
  for (let index = 0; index < luma.length; index += 1) {
    luma[index] = pixels[index * 4] * 0.299 + pixels[index * 4 + 1] * 0.587 + pixels[index * 4 + 2] * 0.114 + 0.5;
  }
  for (let y = 0; y < chromaHeight; y += 1) {
    for (let x = 0; x < chromaWidth; x += 1) {
      const left = Math.min(width - 1, x * 2);
      const right = Math.min(width - 1, x * 2 + 1);
      const top = Math.min(height - 1, y * 2) * width;
      const bottom = Math.min(height - 1, y * 2 + 1) * width;
      let red = 0;
      let green = 0;
      let blue = 0;
      [top + left, top + right, bottom + left, bottom + right].forEach((index) => {
        red += pixels[index * 4] / 4;
        green += pixels[index * 4 + 1] / 4;
        blue += pixels[index * 4 + 2] / 4;
      });
      cb[y * chromaWidth + x] = 128 - red * 0.168736 - green * 0.331264 + blue * 0.5;
      cr[y * chromaWidth + x] = 128 + red * 0.5 - green * 0.418688 - blue * 0.081312;
    }
  }
  return { width, height, luma, chromaWidth, chromaHeight, cb, cr };
}

function getWorkerCount(images, availableProcessors) {
  const bytes = images.reduce((sum, { image }) => sum + image.width * image.height * BYTES_PER_PIXEL, 0);
  const affordable = Math.floor(FILE_LIMITS.IMAGE_MATCH_MEMORY_BYTES / Math.max(1, bytes));
  return Math.max(1, Math.min(MAX_WORKERS, affordable, availableProcessors - 1, images.length));
}

function createPairTasks(images) {
  const pairs = [];
  images.forEach((first, a) => {
    images.slice(a + 1).forEach((second, offset) => {
      if (first.person !== second.person) pairs.push([a, a + 1 + offset]);
    });
  });
  const tasks = [];
  for (let start = 0; start < pairs.length; start += PAIRS_PER_TASK) {
    tasks.push({ type: 'pairs', pairs: pairs.slice(start, start + PAIRS_PER_TASK) });
  }
  return tasks;
}

export function findSimilarImages(images, {
  signal,
  onProgress = () => {},
  timeoutMs = FILE_TIMEOUTS.IMAGE_MATCH_MS,
  availableProcessors = globalThis.navigator?.hardwareConcurrency || 2,
  createWorker = () => new Worker(WORKER_URL, { type: 'module' }),
} = {}) {
  return new Promise((resolve, reject) => {
    const createAbortError = () => new DOMException('Der Vorgang wurde abgebrochen.', 'AbortError');
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const pairTasks = createPairTasks(images);
    if (!pairTasks.length) {
      resolve([]);
      return;
    }

    const workers = [];
    const features = [];
    const deviations = [];
    const results = [];
    const pairCount = pairTasks.reduce((sum, task) => sum + task.pairs.length, 0);
    let timeout = 0;
    let nextImage = 0;
    let nextTask = 0;
    let extracted = 0;

    const finish = (settle, value) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      workers.forEach((worker) => {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
      });
      settle(value);
    };
    const abort = () => finish(reject, createAbortError());
    const fail = () => finish(reject, new Error('Der Bildvergleich ist fehlgeschlagen.'));
    const reportProgress = () => onProgress(0.2 * (extracted / images.length) + 0.8 * (results.length / pairCount));

    const requestFeatures = (worker) => {
      if (nextImage >= images.length) return;
      const index = nextImage;
      nextImage += 1;
      worker.postMessage({ type: 'features', index, image: images[index].image });
    };
    const requestPairs = (worker) => {
      if (nextTask >= pairTasks.length) return;
      worker.postMessage(pairTasks[nextTask]);
      nextTask += 1;
    };
    const loadImage = (worker, index) => {
      worker.postMessage({ type: 'load', index, image: images[index].image, features: features[index] });
    };
    const complete = () => {
      try {
        const described = images.map(({ id, person }, index) => ({ id, person, deviation: deviations[index] }));
        const pairs = results.map((pair) => ({ ...pair, a: images[pair.a].id, b: images[pair.b].id }));
        finish(resolve, groupSimilarImages(described, pairs));
      } catch (error) {
        fail();
      }
    };
    const handleMessage = (worker, message) => {
      if (message?.type === 'features') {
        features[message.index] = message.features;
        extracted += 1;
        reportProgress();
        if (extracted === images.length) workers.forEach((target) => loadImage(target, 0));
        else requestFeatures(worker);
      } else if (message?.type === 'loaded') {
        deviations[message.index] = message.deviation;
        if (message.index + 1 < images.length) loadImage(worker, message.index + 1);
        else requestPairs(worker);
      } else if (message?.type === 'pairs') {
        results.push(...message.results);
        reportProgress();
        if (results.length === pairCount) complete();
        else requestPairs(worker);
      } else {
        fail();
      }
    };

    signal?.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => {
      finish(reject, new Error('Der Bildvergleich hat zu lange gedauert.'));
    }, timeoutMs);
    for (let count = getWorkerCount(images, availableProcessors); count > 0; count -= 1) {
      const worker = createWorker();
      workers.push(worker);
      worker.onmessage = ({ data }) => handleMessage(worker, data);
      worker.onerror = (event) => {
        event.preventDefault?.();
        fail();
      };
    }
    workers.forEach(requestFeatures);
  });
}
