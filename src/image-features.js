const PYRAMID_FACTOR = 2 ** (1 / 3);
const PYRAMID_LEVELS = 9;
const MIN_LEVEL_EDGE = 48;
const MAX_FEATURES = 600;
const PATCH_RADIUS = 15;
const DESCRIPTOR_BITS = 256;
const DESCRIPTOR_CONTRAST = 6;
const MIN_CORNER_RESPONSE = 60;
const CELL_SIZE = 32;

export const DESCRIPTOR_WORDS = DESCRIPTOR_BITS / 32;

export function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function createSamplingPattern() {
  const random = createRandom(20_261);
  const coordinate = () => {
    const spread = (random() + random() + random()) / 1.5 - 1;
    return Math.max(-PATCH_RADIUS, Math.min(PATCH_RADIUS, Math.round(spread * PATCH_RADIUS * 1.25)));
  };
  return Int8Array.from({ length: DESCRIPTOR_BITS * 4 }, coordinate);
}

const SAMPLING_PATTERN = createSamplingPattern();

export function blurPlane(plane, width, height) {
  const horizontal = new Uint16Array(width * height);
  const output = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const left = plane[row + Math.max(0, x - 1)];
      const right = plane[row + Math.min(width - 1, x + 1)];
      horizontal[row + x] = left + 2 * plane[row + x] + right;
    }
  }
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const above = Math.max(0, y - 1) * width;
    const below = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x += 1) {
      output[row + x] = (horizontal[above + x] + 2 * horizontal[row + x] + horizontal[below + x] + 8) >> 4;
    }
  }
  return output;
}

export function resizePlane(plane, width, height, targetWidth, targetHeight) {
  const output = new Uint8Array(targetWidth * targetHeight);
  const stepX = width / targetWidth;
  const stepY = height / targetHeight;
  for (let y = 0; y < targetHeight; y += 1) {
    const sourceY = Math.max(0, Math.min(height - 1, (y + 0.5) * stepY - 0.5));
    const top = Math.floor(sourceY);
    const bottom = Math.min(height - 1, top + 1);
    const weightY = sourceY - top;
    for (let x = 0; x < targetWidth; x += 1) {
      const sourceX = Math.max(0, Math.min(width - 1, (x + 0.5) * stepX - 0.5));
      const left = Math.floor(sourceX);
      const right = Math.min(width - 1, left + 1);
      const weightX = sourceX - left;
      const upper = plane[top * width + left] * (1 - weightX) + plane[top * width + right] * weightX;
      const lower = plane[bottom * width + left] * (1 - weightX) + plane[bottom * width + right] * weightX;
      output[y * targetWidth + x] = upper * (1 - weightY) + lower * weightY + 0.5;
    }
  }
  return output;
}

function computeCornerResponse(plane, width, height) {
  const response = new Float32Array(width * height);
  const rows = Array.from({ length: 5 }, () => new Int32Array(width * 3));
  const totals = new Int32Array(width * 3);
  const gradients = new Int32Array(width * 3);
  for (let y = 1; y < height - 1; y += 1) {
    const start = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const dx = plane[start + x + 1] - plane[start + x - 1];
      const dy = plane[start + x + width] - plane[start + x - width];
      gradients[x * 3] = dx * dx;
      gradients[x * 3 + 1] = dy * dy;
      gradients[x * 3 + 2] = dx * dy;
    }
    const row = rows[y % 5];
    let xx = 0;
    let yy = 0;
    let xy = 0;
    for (let x = 0; x < width; x += 1) {
      xx += gradients[x * 3];
      yy += gradients[x * 3 + 1];
      xy += gradients[x * 3 + 2];
      if (x >= 5) {
        xx -= gradients[x * 3 - 15];
        yy -= gradients[x * 3 - 14];
        xy -= gradients[x * 3 - 13];
      }
      if (x < 4) continue;
      const target = (x - 2) * 3;
      totals[target] += xx - row[target];
      totals[target + 1] += yy - row[target + 1];
      totals[target + 2] += xy - row[target + 2];
      row[target] = xx;
      row[target + 1] = yy;
      row[target + 2] = xy;
    }
    if (y < 6) continue;
    const output = (y - 2) * width;
    for (let x = 4; x < width - 4; x += 1) {
      const a = totals[x * 3];
      const b = totals[x * 3 + 1];
      const c = totals[x * 3 + 2];
      const half = (a - b) / 2;
      response[output + x] = ((a + b) / 2 - Math.sqrt(half * half + c * c)) / 25;
    }
  }
  return response;
}

