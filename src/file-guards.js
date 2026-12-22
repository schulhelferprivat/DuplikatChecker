const BYTES_PER_MIB = 1024 * 1024;

export const FILE_LIMITS = Object.freeze({
  IMAGE_MAX_PIXELS: 48 * 1024 * 1024,
  IMAGE_MAX_EDGE: 65_536,
  IMAGE_MATCH_EDGE: 1280,
  IMAGE_MATCH_MAX_COUNT: 260,
  IMAGE_MATCH_MEMORY_BYTES: 800 * BYTES_PER_MIB,
  ZIP_BYTES: 250 * BYTES_PER_MIB,
  ZIP_ENTRY_BYTES: 25 * BYTES_PER_MIB,
  ZIP_TOTAL_UNCOMPRESSED_BYTES: 300 * BYTES_PER_MIB,
  ZIP_MAX_ENTRIES: 2000,
  ZIP_MAX_COMPRESSION_RATIO: 200,
  ZIP_RATIO_CHECK_MIN_BYTES: BYTES_PER_MIB,
});

export const FILE_TIMEOUTS = Object.freeze({
  READ_MS: 15_000,
  ZIP_ANALYSIS_MS: 90_000,
  IMAGE_MATCH_MS: 300_000,
});

const ZIP_SIGNATURES = new Set(["504b0304", "504b0506", "504b0708"]);

function formatFileSize(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

function createFileValidationError(message) {
  const error = new Error(message);
  error.name = "FileValidationError";
  return error;
}

function withTimeout(task, timeoutMs, message = "Der Vorgang hat zu lange gedauert.", options = {}) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  const signal = options.signal || null;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (!ms) {
    return typeof task === "function" ? Promise.resolve().then(task) : Promise.resolve(task);
  }

  let timeoutId = 0;
  let abortHandler = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(message));
    }, ms);
    if (signal) {
      abortHandler = () => reject(createAbortError());
      signal.addEventListener("abort", abortHandler, { once: true });
    }
  });

  return Promise.race([
    typeof task === "function" ? Promise.resolve().then(task) : Promise.resolve(task),
    timeoutPromise,
  ]).finally(() => {
    clearTimeout(timeoutId);
    if (signal && abortHandler) {
      signal.removeEventListener("abort", abortHandler);
    }
  });
}

export async function readFileArrayBufferWithTimeout(file, options = {}) {
  if (!file || typeof file.arrayBuffer !== "function") {
    throw createFileValidationError("Datei konnte nicht gelesen werden.");
  }
  return withTimeout(
    () => file.arrayBuffer(),
    options.timeoutMs ?? FILE_TIMEOUTS.READ_MS,
    "Datei konnte nicht rechtzeitig gelesen werden.",
    { signal: options.signal }
  );
}

async function readFileHeader(file, byteLength = 8, options = {}) {
  if (!file || typeof file.slice !== "function") {
    throw createFileValidationError("Datei konnte nicht gelesen werden.");
  }
  const size = Math.max(0, Math.min(Number(file.size) || 0, byteLength));
  const buffer = await withTimeout(
    () => file.slice(0, size).arrayBuffer(),
    options.timeoutMs ?? FILE_TIMEOUTS.READ_MS,
    "Dateikopf konnte nicht rechtzeitig gelesen werden.",
    { signal: options.signal }
  );
  return new Uint8Array(buffer);
}

export function assertImageDimensionsAtMost(dimensions, label = "Bild") {
  const width = Math.floor(Number(dimensions?.width) || 0);
  const height = Math.floor(Number(dimensions?.height) || 0);
  if (width < 1 || height < 1) {
    throw createFileValidationError(`${label} konnte nicht gelesen werden.`);
  }
  if (width > FILE_LIMITS.IMAGE_MAX_EDGE || height > FILE_LIMITS.IMAGE_MAX_EDGE || width * height > FILE_LIMITS.IMAGE_MAX_PIXELS) {
    throw createFileValidationError(`${label} hat zu viele Bildpunkte. Maximal erlaubt: ${Math.round(FILE_LIMITS.IMAGE_MAX_PIXELS / 1_000_000)} Megapixel.`);
  }
  return { width, height };
}

function hasImageSignature(data, signature, offset = 0) {
  return data.length >= offset + signature.length && signature.every((value, index) => data[offset + index] === value);
}

function readAscii(data, start, length) {
  return String.fromCharCode(...data.subarray(start, start + length));
}

function hasAvifBrand(data) {
  if (data.length < 16 || readAscii(data, 4, 4) !== "ftyp") return false;
  const boxSize = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  const end = Math.min(boxSize, data.length);
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (["avif", "avis"].includes(readAscii(data, offset, 4))) return true;
  }
  return false;
}

