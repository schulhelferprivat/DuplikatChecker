import { blurPlane, countBits, createRandom, DESCRIPTOR_WORDS } from './image-features.js';
import { countCells, PAIR_STATUS } from './image-groups.js';

const CELL_SIZE = 16;
const CONTENT_DEVIATION = 6;
const PERSPECTIVE_CONTENT_DEVIATION = 12;
const MIN_ANCHOR_STRENGTH = 12;
const MAX_SCALE = 5;
const MATCH_DISTANCE_RATIO = 0.3;
const RANSAC_ITERATIONS = 500;
const HOMOGRAPHY_ITERATIONS = 400;
const PROBE_STEP = 8;
const MIN_PROBE_FEATURES = 20;
const MIN_PROBE_BITS = 24;
const PROBE_DISTANCE_RATIO = 0.15;
const MIN_MODEL_SUPPORT = 0.5;
const MIN_PROBE_SHARE = 0.27;
const INLIER_DISTANCE = 3;
const MIN_INLIERS = 8;
const MIN_HOMOGRAPHY_INLIERS = 24;
const ASPECT_TOLERANCE = 0.015;
const DIRECT_ALIGNMENT_SHARE = 0.5;
const MIN_ALIGNED_SHARE = 0.5;
const MIN_OVERLAP_SHARE = 0.5;
const MIN_STRUCTURED_CELLS = 12;

const EXACT_COMPARISON = Object.freeze({
  blockSize: 12,
  stride: 6,
  searchRadius: 1,
  searchFrom: 0.12,
  contrastOffset: 6,
  noiseQuantile: 0.9,
  noiseFactor: 2.6,
  minRelativeError: 0.28,
  maxRelativeError: 0.7,
  minError: 7,
  maxFlatChromaDifference: 9,
  maxChromaDifference: 16,
  misalignedError: 0.6,
  misalignedShare: 0.75,
});
const PERSPECTIVE_COMPARISON = Object.freeze({
  blockSize: 12,
  stride: 6,
  searchRadius: 1,
  minCorrelation: 0.55,
  minContrastRatio: 0.3,
  maxLumaDifference: 60,
  maxChromaDifference: 40,
});
const MIN_DIFFERENCE_CLUSTER = 2;
const OBVIOUS_DIFFERENCE_CLUSTER = 16;
const MIN_COARSE_EDGE = 200;
const MAX_PERSPECTIVE_DIFFERENCE_SHARE = 0.1;
const MAX_PERSPECTIVE_DIFFERENCE_CLUSTER = 48;
const MAX_AXIS_DEVIATION = 8;

const OUTSIDE = 0;
const SAME_FLAT = 1;
const SAME_CONTENT = 2;
const DIFFERENT = 3;

function halvePlane(plane, width, height) {
  const halfWidth = Math.max(1, width >> 1);
  const halfHeight = Math.max(1, height >> 1);
  const output = new Uint8Array(halfWidth * halfHeight);
  for (let y = 0; y < halfHeight; y += 1) {
    const top = Math.min(height - 1, y * 2) * width;
    const bottom = Math.min(height - 1, y * 2 + 1) * width;
    for (let x = 0; x < halfWidth; x += 1) {
      const left = Math.min(width - 1, x * 2);
      const right = Math.min(width - 1, x * 2 + 1);
      output[y * halfWidth + x] = (plane[top + left] + plane[top + right] + plane[bottom + left] + plane[bottom + right] + 2) >> 2;
    }
  }
  return { plane: output, width: halfWidth, height: halfHeight };
}

function getDeviation(plane, width, startX, startY, endX, endY) {
  let sum = 0;
  let squares = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const value = plane[y * width + x];
      sum += value;
      squares += value * value;
    }
  }
  const count = (endX - startX) * (endY - startY);
  return Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2));
}

function describeCells(plane, width, height) {
  const columns = Math.ceil(width / CELL_SIZE);
  const rows = Math.ceil(height / CELL_SIZE);
  const anchors = [];
  let contentCells = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const startX = column * CELL_SIZE;
      const startY = row * CELL_SIZE;
      const endX = Math.min(width, startX + CELL_SIZE);
      const endY = Math.min(height, startY + CELL_SIZE);
      if (getDeviation(plane, width, startX, startY, endX, endY) > CONTENT_DEVIATION) contentCells += 1;
      let strongest = null;
      for (let y = Math.max(2, startY); y < Math.min(height - 2, endY); y += 1) {
        for (let x = Math.max(2, startX); x < Math.min(width - 2, endX); x += 1) {
          const index = y * width + x;
          const dx = Math.abs(plane[index + 1] - plane[index - 1]);
          const dy = Math.abs(plane[index + width] - plane[index - width]);
          const strength = dx + dy + Math.min(dx, dy);
          if (strength >= MIN_ANCHOR_STRENGTH && strength > (strongest?.strength || 0)) strongest = { x, y, strength };
        }
      }
      if (strongest) anchors.push(strongest.x, strongest.y);
    }
  }
  return { columns, rows, contentCells, anchors: Uint16Array.from(anchors) };
}

export function createMatchImage(image, features) {
  const { width, height } = image;
  const levels = [{ plane: image.luma, smooth: blurPlane(image.luma, width, height), width, height }];
  while (levels.length < 3 && Math.min(levels[levels.length - 1].width, levels[levels.length - 1].height) >= 16) {
    const previous = levels[levels.length - 1];
    const half = halvePlane(previous.plane, previous.width, previous.height);
    levels.push({ ...half, smooth: blurPlane(half.plane, half.width, half.height) });
  }
  const matchImage = {
    width,
    height,
    levels,
    chromaWidth: image.chromaWidth,
    chromaHeight: image.chromaHeight,
    cb: image.cb,
    cr: image.cr,
    features,
    deviation: getDeviation(image.luma, width, 0, 0, width, height),
    ...describeCells(levels[0].smooth, width, height),
  };
  return { ...matchImage, coarse: createCoarseView(matchImage) };
}