function refinePeak(before, center, after) {
  const curvature = before - 2 * center + after;
  if (curvature >= 0) return 0;
  return Math.max(-0.5, Math.min(0.5, (before - after) / (2 * curvature)));
}

function findCorners(response, width, height, limit) {
  const margin = PATCH_RADIUS + 1;
  const cells = new Map();
  for (let y = margin; y < height - margin; y += 1) {
    for (let x = margin; x < width - margin; x += 1) {
      const index = y * width + x;
      const value = response[index];
      if (value < MIN_CORNER_RESPONSE) continue;
      if (value < response[index - 1] || value <= response[index + 1]) continue;
      if (value < response[index - width] || value <= response[index + width]) continue;
      if (value < response[index - width - 1] || value < response[index - width + 1]) continue;
      if (value <= response[index + width - 1] || value <= response[index + width + 1]) continue;
      const key = Math.floor(y / CELL_SIZE) * 4096 + Math.floor(x / CELL_SIZE);
      const corner = {
        x: x + refinePeak(response[index - 1], value, response[index + 1]),
        y: y + refinePeak(response[index - width], value, response[index + width]),
        column: x,
        row: y,
        value,
      };
      if (cells.has(key)) cells.get(key).push(corner);
      else cells.set(key, [corner]);
    }
  }
  const ranked = [];
  cells.forEach((corners) => {
    corners.sort((a, b) => b.value - a.value);
    corners.forEach((corner, rank) => ranked.push({ corner, rank }));
  });
  ranked.sort((a, b) => a.rank - b.rank || b.corner.value - a.corner.value);
  return ranked.slice(0, limit).map(({ corner }) => corner);
}

function writeDescriptor(plane, width, corner, descriptors, offset) {
  const center = corner.row * width + corner.column;
  for (let bit = 0; bit < DESCRIPTOR_BITS; bit += 1) {
    const pattern = bit * 4;
    const first = plane[center + SAMPLING_PATTERN[pattern + 1] * width + SAMPLING_PATTERN[pattern]];
    const second = plane[center + SAMPLING_PATTERN[pattern + 3] * width + SAMPLING_PATTERN[pattern + 2]];
    if (first + DESCRIPTOR_CONTRAST < second) descriptors[offset + (bit >> 5)] |= 1 << (bit & 31);
  }
}

export function countBits(value) {
  let bits = value - ((value >>> 1) & 0x55555555);
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function createLevels(luma, width, height) {
  const levels = [{ plane: blurPlane(luma, width, height), width, height }];
  while (levels.length < PYRAMID_LEVELS) {
    const scale = PYRAMID_FACTOR ** levels.length;
    const levelWidth = Math.round(width / scale);
    const levelHeight = Math.round(height / scale);
    if (Math.min(levelWidth, levelHeight) < MIN_LEVEL_EDGE) break;
    const previous = levels[levels.length - 1];
    levels.push({
      plane: resizePlane(previous.plane, previous.width, previous.height, levelWidth, levelHeight),
      width: levelWidth,
      height: levelHeight,
    });
  }
  return levels;
}

export function extractFeatures({ luma, width, height }) {
  const levels = createLevels(luma, width, height);
  const weights = levels.map((_, index) => PYRAMID_FACTOR ** -index);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const found = levels.map((level, index) => ({
    level,
    corners: findCorners(
      computeCornerResponse(level.plane, level.width, level.height),
      level.width,
      level.height,
      Math.round((MAX_FEATURES * weights[index]) / totalWeight)
    ),
  }));
  const count = found.reduce((sum, { corners }) => sum + corners.length, 0);
  const features = {
    count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    scale: new Float32Array(count),
    bits: new Uint16Array(count),
    descriptors: new Int32Array(count * DESCRIPTOR_WORDS),
  };
  let index = 0;
  found.forEach(({ level, corners }) => {
    const scaleX = width / level.width;
    const scaleY = height / level.height;
    const smooth = blurPlane(blurPlane(level.plane, level.width, level.height), level.width, level.height);
    corners.forEach((corner) => {
      const offset = index * DESCRIPTOR_WORDS;
      writeDescriptor(smooth, level.width, corner, features.descriptors, offset);
      features.x[index] = (corner.x + 0.5) * scaleX - 0.5;
      features.y[index] = (corner.y + 0.5) * scaleY - 0.5;
      features.scale[index] = scaleX;
      for (let word = 0; word < DESCRIPTOR_WORDS; word += 1) {
        features.bits[index] += countBits(features.descriptors[offset + word]);
      }
      index += 1;
    });
  });
  return features;
}
