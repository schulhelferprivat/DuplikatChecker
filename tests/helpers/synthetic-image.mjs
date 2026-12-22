import { createRandom } from '../../src/image-features.js';

export function createSyntheticImage({ seed = 1, width = 640, height = 480, changes = [] } = {}) {
  const random = createRandom(seed);
  const luma = new Uint8Array(width * height).fill(245);
  const fillRectangle = ({ x, y, columns, rows, value }) => {
    for (let row = y; row < Math.min(height, y + rows); row += 1) {
      luma.fill(value, row * width + x, row * width + Math.min(width, x + columns));
    }
  };
  for (let index = 0; index < 260; index += 1) {
    fillRectangle({
      x: Math.floor(random() * (width - 30)),
      y: Math.floor(random() * (height - 20)),
      columns: 4 + Math.floor(random() * 26),
      rows: 3 + Math.floor(random() * 16),
      value: Math.floor(random() * 230),
    });
  }
  changes.forEach(fillRectangle);
  return addNeutralChroma({ width, height, luma });
}

export function cropImage(image, { x, y, width, height }) {
  const luma = new Uint8Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const start = (y + row) * image.width + x;
    luma.set(image.luma.subarray(start, start + width), row * width);
  }
  return addNeutralChroma({ width, height, luma });
}

function addNeutralChroma(image) {
  const chromaWidth = image.width >> 1;
  const chromaHeight = image.height >> 1;
  return {
    ...image,
    chromaWidth,
    chromaHeight,
    cb: new Uint8Array(chromaWidth * chromaHeight).fill(128),
    cr: new Uint8Array(chromaWidth * chromaHeight).fill(128),
  };
}