function samplePlane(plane, width, height, x, y) {
  const boundedX = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const boundedY = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const left = boundedX | 0;
  const top = boundedY | 0;
  const right = left < width - 1 ? left + 1 : left;
  const bottom = top < height - 1 ? top + 1 : top;
  const weightX = boundedX - left;
  const weightY = boundedY - top;
  const upper = plane[top * width + left] * (1 - weightX) + plane[top * width + right] * weightX;
  const lower = plane[bottom * width + left] * (1 - weightX) + plane[bottom * width + right] * weightX;
  return upper * (1 - weightY) + lower * weightY;
}

function solveLinearSystem(matrix, size) {
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(matrix[row][column]) > Math.abs(matrix[pivot][column])) pivot = row;
    }
    if (Math.abs(matrix[pivot][column]) < 1e-9) return null;
    [matrix[column], matrix[pivot]] = [matrix[pivot], matrix[column]];
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = matrix[row][column] / matrix[column][column];
      if (!factor) continue;
      for (let index = column; index <= size; index += 1) matrix[row][index] -= factor * matrix[column][index];
    }
  }
  return matrix.map((row, index) => row[size] / row[index]);
}

function findFeatureMatches(featuresA, featuresB, step = 1, distanceRatio = MATCH_DISTANCE_RATIO) {
  const matches = [];
  const { descriptors: descriptorsA, bits: bitsA } = featuresA;
  const { descriptors: descriptorsB, bits: bitsB } = featuresB;
  for (let a = 0; a < featuresA.count; a += step) {
    const offsetA = a * DESCRIPTOR_WORDS;
    let best = -1;
    let bestDistance = 256;
    let secondBest = -1;
    let secondDistance = 256;
    for (let b = 0; b < featuresB.count; b += 1) {
      const limit = Math.min(secondDistance, distanceRatio * (bitsA[a] + bitsB[b]));
      if (Math.abs(bitsA[a] - bitsB[b]) >= limit) continue;
      const offsetB = b * DESCRIPTOR_WORDS;
      let distance = 0;
      for (let word = 0; word < DESCRIPTOR_WORDS && distance < limit; word += 1) {
        distance += countBits(descriptorsA[offsetA + word] ^ descriptorsB[offsetB + word]);
      }
      if (distance >= limit) continue;
      if (distance < bestDistance) {
        secondBest = best;
        secondDistance = bestDistance;
        best = b;
        bestDistance = distance;
      } else {
        secondBest = b;
        secondDistance = distance;
      }
    }
    if (best >= 0) matches.push(createFeatureMatch(featuresA, featuresB, a, best));
    if (secondBest >= 0) matches.push(createFeatureMatch(featuresA, featuresB, a, secondBest));
  }
  return matches;
}

function createFeatureMatch(featuresA, featuresB, a, b) {
  return {
    feature: a,
    ax: featuresA.x[a],
    ay: featuresA.y[a],
    bx: featuresB.x[b],
    by: featuresB.y[b],
    scale: featuresB.scale[b] / featuresA.scale[a],
    tolerance: INLIER_DISTANCE * Math.max(1, featuresB.scale[b]),
  };
}

function keepDominantScale(matches) {
  const getStep = (match) => Math.round(Math.log2(match.scale) * 3);
  const votes = new Map();
  matches.forEach((match) => votes.set(getStep(match), (votes.get(getStep(match)) || 0) + 1));
  const support = (step) => (votes.get(step - 1) || 0) + 2 * (votes.get(step) || 0) + (votes.get(step + 1) || 0);
  const dominant = [...votes.keys()].reduce((best, step) => (best === null || support(step) > support(best) ? step : best), null);
  return matches.filter((match) => Math.abs(getStep(match) - dominant) <= 1);
}

function countDistinctFeatures(matches) {
  return new Set(matches.map((match) => match.feature)).size;
}

function fitAxis(matches, source, target) {
  let sum = 0;
  let sumSource = 0;
  let sumTarget = 0;
  let sumSquares = 0;
  let sumProducts = 0;
  matches.forEach((match) => {
    sum += 1;
    sumSource += match[source];
    sumTarget += match[target];
    sumSquares += match[source] ** 2;
    sumProducts += match[source] * match[target];
  });
  const spread = sum * sumSquares - sumSource ** 2;
  if (spread < sum * sum * 100) return null;
  const scale = (sum * sumProducts - sumSource * sumTarget) / spread;
  return { scale, offset: (sumTarget - scale * sumSource) / sum };
}

function getScaleInliers(matches, model) {
  return matches.filter((match) => (
    Math.abs(match.ax * model.scaleX + model.offsetX - match.bx) <= match.tolerance
    && Math.abs(match.ay * model.scaleY + model.offsetY - match.by) <= match.tolerance
  ));
}