function detectRasterImageType(data) {
  if (hasImageSignature(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (hasImageSignature(data, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || hasImageSignature(data, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif";
  if (hasImageSignature(data, [0x42, 0x4d])) return "image/bmp";
  if (hasImageSignature(data, [0x52, 0x49, 0x46, 0x46]) && hasImageSignature(data, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (hasImageSignature(data, [0xff, 0xd8])) return "image/jpeg";
  if (hasAvifBrand(data)) return "image/avif";
  return "";
}

function findBoxes(data, view, ranges, type, contentOffset = 0) {
  const matches = [];
  for (const { start, end } of ranges) {
    let offset = start;
    while (offset + 8 <= end) {
      let headerSize = 8;
      let size = view.getUint32(offset);
      if (size === 1) {
        if (offset + 16 > end) break;
        headerSize = 16;
        size = Number(view.getBigUint64(offset + 8));
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      if (readAscii(data, offset + 4, 4) === type) {
        matches.push({ start: offset + headerSize + contentOffset, end: offset + size });
      }
      offset += size;
    }
  }
  return matches;
}

function readAvifDimensions(data, view) {
  const file = [{ start: 0, end: data.length }];
  const meta = findBoxes(data, view, file, "meta", 4);
  const properties = findBoxes(data, view, findBoxes(data, view, meta, "iprp"), "ipco");
  const imageSizes = findBoxes(data, view, properties, "ispe", 4)
    .filter(({ start, end }) => start + 8 <= end)
    .map(({ start }) => ({ width: view.getUint32(start), height: view.getUint32(start + 4) }));
  const tracks = findBoxes(data, view, findBoxes(data, view, file, "moov"), "trak");
  const trackSizes = findBoxes(data, view, tracks, "tkhd")
    .filter(({ start, end }) => end - start >= 84)
    .map(({ end }) => ({ width: view.getUint16(end - 8), height: view.getUint16(end - 4) }));
  return [...imageSizes, ...trackSizes].reduce((largest, size) => (
    !largest || size.width * size.height > largest.width * largest.height ? size : largest
  ), null);
}

function isJpegStartOfFrameMarker(marker) {
  return (marker >= 0xc0 && marker <= 0xc3)
    || (marker >= 0xc5 && marker <= 0xc7)
    || (marker >= 0xc9 && marker <= 0xcb)
    || (marker >= 0xcd && marker <= 0xcf);
}

function isJpegStandaloneMarker(marker) {
  return marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7);
}

function readJpegDimensions(data, view) {
  let offset = 2;
  while (offset < data.length) {
    if (data[offset] !== 0xff) return null;
    while (offset < data.length && data[offset] === 0xff) offset += 1;
    if (offset >= data.length) return null;
    const marker = data[offset];
    offset += 1;
    if (marker === 0x00) return null;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (isJpegStandaloneMarker(marker)) continue;
    if (offset + 2 > data.length) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > data.length) return null;
    if (isJpegStartOfFrameMarker(marker)) {
      if (length < 8) return null;
      const componentCount = data[offset + 7];
      if (componentCount < 1 || length < 8 + 3 * componentCount) return null;
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += length;
  }
  return null;
}

export function readImageDimensions(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = detectRasterImageType(data);
  if (type === "image/png" && data.length >= 24) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (type === "image/gif" && data.length >= 10) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (type === "image/bmp" && data.length >= 26) {
    return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
  }
  if (type === "image/webp" && data.length >= 30) {
    const chunk = String.fromCharCode(...data.slice(12, 16));
    if (chunk === "VP8X") return { width: 1 + data[24] + (data[25] << 8) + (data[26] << 16), height: 1 + data[27] + (data[28] << 8) + (data[29] << 16) };
    if (chunk === "VP8L" && data.length >= 25) {
      const value = view.getUint32(21, true);
      return { width: 1 + (value & 0x3fff), height: 1 + ((value >>> 14) & 0x3fff) };
    }
    if (chunk === "VP8 " && data.length >= 30) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (type === "image/jpeg") return readJpegDimensions(data, view);
  if (type === "image/avif") return readAvifDimensions(data, view);
  return null;
}

export function exceedsZipCompressionRatio(compressedSize, uncompressedSize) {
  if (compressedSize == null || uncompressedSize == null) {
    return false;
  }
  const compressed = Number(compressedSize);
  const uncompressed = Number(uncompressedSize);
  if (!Number.isFinite(compressed) || !Number.isFinite(uncompressed)) {
    return false;
  }
  if (uncompressed <= FILE_LIMITS.ZIP_RATIO_CHECK_MIN_BYTES) {
    return false;
  }
  if (compressed <= 0) {
    return true;
  }
  return uncompressed / compressed > FILE_LIMITS.ZIP_MAX_COMPRESSION_RATIO;
}

function assertFileSizeAtMost(file, limitBytes, label) {
  const size = Number(file?.size);
  if (Number.isFinite(size) && size > limitBytes) {
    throw createFileValidationError(
      `${label} ist zu groß: max. ${formatFileSize(limitBytes)}.`
    );
  }
}

export async function validateZipFile(file, options = {}) {
  if (!file) {
    throw createFileValidationError("Bitte eine ZIP-Datei auswählen.");
  }
  assertFileSizeAtMost(file, options.maxBytes ?? FILE_LIMITS.ZIP_BYTES, "ZIP");
  const name = String(file.name || "");
  const type = String(file.type || "").trim().toLowerCase();
  const hasZipName = /\.zip$/i.test(name);
  const hasAllowedType = !type
    || type === "application/zip"
    || type === "application/x-zip-compressed"
    || type === "application/octet-stream";
  if (!hasZipName || !hasAllowedType) {
    throw createFileValidationError("Bitte eine gültige ZIP-Datei auswählen.");
  }
  await assertZipSignature(file, options);
  return file;
}

async function assertZipSignature(file, options = {}) {
  const header = await readFileHeader(file, 4, {
    timeoutMs: options.timeoutMs ?? FILE_TIMEOUTS.READ_MS,
    signal: options.signal,
  });
  const hex = Array.from(header).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (!ZIP_SIGNATURES.has(hex)) {
    throw createFileValidationError("Die Datei ist kein gültiger ZIP-Container.");
  }
}

function createAbortError() {
  try {
    return new DOMException("Der Vorgang wurde abgebrochen.", "AbortError");
  } catch (_error) {
    const error = new Error("Der Vorgang wurde abgebrochen.");
    error.name = "AbortError";
    return error;
  }
}
