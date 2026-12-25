// Read a single set of WAV stems, one file at a time. ZIP32 only, in memory, no paths written.
import { STEM_COUNT, STEM_BYTES, addStem } from './mixer.js';
import { decodeWav, detectFormat } from './codecs.js';
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(a) {
  let c = 0xffffffff;
  for (let i = 0; i < a.length; i++) c = (c >>> 8) ^ crcTable[(c ^ a[i]) & 255];
  return (c ^ 0xffffffff) >>> 0;
}
function check(ok, reason = 'ZIP tidak valid atau tidak lengkap.') { if (!ok) throw new Error(reason); }
async function read(blob, start, n) {
  check(start >= 0 && n >= 0 && start + n <= blob.size);
  return new DataView(await blob.slice(start, start + n).arrayBuffer());
}
async function directory(blob) {
  check(blob && blob.size >= 22 && blob.size <= STEM_BYTES, 'Gunakan ZIP WAV, maksimal 512 MiB.');
  const n = Math.min(blob.size, 65557), end = await read(blob, blob.size - n, n);
  let pos = n - 22;
  while (pos >= 0 && !(end.getUint32(pos, true) === 0x06054b50 && pos + 22 + end.getUint16(pos + 20, true) === n)) pos--;
  check(pos >= 0);
  const num = end.getUint16(pos + 10, true), size = end.getUint32(pos + 12, true), off = end.getUint32(pos + 16, true);
  check(end.getUint32(pos + 4, true) === 0 && num === end.getUint16(pos + 8, true) && num <= 128 && size <= 1048576 && off + size <= blob.size - n + pos, 'Gunakan ZIP satu bagian, tanpa ZIP64.');
  const d = await read(blob, off, size), names = new Set(), files = [], decoder = new TextDecoder();
  let total = 0, p = 0;
  for (let i = 0; i < num; i++) {
    check(p + 46 <= size && d.getUint32(p, true) === 0x02014b50);
    const flags = d.getUint16(p + 8, true), method = d.getUint16(p + 10, true), crc = d.getUint32(p + 16, true);
    const packed = d.getUint32(p + 20, true), bytes = d.getUint32(p + 24, true), length = d.getUint16(p + 28, true), local = d.getUint32(p + 42, true);
    const next = p + 46 + length + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
    check(next <= size && length > 0 && length <= 1024);
    const path = decoder.decode(new Uint8Array(d.buffer, p + 46, length)).replaceAll('\\', '/'); p = next;
    const parts = path.split('/'), name = parts.at(-1);
    if (!name || parts.some((part) => part === '__MACOSX' || part.startsWith('._'))) continue;
    if (!/\.wav$/i.test(name)) {
      check(!/\.(aiff?|flac|mp3|m4a|ogg|opus|zip)$/i.test(name), 'ZIP hanya untuk satu set WAV. Ekstrak dulu bila ada format audio lain.');
      continue;
    }
    check(!parts.includes('..') && !path.startsWith('/') && !/[\u0000-\u001f]/.test(name));
    check(!names.has(name.toLowerCase()), 'Nama stem ganda. Pilih hanya satu set stem.');
    names.add(name.toLowerCase());
    check(!(flags & 1) && (method === 0 || method === 8), 'Gunakan ZIP Store atau Deflate, tanpa kata sandi.');
    total += bytes;
    check(bytes >= 44 && bytes <= 256*1024*1024 && total <= STEM_BYTES && packed > 0 && local + 30 + packed <= off, 'File WAV rusak atau terlalu besar untuk ZIP lokal.');
    files.push({ name, local, method, packed, bytes, crc, end: off });
  }
  check(files.length >= 2 && files.length <= STEM_COUNT, 'ZIP harus berisi 2–12 stem WAV, tanpa mix final.');
  return files;
}
async function unpack(blob, item) {
  const header = await read(blob, item.local, 30);
  check(header.getUint32(0, true) === 0x04034b50 && header.getUint16(8, true) === item.method && !(header.getUint16(6, true) & 1));
  const start = item.local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  check(start + item.packed <= item.end);
  let stream = blob.slice(start, start + item.packed).stream();
  if (item.method === 8) {
    try { stream = stream.pipeThrough(new DecompressionStream('deflate-raw')); }
    catch (_) { throw new Error('Browser ini belum mendukung ZIP Deflate. Ekstrak lalu pilih WAV.'); }
  }
  const dest = new Uint8Array(item.bytes), reader = stream.getReader(); let pos = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      check(pos + value.length <= dest.length); dest.set(value, pos); pos += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  check(pos === dest.length && crc32(dest) === item.crc && detectFormat(dest) === 'wav', 'CRC atau format WAV tidak valid: ' + item.name);
  return dest;
}
export async function readStemZip(blob, progress = () => {}) {
  const items = await directory(blob), tracks = [];
  for (const f of items) {
    progress(tracks.length, items.length);
    const maxPcmBytes = STEM_BYTES - tracks.reduce((n, t) => n + t.bytes, 0);
    addStem(tracks, decodeWav(await unpack(blob, f), { maxPcmBytes, maxChannels: 2 }), f.name);
  }
  return tracks;
}