function estimateScaleModel(matches) {
  if (matches.length < MIN_INLIERS) return null;
  const random = createRandom(matches.length);
  let bestCount = 0;
  let bestModel = null;
  for (let iteration = 0; iteration < RANSAC_ITERATIONS; iteration += 1) {
    const first = matches[Math.floor(random() * matches.length)];
    const second = matches[Math.floor(random() * matches.length)];
    const deltaX = second.ax - first.ax;
    const deltaY = second.ay - first.ay;
    const length = deltaX * deltaX + deltaY * deltaY;
    if (length < 1600) continue;
    const scale = ((second.bx - first.bx) * deltaX + (second.by - first.by) * deltaY) / length;
    if (scale < 1 / MAX_SCALE || scale > MAX_SCALE) continue;
    if (Math.abs(Math.log2(scale / first.scale)) > 0.6 || Math.abs(Math.log2(scale / second.scale)) > 0.6) continue;
    const offsetX = first.bx - scale * first.ax;
    const offsetY = first.by - scale * first.ay;
    let count = 0;
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      if (Math.abs(match.ax * scale + offsetX - match.bx) > match.tolerance) continue;
      if (Math.abs(match.ay * scale + offsetY - match.by) > match.tolerance) continue;
      count += 1;
    }
    if (count > bestCount) {
      bestCount = count;
      bestModel = { scaleX: scale, scaleY: scale, offsetX, offsetY };
    }
  }
  if (!bestModel) return null;
  let inliers = getScaleInliers(matches, bestModel);
  for (let round = 0; round < 3; round += 1) {
    if (countDistinctFeatures(inliers) < MIN_INLIERS) return null;
    const horizontal = fitAxis(inliers, 'ax', 'bx');
    const vertical = fitAxis(inliers, 'ay', 'by');
    if (!horizontal && !vertical) return null;
    const scaleX = (horizontal || vertical).scale;
    const scaleY = (vertical || horizontal).scale;
    if (Math.abs(scaleX / scaleY - 1) > 0.04) return bestModel;
    bestModel = {
      scaleX,
      scaleY,
      offsetX: horizontal ? horizontal.offset : inliers.reduce((sum, match) => sum + match.bx - scaleX * match.ax, 0) / inliers.length,
      offsetY: vertical ? vertical.offset : inliers.reduce((sum, match) => sum + match.by - scaleY * match.ay, 0) / inliers.length,
    };
    inliers = getScaleInliers(matches, bestModel);
  }
  return bestModel;
}

function fitHomography(matches) {
  const normal = Array.from({ length: 8 }, () => new Float64Array(9));
  const rowX = new Float64Array(9);
  const rowY = new Float64Array(9);
  rowX[2] = 1;
  rowY[5] = 1;
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const x = match.ax / 1000;
    const y = match.ay / 1000;
    rowX[8] = match.bx / 1000;
    rowY[8] = match.by / 1000;
    rowX[0] = x;
    rowX[1] = y;
    rowX[6] = -x * rowX[8];
    rowX[7] = -y * rowX[8];
    rowY[3] = x;
    rowY[4] = y;
    rowY[6] = -x * rowY[8];
    rowY[7] = -y * rowY[8];
    for (let i = 0; i < 8; i += 1) {
      for (let j = 0; j < 9; j += 1) normal[i][j] += rowX[i] * rowX[j] + rowY[i] * rowY[j];
    }
  }
  const solution = solveLinearSystem(normal, 8);
  if (!solution) return null;
  const [a, b, c, d, e, f, g, h] = solution;
  return [a, b, c * 1000, d, e, f * 1000, g / 1000, h / 1000, 1];
}

function projectPoint(matrix, x, y) {
  const depth = matrix[6] * x + matrix[7] * y + matrix[8];
  return {
    x: (matrix[0] * x + matrix[1] * y + matrix[2]) / depth,
    y: (matrix[3] * x + matrix[4] * y + matrix[5]) / depth,
    depth,
  };
}

function getHomographyInliers(matches, matrix) {
  return matches.filter((match) => {
    const depth = matrix[6] * match.ax + matrix[7] * match.ay + matrix[8];
    const limit = match.tolerance * 1.5 * depth;
    return depth > 0.2
      && Math.abs(matrix[0] * match.ax + matrix[1] * match.ay + matrix[2] - match.bx * depth) <= limit
      && Math.abs(matrix[3] * match.ax + matrix[4] * match.ay + matrix[5] - match.by * depth) <= limit;
  });
}

function isPlausibleHomography(matrix, width, height) {
  const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => projectPoint(matrix, x, y));
  if (corners.some(({ depth }) => depth < 0.4 || depth > 2.5)) return false;
  return corners.every((corner, index) => {
    const next = corners[(index + 1) % 4];
    const afterNext = corners[(index + 2) % 4];
    return (next.x - corner.x) * (afterNext.y - next.y) - (next.y - corner.y) * (afterNext.x - next.x) > 0;
  });
}

function estimateHomography(matches, image) {
  if (countDistinctFeatures(matches) < MIN_HOMOGRAPHY_INLIERS) return null;
  const random = createRandom(matches.length + 1);
  let best = [];
  for (let iteration = 0; iteration < HOMOGRAPHY_ITERATIONS; iteration += 1) {
    const sample = Array.from({ length: 4 }, () => matches[Math.floor(random() * matches.length)]);
    const matrix = fitHomography(sample);
    if (!matrix || !isPlausibleHomography(matrix, image.width, image.height)) continue;
    const inliers = getHomographyInliers(matches, matrix);
    if (inliers.length > best.length) best = inliers;
  }
  let matrix = null;
  for (let round = 0; round < 3; round += 1) {
    if (countDistinctFeatures(best) < MIN_HOMOGRAPHY_INLIERS) return null;
    matrix = fitHomography(best);
    if (!matrix || !isPlausibleHomography(matrix, image.width, image.height)) return null;
    best = getHomographyInliers(matches, matrix);
  }
  return matrix;
}

function chooseLevel(image, ratio) {
  let index = 0;
  while (index < image.levels.length - 1 && 2 ** (index + 1) <= ratio * 1.05) index += 1;
  return { ...image.levels[index], factor: 2 ** index };
}

function invertScaleModel({ scaleX, scaleY, offsetX, offsetY }) {
  return { scaleX: 1 / scaleX, scaleY: 1 / scaleY, offsetX: -offsetX / scaleX, offsetY: -offsetY / scaleY };
}

