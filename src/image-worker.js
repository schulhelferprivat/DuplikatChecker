import { extractFeatures } from './image-features.js';
import { compareImages, createMatchImage } from './image-match.js';

const images = new Map();

function getFeatureBuffers(features) {
  return [features.x, features.y, features.scale, features.bits, features.descriptors].map((values) => values.buffer);
}

function handleMessage(message) {
  if (message.type === 'features') {
    const features = extractFeatures(message.image);
    self.postMessage({ type: 'features', index: message.index, features }, getFeatureBuffers(features));
    return;
  }
  if (message.type === 'load') {
    const image = createMatchImage(message.image, message.features);
    images.set(message.index, image);
    self.postMessage({ type: 'loaded', index: message.index, deviation: image.deviation });
    return;
  }
  const results = message.pairs.map(([a, b]) => ({ a, b, ...compareImages(images.get(a), images.get(b)) }));
  self.postMessage({ type: 'pairs', results });
}

self.onmessage = ({ data }) => {
  try {
    handleMessage(data);
  } catch (error) {
    self.postMessage({ type: 'error', message: error?.message || '' });
  }
};
