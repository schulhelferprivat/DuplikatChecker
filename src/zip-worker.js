import { FILE_LIMITS, exceedsZipCompressionRatio } from "./file-guards.js";
import "./vendor/jszip/3.10.2/jszip.min.js";

async function readEntry(entry, maxBytes, total) {
  const stream = entry.internalStream("uint8array");
  const chunks = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (error) => {
      if (done) return;
      done = true;
      try { stream.pause(); } catch (_error) {}
      reject(error);
    };
    stream.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes || total + size > FILE_LIMITS.ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        fail(new Error("Das ZIP ist entpackt zu groß."));
        return;
      }
      chunks.push(chunk);
    }).on("error", fail).on("end", () => {
      if (done) return;
      done = true;
      const output = new Uint8Array(size);
      let offset = 0;
      chunks.forEach((chunk) => { output.set(chunk, offset); offset += chunk.length; });
      resolve(output);
    }).resume();
  });
}

function imageMime(name) {
  if (/\.(jpe?g|jfif|pjpeg|pjp)$/i.test(name)) return "image/jpeg";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  if (/\.gif$/i.test(name)) return "image/gif";
  if (/\.bmp$/i.test(name)) return "image/bmp";
  if (/\.avif$/i.test(name)) return "image/avif";
  if (/\.svg$/i.test(name)) return "image/svg+xml";
  return "";
}

async function readZipRecords(data) {
  const archive = await globalThis.JSZip.loadAsync(data);
  const entries = Object.values(archive.files || {}).filter((entry) => entry && !entry.dir);
  if (!entries.length) throw new Error("Das ZIP enthält keine Dateien.");
  if (entries.length > FILE_LIMITS.ZIP_MAX_ENTRIES) throw new Error(`Das ZIP enthält zu viele Dateien. Maximal erlaubt: ${FILE_LIMITS.ZIP_MAX_ENTRIES}.`);
  const records = [];
  let total = 0;
  for (const entry of entries) {
    const compressed = Number(entry?._data?.compressedSize);
    const output = await readEntry(entry, FILE_LIMITS.ZIP_ENTRY_BYTES, total);
    if (Number.isFinite(compressed) && exceedsZipCompressionRatio(compressed, output.byteLength)) throw new Error(`"${entry.name}" ist verdächtig stark komprimiert.`);
    total += output.byteLength;
    const mime = imageMime(entry.name);
    records.push({ name: entry.name, size: output.byteLength, mime, data: mime ? output : null });
  }
  return records;
}

self.onmessage = async ({ data }) => {
  try {
    const records = await readZipRecords(data);
    const transfer = records.filter((record) => record.data).map((record) => record.data.buffer);
    self.postMessage({ type: "result", records }, transfer);
  } catch (error) {
    self.postMessage({ type: "error", message: error?.message || "Die ZIP-Analyse ist fehlgeschlagen." });
  }
};