function refineAlignment(frame, source, model) {
  const refined = { ...model };
  const level = chooseLevel(source, (model.scaleX + model.scaleY) / 2);
  const sample = (x, y) => samplePlane(level.smooth, level.width, level.height, (x + 0.5) / level.factor - 0.5, (y + 0.5) / level.factor - 0.5);
  const framePlane = frame.levels[0].smooth;
  for (let iteration = 0; iteration < 6; iteration += 1) {
    const normal = Array.from({ length: 4 }, () => new Float64Array(5));
    let used = 0;
    for (let index = 0; index < frame.anchors.length; index += 2) {
      const x = frame.anchors[index];
      const y = frame.anchors[index + 1];
      const u = x * refined.scaleX + refined.offsetX;
      const v = y * refined.scaleY + refined.offsetY;
      if (u < 1 || v < 1 || u > source.width - 2 || v > source.height - 2) continue;
      const stepX = refined.scaleX;
      const stepY = refined.scaleY;
      const gradientX = (sample(u + stepX, v) - sample(u - stepX, v)) / 2;
      const gradientY = (sample(u, v + stepY) - sample(u, v - stepY)) / 2;
      const residual = framePlane[y * frame.width + x] - sample(u, v);
      const weight = 1 / (1 + (residual / 12) ** 2);
      const row = [gradientX, (gradientX * x) / 1000, gradientY, (gradientY * y) / 1000];
      for (let i = 0; i < 4; i += 1) {
        for (let j = 0; j < 4; j += 1) normal[i][j] += weight * row[i] * row[j];
        normal[i][4] += weight * row[i] * residual;
      }
      used += 1;
    }
    if (used < 12) return model;
    for (let i = 0; i < 4; i += 1) normal[i][i] += 20;
    const update = solveLinearSystem(normal, 4);
    if (!update) return model;
    refined.offsetX += update[0] * refined.scaleX;
    refined.offsetY += update[2] * refined.scaleY;
    refined.scaleX *= 1 + update[1] / 1000;
    refined.scaleY *= 1 + update[3] / 1000;
    if (Math.abs(update[0]) + Math.abs(update[1]) + Math.abs(update[2]) + Math.abs(update[3]) < 0.02) break;
  }
  const drift = Math.max(
    Math.abs(refined.offsetX - model.offsetX),
    Math.abs(refined.offsetY - model.offsetY),
    Math.abs((refined.scaleX - model.scaleX) * frame.width + refined.offsetX - model.offsetX),
    Math.abs((refined.scaleY - model.scaleY) * frame.height + refined.offsetY - model.offsetY)
  );
  return drift > 12 * Math.max(1, model.scaleX) ? model : refined;
}

function toMatrix({ scaleX, scaleY, offsetX, offsetY }) {
  return [scaleX, 0, offsetX, 0, scaleY, offsetY, 0, 0, 1];
}

function createAxisSamples(length, scale, offset, sourceLength, level, levelLength, spread) {
  const samples = {
    first: length,
    last: -1,
    before: new Int32Array(length * 2),
    after: new Int32Array(length * 2),
    weight: new Float32Array(length * 2),
  };
  for (let index = 0; index < length; index += 1) {
    const position = index * scale + offset;
    if (position < -0.01 || position > sourceLength - 0.99) continue;
    samples.first = Math.min(samples.first, index);
    samples.last = index;
    for (let side = 0; side < 2; side += 1) {
      const shifted = (position + 0.5) / level.factor - 0.5 + (side ? spread : -spread);
      const bounded = Math.max(0, Math.min(levelLength - 1, shifted));
      samples.before[index * 2 + side] = Math.floor(bounded);
      samples.after[index * 2 + side] = Math.min(levelLength - 1, Math.floor(bounded) + 1);
      samples.weight[index * 2 + side] = bounded - Math.floor(bounded);
    }
  }
  return samples;
}

function warpAxisAligned(frame, source, matrix, level, spread) {
  const { width, height } = frame;
  const luma = new Uint8Array(width * height);
  const inside = new Uint8Array(width * height);
  const horizontal = createAxisSamples(width, matrix[0], matrix[2], source.width, level, level.width, spread);
  const vertical = createAxisSamples(height, matrix[4], matrix[5], source.height, level, level.height, spread);
  const sides = spread ? 2 : 1;
  const row = new Float32Array(level.width);
  for (let y = vertical.first; y <= vertical.last; y += 1) {
    const top = vertical.before[y * 2] * level.width;
    const bottom = vertical.after[y * 2] * level.width;
    const weight = vertical.weight[y * 2];
    const secondTop = vertical.before[y * 2 + 1] * level.width;
    const secondBottom = vertical.after[y * 2 + 1] * level.width;
    const secondWeight = vertical.weight[y * 2 + 1];
    for (let x = 0; x < level.width; x += 1) {
      const value = level.plane[top + x] * (1 - weight) + level.plane[bottom + x] * weight;
      row[x] = sides === 1
        ? value
        : (value + level.plane[secondTop + x] * (1 - secondWeight) + level.plane[secondBottom + x] * secondWeight) / 2;
    }
    for (let x = horizontal.first; x <= horizontal.last; x += 1) {
      const index = x * 2;
      let value = row[horizontal.before[index]] * (1 - horizontal.weight[index]) + row[horizontal.after[index]] * horizontal.weight[index];
      if (sides === 2) {
        value = (value + row[horizontal.before[index + 1]] * (1 - horizontal.weight[index + 1])
          + row[horizontal.after[index + 1]] * horizontal.weight[index + 1]) / 2;
      }
      luma[y * width + x] = value + 0.5;
      inside[y * width + x] = 1;
    }
  }
  return { luma: blurPlane(luma, width, height), inside };
}

function warpProjected(frame, source, matrix, level) {
  const { width, height } = frame;
  const luma = new Uint8Array(width * height);
  const inside = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const depth = matrix[6] * x + matrix[7] * y + matrix[8];
      const u = (matrix[0] * x + matrix[1] * y + matrix[2]) / depth;
      const v = (matrix[3] * x + matrix[4] * y + matrix[5]) / depth;
      if (!(u >= 0 && v >= 0 && u <= source.width - 1 && v <= source.height - 1)) continue;
      const index = y * width + x;
      inside[index] = 1;
      luma[index] = samplePlane(level.plane, level.width, level.height, (u + 0.5) / level.factor - 0.5, (v + 0.5) / level.factor - 0.5) + 0.5;
    }
  }
  return { luma: blurPlane(luma, width, height), inside };
}

function warpLuma(frame, source, matrix, ratio) {
  const level = chooseLevel(source, ratio);
  if (matrix[6] || matrix[7] || matrix[1] || matrix[3]) return warpProjected(frame, source, matrix, level);
  const remaining = ratio / level.factor;
  return warpAxisAligned(frame, source, matrix, level, remaining > 1.15 ? remaining / 4 : 0);
}

function getMeanChromaDifference(frame, source, matrix, x, y, size) {
  let cbDifference = 0;
  let crDifference = 0;
  let count = 0;
  for (let frameY = (y + 1) & ~1; frameY < y + size; frameY += 2) {
    for (let frameX = (x + 1) & ~1; frameX < x + size; frameX += 2) {
      const centerX = frameX + 0.5;
      const centerY = frameY + 0.5;
      const depth = matrix[6] * centerX + matrix[7] * centerY + matrix[8];
      const sourceX = ((matrix[0] * centerX + matrix[1] * centerY + matrix[2]) / depth - 0.5) / 2;
      const sourceY = ((matrix[3] * centerX + matrix[4] * centerY + matrix[5]) / depth - 0.5) / 2;
      const column = Math.min(frame.chromaWidth - 1, frameX >> 1);
      const index = Math.min(frame.chromaHeight - 1, frameY >> 1) * frame.chromaWidth + column;
      cbDifference += frame.cb[index] - samplePlane(source.cb, source.chromaWidth, source.chromaHeight, sourceX, sourceY);
      crDifference += frame.cr[index] - samplePlane(source.cr, source.chromaWidth, source.chromaHeight, sourceX, sourceY);
      count += 1;
    }
  }
  return Math.max(Math.abs(cbDifference), Math.abs(crDifference)) / count;
}

function describeBlock(count, sumA, sumB, squaresA, squaresB, products) {
  const deviationA = Math.sqrt(Math.max(0, squaresA / count - (sumA / count) ** 2));
  const deviationB = Math.sqrt(Math.max(0, squaresB / count - (sumB / count) ** 2));
  return {
    error: Math.sqrt(Math.max(0, squaresA + squaresB - 2 * products) / count),
    contrast: Math.max(deviationA, deviationB),
    contrastRatio: Math.min(deviationA, deviationB) / Math.max(1e-6, deviationA, deviationB),
    correlation: (products / count - (sumA * sumB) / (count * count)) / Math.max(1e-6, deviationA * deviationB),
    lumaDifference: Math.abs(sumA - sumB) / count,
  };
}

function measureShiftedBlock(framePlane, warpedPlane, width, x, y, shiftX, shiftY, blockSize) {
  let sumA = 0;
  let sumB = 0;
  let squaresA = 0;
  let squaresB = 0;
  let products = 0;
  for (let row = 0; row < blockSize; row += 1) {
    const indexA = (y + row) * width + x;
    const indexB = (y + row + shiftY) * width + x + shiftX;
    for (let column = 0; column < blockSize; column += 1) {
      const a = framePlane[indexA + column];
      const b = warpedPlane[indexB + column];
      sumA += a;
      sumB += b;
      squaresA += a * a;
      squaresB += b * b;
      products += a * b;
    }
  }
  return describeBlock(blockSize * blockSize, sumA, sumB, squaresA, squaresB, products);
}

function sumTiles(framePlane, warpedPlane, width, start, tileSize, columns, rows) {
  const sums = new Int32Array(columns * rows * 5);
  for (let row = 0; row < rows * tileSize; row += 1) {
    const tileRow = Math.floor(row / tileSize) * columns * 5;
    let index = (start + row) * width + start;
    for (let column = 0; column < columns; column += 1) {
      let sumA = 0;
      let sumB = 0;
      let squaresA = 0;
      let squaresB = 0;
      let products = 0;
      for (let offset = 0; offset < tileSize; offset += 1, index += 1) {
        const a = framePlane[index];
        const b = warpedPlane[index];
        sumA += a;
        sumB += b;
        squaresA += a * a;
        squaresB += b * b;
        products += a * b;
      }
      const target = tileRow + column * 5;
      sums[target] += sumA;
      sums[target + 1] += sumB;
      sums[target + 2] += squaresA;
      sums[target + 3] += squaresB;
      sums[target + 4] += products;
    }
  }
  return sums;
}

function findShiftedBlock(measure, direct, radius, isBetter, isSufficient) {
  let best = direct;
  for (let shiftY = -radius; shiftY <= radius; shiftY += 1) {
    for (let shiftX = -radius; shiftX <= radius; shiftX += 1) {
      if (isSufficient(best)) return best;
      const candidate = measure(shiftX, shiftY);
      if (isBetter(candidate, best)) best = candidate;
    }
  }
  return best;
}

function isBlockInside(inside, width, x, y, size) {
  const last = size - 1;
  return inside[y * width + x] && inside[y * width + x + last]
    && inside[(y + last) * width + x] && inside[(y + last) * width + x + last];
}

function isMisaligned(tiles, tileCount, isTileInside, options) {
  const count = options.stride * options.stride;
  let content = 0;
  let misaligned = 0;
  for (let tile = 0; tile < tileCount; tile += 1) {
    if (!isTileInside(tile)) continue;
    const first = tile * 5;
    const block = describeBlock(count, tiles[first], tiles[first + 1], tiles[first + 2], tiles[first + 3], tiles[first + 4]);
    if (block.contrast <= CONTENT_DEVIATION && block.lumaDifference <= options.minError) continue;
    content += 1;
    if (block.error / (block.contrast + options.contrastOffset) > options.misalignedError) misaligned += 1;
  }
  return misaligned > content * options.misalignedShare;
}

function measureBlocks(frame, source, matrix, ratio, options, measureAt) {
  const { width, height } = frame;
  const framePlane = frame.levels[0].smooth;
  const warped = warpLuma(frame, source, matrix, ratio);
  const { blockSize, stride, searchRadius } = options;
  const columns = Math.max(0, Math.floor((width - blockSize - 2 * searchRadius) / stride) + 1);
  const rows = Math.max(0, Math.floor((height - blockSize - 2 * searchRadius) / stride) + 1);
  const states = new Uint8Array(columns * rows);
  const tiles = sumTiles(framePlane, warped.luma, width, searchRadius, stride, columns + 1, rows + 1);
  const isTileInside = (tile) => isBlockInside(
    warped.inside,
    width,
    searchRadius + (tile % (columns + 1)) * stride,
    searchRadius + Math.floor(tile / (columns + 1)) * stride,
    stride
  );
  if (options.misalignedShare && isMisaligned(tiles, (columns + 1) * (rows + 1), isTileInside, options)) {
    return { states, columns, rows, offset: 0, stride, misaligned: true };
  }
  const sumBlock = (first, value) => {
    const below = first + (columns + 1) * 5;
    return tiles[first + value] + tiles[first + 5 + value] + tiles[below + value] + tiles[below + 5 + value];
  };
  for (let row = 0; row < rows; row += 1) {
    const y = searchRadius + row * stride;
    for (let column = 0; column < columns; column += 1) {
      const x = searchRadius + column * stride;
      if (!isBlockInside(warped.inside, width, x - searchRadius, y - searchRadius, blockSize + 2 * searchRadius)) continue;
      const first = (row * (columns + 1) + column) * 5;
      const direct = describeBlock(
        blockSize * blockSize,
        sumBlock(first, 0),
        sumBlock(first, 1),
        sumBlock(first, 2),
        sumBlock(first, 3),
        sumBlock(first, 4)
      );
      const measure = (shiftX, shiftY) => measureShiftedBlock(framePlane, warped.luma, width, x, y, shiftX, shiftY, blockSize);
      states[row * columns + column] = measureAt(row * columns + column, direct, measure, x, y);
    }
  }
  return { states, columns, rows, offset: searchRadius + blockSize / 2, stride };
}

function getQuantile(values, share) {
  if (!values.length) return 0;
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

function hasDifferentColor(frame, source, matrix, x, y, hasContent) {
  const options = EXACT_COMPARISON;
  const limit = hasContent ? options.maxChromaDifference : options.maxFlatChromaDifference;
  return getMeanChromaDifference(frame, source, matrix, x, y, options.blockSize) > limit;
}

function compareExactBlocks(frame, source, matrix, ratio) {
  const options = EXACT_COMPARISON;
  const suspects = [];
  const contentErrors = [];
  const getRelativeError = (block) => block.error / (block.contrast + options.contrastOffset);
  const blocks = measureBlocks(frame, source, matrix, ratio, options, (index, direct, measure, x, y) => {
    const block = findShiftedBlock(
      measure,
      direct,
      options.searchRadius,
      (candidate, best) => candidate.error < best.error,
      (best) => getRelativeError(best) < options.searchFrom || best.error < options.minError / 2
    );
    const relativeError = getRelativeError(block);
    const hasContent = block.contrast > CONTENT_DEVIATION;
    if (hasContent) contentErrors.push(relativeError);
    if (frame.cb && hasDifferentColor(frame, source, matrix, x, y, hasContent)) return DIFFERENT;
    if (block.error > options.minError && relativeError > options.minRelativeError) suspects.push({ index, relativeError });
    return hasContent ? SAME_CONTENT : SAME_FLAT;
  });
  const noise = getQuantile(contentErrors, options.noiseQuantile) * options.noiseFactor;
  const limit = Math.min(options.maxRelativeError, Math.max(options.minRelativeError, noise));
  suspects.forEach(({ index, relativeError }) => {
    if (relativeError > limit) blocks.states[index] = DIFFERENT;
  });
  return blocks;
}

function comparePerspectiveBlocks(frame, source, matrix, ratio) {
  const options = PERSPECTIVE_COMPARISON;
  const isSimilar = (block) => block.correlation >= options.minCorrelation
    && block.contrastRatio >= options.minContrastRatio
    && block.lumaDifference <= options.maxLumaDifference;
  return measureBlocks(frame, source, matrix, ratio, options, (index, direct, measure, x, y) => {
    if (direct.contrast <= PERSPECTIVE_CONTENT_DEVIATION) return SAME_FLAT;
    const block = findShiftedBlock(measure, direct, options.searchRadius, (candidate, best) => candidate.correlation > best.correlation, isSimilar);
    const similar = isSimilar(block)
      && (!frame.cb || getMeanChromaDifference(frame, source, matrix, x, y, options.blockSize) <= options.maxChromaDifference);
    return similar ? SAME_CONTENT : DIFFERENT;
  });
}

function getLargestDifference({ states, columns, rows }) {
  const visited = new Uint8Array(states.length);
  let largest = 0;
  for (let start = 0; start < states.length; start += 1) {
    if (states[start] !== DIFFERENT || visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    for (let position = 0; position < queue.length; position += 1) {
      const column = queue[position] % columns;
      const row = Math.floor(queue[position] / columns);
      for (let nextRow = Math.max(0, row - 1); nextRow <= Math.min(rows - 1, row + 1); nextRow += 1) {
        for (let nextColumn = Math.max(0, column - 1); nextColumn <= Math.min(columns - 1, column + 1); nextColumn += 1) {
          const next = nextRow * columns + nextColumn;
          if (states[next] !== DIFFERENT || visited[next]) continue;
          visited[next] = 1;
          queue.push(next);
        }
      }
    }
    largest = Math.max(largest, queue.length);
  }
  return largest;
}

function createCellSet(image) {
  return new Uint8Array(Math.ceil((image.columns * image.rows) / 8));
}

function addCell(cells, image, x, y) {
  const column = Math.floor(x / CELL_SIZE);
  const row = Math.floor(y / CELL_SIZE);
  if (column < 0 || row < 0 || column >= image.columns || row >= image.rows) return;
  const index = row * image.columns + column;
  cells[index >> 3] |= 1 << (index & 7);
}

function summarizeBlocks(frame, source, matrix, blocks) {
  const frameCells = createCellSet(frame);
  const sourceCells = createCellSet(source);
  const agreedFrame = createCellSet(frame);
  const agreedSource = createCellSet(source);
  const coveredFrame = createCellSet(frame);
  const coveredSource = createCellSet(source);
  let sameContent = 0;
  let different = 0;
  let compared = 0;
  blocks.states.forEach((state, index) => {
    if (state === OUTSIDE) return;
    compared += 1;
    const x = blocks.offset + (index % blocks.columns) * blocks.stride;
    const y = blocks.offset + Math.floor(index / blocks.columns) * blocks.stride;
    const point = projectPoint(matrix, x, y);
    if (state !== DIFFERENT) {
      addCell(agreedFrame, frame, x, y);
      addCell(agreedSource, source, point.x, point.y);
    }
    if (state === SAME_FLAT) return;
    addCell(coveredFrame, frame, x, y);
    addCell(coveredSource, source, point.x, point.y);
    if (state === DIFFERENT) {
      different += 1;
      return;
    }
    sameContent += 1;
    addCell(frameCells, frame, x, y);
    addCell(sourceCells, source, point.x, point.y);
  });
  const getShare = (cells, image) => Math.min(1, countCells(cells) / Math.max(1, image.contentCells));
  const frameArea = blocks.states.length ? compared / blocks.states.length : 0;
  return {
    frameCells,
    sourceCells,
    agreedFrame,
    agreedSource,
    sameContent,
    different,
    compared,
    frameArea,
    sameShare: sameContent + different ? sameContent / (sameContent + different) : Number(compared > 0),
    overlapShare: Math.min(frame.contentCells, source.contentCells) < MIN_STRUCTURED_CELLS
      ? frameArea
      : Math.max(getShare(coveredFrame, frame), getShare(coveredSource, source)),
    largestDifference: getLargestDifference(blocks),
  };
}

function createCoarseView(image) {
  if (image.levels.length < 2 || Math.min(image.levels[1].width, image.levels[1].height) < MIN_COARSE_EDGE) return null;
  return { width: image.levels[1].width, height: image.levels[1].height, levels: image.levels.slice(1) };
}

function toCoarseMatrix([a, b, c, d, e, f, g, h, i]) {
  const depth = i + (g + h) / 2;
  return [
    a - g / 2, b - h / 2, (c + (a + b) / 2 - depth / 2) / 2,
    d - g / 2, e - h / 2, (f + (d + e) / 2 - depth / 2) / 2,
    2 * g, 2 * h, depth,
  ];
}

function scaleBlocks(blocks, factor) {
  return { ...blocks, offset: blocks.offset * factor, stride: blocks.stride * factor };
}

function compareCoarsely(frame, source, model, ratio) {
  if (!frame.coarse || !source.coarse) return null;
  const coarseMatrix = toCoarseMatrix(toMatrix(model));
  const blocks = compareExactBlocks(frame.coarse, source.coarse, coarseMatrix, ratio);
  if (blocks.misaligned) return blocks;
  if (getLargestDifference(blocks) < OBVIOUS_DIFFERENCE_CLUSTER) return null;
  return scaleBlocks(blocks, 2);
}

function alignAndCompare(imageA, imageB, model) {
  const swapped = (model.scaleX + model.scaleY) / 2 > 1;
  const frame = swapped ? imageA : imageB;
  const source = swapped ? imageB : imageA;
  const initial = swapped ? model : invertScaleModel(model);
  const refined = refineAlignment(frame, source, initial);
  const ratio = (refined.scaleX + refined.scaleY) / 2;
  const matrix = toMatrix(refined);
  const blocks = compareCoarsely(frame, source, refined, ratio) || compareExactBlocks(frame, source, matrix, ratio);
  if (blocks.misaligned) return null;
  const summary = summarizeBlocks(frame, source, matrix, blocks);
  const { frameCells, sourceCells, agreedFrame, agreedSource, ...rest } = summary;
  return {
    ...rest,
    cellsA: swapped ? frameCells : sourceCells,
    cellsB: swapped ? sourceCells : frameCells,
    agreedA: swapped ? agreedFrame : agreedSource,
    agreedB: swapped ? agreedSource : agreedFrame,
  };
}

function estimatePerspective(imageB, matches) {
  const reversed = matches.map((match) => ({ ...match, ax: match.bx, ay: match.by, bx: match.ax, by: match.ay }));
  return estimateHomography(reversed, imageB);
}

function getAxisAlignedModel(matrix, { width, height }) {
  const topLeft = projectPoint(matrix, 0, 0);
  const bottomRight = projectPoint(matrix, width, height);
  const corners = [
    [projectPoint(matrix, width, 0), bottomRight.x, topLeft.y],
    [projectPoint(matrix, 0, height), topLeft.x, bottomRight.y],
  ];
  if (corners.some(([point, x, y]) => Math.hypot(point.x - x, point.y - y) > MAX_AXIS_DEVIATION)) return null;
  return invertScaleModel({
    scaleX: (bottomRight.x - topLeft.x) / width,
    scaleY: (bottomRight.y - topLeft.y) / height,
    offsetX: topLeft.x,
    offsetY: topLeft.y,
  });
}

function compareWithPerspective(imageA, imageB, matrix) {
  const topLeft = projectPoint(matrix, 0, 0);
  const bottomRight = projectPoint(matrix, imageB.width, imageB.height);
  const ratio = Math.hypot(bottomRight.x - topLeft.x, bottomRight.y - topLeft.y) / Math.hypot(imageB.width, imageB.height);
  const blocks = imageA.coarse && imageB.coarse
    ? scaleBlocks(comparePerspectiveBlocks(imageB.coarse, imageA.coarse, toCoarseMatrix(matrix), ratio), 2)
    : comparePerspectiveBlocks(imageB, imageA, matrix, ratio);
  const summary = summarizeBlocks(imageB, imageA, matrix, blocks);
  return {
    ...summary,
    cellsA: summary.sourceCells,
    cellsB: summary.frameCells,
    agreedA: summary.agreedSource,
    agreedB: summary.agreedFrame,
  };
}

function getDirectModel(imageA, imageB) {
  const scaleX = imageB.width / imageA.width;
  const scaleY = imageB.height / imageA.height;
  if (Math.abs(scaleX / scaleY - 1) > ASPECT_TOLERANCE) return null;
  return { scaleX, scaleY, offsetX: (scaleX - 1) / 2, offsetY: (scaleY - 1) / 2 };
}

function createPairResult(status, comparison) {
  return {
    status,
    cellsA: comparison?.cellsA || null,
    cellsB: comparison?.cellsB || null,
    agreedA: comparison?.agreedA || null,
    agreedB: comparison?.agreedB || null,
    coveredArea: comparison?.frameArea || 0,
  };
}

function rateExactComparison(comparison) {
  if (comparison.overlapShare < MIN_OVERLAP_SHARE) return createPairResult(PAIR_STATUS.DIFFERENT, comparison);
  if (comparison.largestDifference >= MIN_DIFFERENCE_CLUSTER) return createPairResult(PAIR_STATUS.DIFFERENT, comparison);
  return createPairResult(PAIR_STATUS.SAME, comparison);
}

function probeFeatures(featuresA, featuresB) {
  let probes = 0;
  for (let index = 0; index < featuresA.count; index += PROBE_STEP) {
    if (featuresA.bits[index] >= MIN_PROBE_BITS) probes += 1;
  }
  if (probes < MIN_PROBE_FEATURES) return { isConclusive: false, isRelated: true, matches: [] };
  const matches = findFeatureMatches(featuresA, featuresB, PROBE_STEP, PROBE_DISTANCE_RATIO)
    .filter((match) => featuresA.bits[match.feature] >= MIN_PROBE_BITS);
  return { isConclusive: true, isRelated: countDistinctFeatures(matches) >= probes * MIN_PROBE_SHARE, matches };
}

function isModelSupported(matches, model) {
  return countDistinctFeatures(getScaleInliers(matches, model)) >= countDistinctFeatures(matches) * MIN_MODEL_SUPPORT;
}

function findDirectModel(imageA, imageB, forward, backward) {
  const model = getDirectModel(imageA, imageB);
  if (!model || !forward.isConclusive || (backward && !backward.isConclusive)) return model;
  const isSupported = backward
    ? isModelSupported(backward.matches, invertScaleModel(model))
    : isModelSupported(forward.matches, model);
  return isSupported ? model : null;
}

export function compareImages(imageA, imageB) {
  const forward = probeFeatures(imageA.features, imageB.features);
  const backward = forward.isRelated ? null : probeFeatures(imageB.features, imageA.features);
  if (backward && !backward.isRelated) return createPairResult(PAIR_STATUS.NONE);

  const directModel = findDirectModel(imageA, imageB, forward, backward);
  const direct = directModel ? alignAndCompare(imageA, imageB, directModel) : null;
  if (direct && (direct.largestDifference < MIN_DIFFERENCE_CLUSTER || direct.sameShare >= DIRECT_ALIGNMENT_SHARE)) {
    return rateExactComparison(direct);
  }

  const matches = keepDominantScale(findFeatureMatches(imageA.features, imageB.features));
  const model = estimateScaleModel(matches);
  const aligned = model ? alignAndCompare(imageA, imageB, model) : null;
  if (aligned && aligned.compared && aligned.sameShare >= MIN_ALIGNED_SHARE) return rateExactComparison(aligned);

  const matrix = estimatePerspective(imageB, matches);
  if (!matrix) return createPairResult(PAIR_STATUS.NONE);
  const axisAlignedModel = getAxisAlignedModel(matrix, imageB);
  if (axisAlignedModel) {
    const comparison = alignAndCompare(imageA, imageB, axisAlignedModel);
    return comparison?.compared ? rateExactComparison(comparison) : createPairResult(PAIR_STATUS.NONE);
  }
  const perspective = compareWithPerspective(imageA, imageB, matrix);
  if (perspective.largestDifference <= MAX_PERSPECTIVE_DIFFERENCE_CLUSTER
    && 1 - perspective.sameShare <= MAX_PERSPECTIVE_DIFFERENCE_SHARE
    && perspective.overlapShare >= MIN_OVERLAP_SHARE) {
    return createPairResult(PAIR_STATUS.PERSPECTIVE, perspective);
  }
  return createPairResult(PAIR_STATUS.NONE);
}
