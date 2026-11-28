// png-squeeze: losslessly re-encode 1280x720 RGBA screenshots into the smallest
// PNG the contest checker accepts.
//
// How it works, per instance:
//   1. Decode the stored input PNG (colour type 6, bit depth 8) with a small
//      from-scratch decoder: chunk walk, zlib inflate, all five PNG row
//      filters undone, expanded to RGBA.
//   2. Analyse the pixels in one pass: whether any alpha is below 255,
//      whether every pixel is grey (r == g == b), and whether the image uses
//      at most 256 distinct RGBA colours (palette-eligible).
//   3. Try the cheapest colour type the image allows and keep the smallest
//      file: palette (type 3, with tRNS when alpha varies) for flat images,
//      grey (type 0) or grey+alpha (type 4) for grey images, RGB (type 2)
//      when opaque, RGBA (type 6) otherwise. A grey image that is also
//      palette-eligible tries both and keeps the smaller.
//   4. For the chosen colour type, pick each row's filter by the classic
//      minimum-sum-of-absolute-values heuristic over all five filters,
//      computed in a single pass per row.
//   5. Deflate the filtered rows with several zlib settings (level 9 with
//      the default, filtered and RLE strategies, plus memLevel 9) and keep
//      the smallest stream.
//   6. Write only IHDR, PLTE, tRNS, IDAT and IEND, bit depth 8, no
//      interlace, each CRC correct, in a single IDAT chunk.
//
// Deterministic: no randomness, no clock, no network, no timestamps. The
// same input always produces byte-identical output. Only node:fs,
// node:path and node:zlib are used.
//
// Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** CRC-32 (ISO 3309, PNG's) table, built once. */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();

/** CRC-32 of bytes[start, end). */
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** One PNG chunk: length, type, data, CRC. */
function chunkOf(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** Assemble a complete PNG from its chunks. palette/trns are null when unused. */
function assemblePng(width, height, colourType, palette, trns, idat) {
  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts = [signature, chunkOf('IHDR', ihdr)];
  if (palette !== null) parts.push(chunkOf('PLTE', palette));
  if (trns !== null) parts.push(chunkOf('tRNS', trns));
  parts.push(chunkOf('IDAT', idat));
  parts.push(chunkOf('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** PNG's Paeth predictor. */
function paethPredictor(left, above, upLeft) {
  const p = left + above - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - above);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return above;
  return upLeft;
}

/** Samples per pixel, by colour type (bit depth 8). */
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Decode a PNG into RGBA. Handles colour types 0, 2, 3, 4 and 6 at bit depth 8,
 * non-interlaced, the forms the contest's inputs and this program's own
 * outputs take. Throws on anything else.
 */
function decodePng(bytes) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== signature[i]) throw new Error('not a PNG file');
  }
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  let palette = null;
  let trns = null;
  const idatParts = [];
  while (at + 8 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = v.getUint32(0);
      height = v.getUint32(4);
      if (data[8] !== 8) throw new Error('bit depth is not 8');
      colourType = data[9];
      if (!(colourType in CHANNELS)) throw new Error('unsupported colour type ' + colourType);
      if (data[12] !== 0) throw new Error('interlaced PNG');
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  let idatLength = 0;
  for (const p of idatParts) idatLength += p.length;
  const idat = new Uint8Array(idatLength);
  let off = 0;
  for (const p of idatParts) {
    idat.set(p, off);
    off += p.length;
  }
  const raw = inflateSync(idat);
  const bpp = CHANNELS[colourType];
  const rowBytes = width * bpp;
  if (raw.length !== height * (rowBytes + 1)) throw new Error('inflated size mismatch');
  const samples = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const rowIn = y * (rowBytes + 1) + 1;
    const rowOut = y * rowBytes;
    const prev = y > 0 ? samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    for (let x = 0; x < rowBytes; x++) {
      const cur = raw[rowIn + x];
      const left = x >= bpp ? samples[rowOut + x - bpp] : 0;
      const up = prev !== null ? prev[x] : 0;
      const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = (cur + left) & 0xff;
      else if (filter === 2) v = (cur + up) & 0xff;
      else if (filter === 3) v = (cur + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) v = (cur + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error('unknown filter ' + filter);
      samples[rowOut + x] = v;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  if (colourType === 3) {
    if (palette === null) throw new Error('palette PNG without PLTE');
    for (let i = 0, j = 0; i < samples.length; i += 1, j += 4) {
      const idx = samples[i];
      if (idx * 3 + 2 >= palette.length) throw new Error('palette index out of range');
      rgba[j] = palette[idx * 3];
      rgba[j + 1] = palette[idx * 3 + 1];
      rgba[j + 2] = palette[idx * 3 + 2];
      rgba[j + 3] = trns !== null && idx < trns.length ? trns[idx] : 255;
    }
  } else if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    for (let i = 0, j = 0; i < samples.length; i += 3, j += 4) {
      rgba[j] = samples[i];
      rgba[j + 1] = samples[i + 1];
      rgba[j + 2] = samples[i + 2];
      rgba[j + 3] = 255;
    }
  } else if (colourType === 0) {
    for (let i = 0, j = 0; i < samples.length; i += 1, j += 4) {
      rgba[j] = samples[i];
      rgba[j + 1] = samples[i];
      rgba[j + 2] = samples[i];
      rgba[j + 3] = 255;
    }
  } else {
    for (let i = 0, j = 0; i < samples.length; i += 2, j += 4) {
      rgba[j] = samples[i];
      rgba[j + 1] = samples[i];
      rgba[j + 2] = samples[i];
      rgba[j + 3] = samples[i + 1];
    }
  }
  return { width, height, rgba };
}

/**
 * One pass over the pixels: whether any alpha is below 255, whether every
 * pixel is grey, and the palette (at most 256 distinct RGBA colours, in
 * first-seen order) when the image qualifies for one.
 */
function analyse(rgba) {
  let hasAlpha = false;
  let isGrey = true;
  const indexOf = new Map();
  const palette = [];
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (a !== 255) hasAlpha = true;
    if (r !== g || g !== b) isGrey = false;
    if (indexOf.size <= 256) {
      const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
      if (!indexOf.has(key)) {
        indexOf.set(key, palette.length);
        palette.push([r, g, b, a]);
      }
    }
  }
  return {
    hasAlpha,
    isGrey,
    palette: indexOf.size <= 256 ? { entries: palette, indexOf } : null,
  };
}

/** Filter strategies worth trying; the smallest deflated result wins. */
const FILTER_STRATEGIES = ['none', 'sub', 'up', 'paeth', 'adaptive'];

/**
 * Filter every row of `samples` (width x height x bpp bytes) with one
 * strategy: a fixed filter on every row ('none', 'sub', 'up' or 'paeth'),
 * or 'adaptive', which picks each row's filter by the minimum sum of
 * absolute values of the filtered bytes as signed bytes. The magnitude
 * heuristic alone often loses to a fixed filter (a filter that shrinks
 * magnitudes can still break the long runs deflate exploits), so the caller
 * tries several strategies and keeps the smallest file.
 */
function filterRows(samples, width, height, bpp, strategy) {
  const rowBytes = width * bpp;
  const out = new Uint8Array(height * (rowBytes + 1));
  const fixed = strategy === 'none' ? 0 : strategy === 'sub' ? 1 : strategy === 'up' ? 2 : strategy === 'paeth' ? 4 : -1;
  for (let y = 0; y < height; y++) {
    const row = samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    let best = fixed;
    if (best < 0) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let s3 = 0;
      let s4 = 0;
      for (let x = 0; x < rowBytes; x++) {
        const cur = row[x];
        const left = x >= bpp ? row[x - bpp] : 0;
        const up = prev !== null ? prev[x] : 0;
        const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
        const f0 = cur;
        const f1 = (cur - left) & 0xff;
        const f2 = (cur - up) & 0xff;
        const f3 = (cur - ((left + up) >> 1)) & 0xff;
        const f4 = (cur - paethPredictor(left, up, upLeft)) & 0xff;
        s0 += f0 < 128 ? f0 : 256 - f0;
        s1 += f1 < 128 ? f1 : 256 - f1;
        s2 += f2 < 128 ? f2 : 256 - f2;
        s3 += f3 < 128 ? f3 : 256 - f3;
        s4 += f4 < 128 ? f4 : 256 - f4;
      }
      best = 0;
      let bestScore = s0;
      if (s1 < bestScore) { best = 1; bestScore = s1; }
      if (s2 < bestScore) { best = 2; bestScore = s2; }
      if (s3 < bestScore) { best = 3; bestScore = s3; }
      if (s4 < bestScore) { best = 4; bestScore = s4; }
    }
    const outAt = y * (rowBytes + 1);
    out[outAt] = best;
    for (let x = 0; x < rowBytes; x++) {
      const cur = row[x];
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev !== null ? prev[x] : 0;
      const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
      let v;
      if (best === 0) v = cur;
      else if (best === 1) v = (cur - left) & 0xff;
      else if (best === 2) v = (cur - up) & 0xff;
      else if (best === 3) v = (cur - ((left + up) >> 1)) & 0xff;
      else v = (cur - paethPredictor(left, up, upLeft)) & 0xff;
      out[outAt + 1 + x] = v;
    }
  }
  return out;
}

/** zlib settings worth trying; the smallest stream wins. */
const ZLIB_TRIES = [
  { level: 9, strategy: 0 },
  { level: 9, strategy: 1 },
  { level: 9, strategy: 3 },
  { level: 9, strategy: 0, memLevel: 9 },
];

/**
 * Build the sample stream and palette chunks for one colour type.
 * paletteOrder is 'first' (palette entries in first-seen order) or 'luma'
 * (entries sorted by luminance, so neighbouring indices hold similar
 * colours and the index stream filters better); only colour type 3 uses
 * it. Returns { samples, bpp, palette, trns }.
 */
function buildSamples(rgba, width, height, info, colourType, paletteOrder) {
  const pixels = width * height;
  let samples;
  let bpp;
  let palette = null;
  let trns = null;
  if (colourType === 3) {
    bpp = 1;
    samples = new Uint8Array(pixels);
    let entries = info.palette.entries;
    let remap = null;
    if (paletteOrder === 'luma') {
      const order = entries.map((e, i) => i).sort((a, b) => {
        const la = 0.299 * entries[a][0] + 0.587 * entries[a][1] + 0.114 * entries[a][2];
        const lb = 0.299 * entries[b][0] + 0.587 * entries[b][1] + 0.114 * entries[b][2];
        if (la !== lb) return la - lb;
        if (entries[a][0] !== entries[b][0]) return entries[a][0] - entries[b][0];
        if (entries[a][1] !== entries[b][1]) return entries[a][1] - entries[b][1];
        if (entries[a][2] !== entries[b][2]) return entries[a][2] - entries[b][2];
        if (entries[a][3] !== entries[b][3]) return entries[a][3] - entries[b][3];
        return a - b;
      });
      remap = new Uint8Array(entries.length);
      order.forEach((oldI, newI) => { remap[oldI] = newI; });
      entries = order.map((i) => entries[i]);
    }
    for (let i = 0; i < pixels; i++) {
      const key = (((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>> 0);
      const v = info.palette.indexOf.get(key);
      samples[i] = remap !== null ? remap[v] : v;
    }
    palette = new Uint8Array(entries.length * 3);
    for (let e = 0; e < entries.length; e++) {
      palette[e * 3] = entries[e][0];
      palette[e * 3 + 1] = entries[e][1];
      palette[e * 3 + 2] = entries[e][2];
    }
    let lastAlpha = -1;
    for (let e = 0; e < entries.length; e++) {
      if (entries[e][3] !== 255) lastAlpha = e;
    }
    if (lastAlpha >= 0) {
      trns = new Uint8Array(lastAlpha + 1);
      for (let e = 0; e <= lastAlpha; e++) trns[e] = entries[e][3];
    }
  } else if (colourType === 0) {
    bpp = 1;
    samples = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) samples[i] = rgba[i * 4];
  } else if (colourType === 4) {
    bpp = 2;
    samples = new Uint8Array(pixels * 2);
    for (let i = 0; i < pixels; i++) {
      samples[i * 2] = rgba[i * 4];
      samples[i * 2 + 1] = rgba[i * 4 + 3];
    }
  } else if (colourType === 2) {
    bpp = 3;
    samples = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
  } else {
    bpp = 4;
    samples = rgba;
  }
  return { samples, bpp, palette, trns };
}

/**
 * Encode the image as one colour type (and palette order) and return the
 * finished PNG bytes. Every filter strategy is tried once at zlib level 9;
 * the winner is then re-deflated with the remaining zlib settings, and the
 * smallest stream wins.
 */
function encodeAs(rgba, width, height, info, colourType, paletteOrder) {
  const built = buildSamples(rgba, width, height, info, colourType, paletteOrder);
  let bestFiltered = null;
  let bestIdat = null;
  for (const strategy of FILTER_STRATEGIES) {
    const filtered = filterRows(built.samples, width, height, built.bpp, strategy);
    const compressed = deflateSync(filtered, ZLIB_TRIES[0]);
    if (bestIdat === null || compressed.length < bestIdat.length) {
      bestIdat = compressed;
      bestFiltered = filtered;
    }
  }
  for (let t = 1; t < ZLIB_TRIES.length; t++) {
    const compressed = deflateSync(bestFiltered, ZLIB_TRIES[t]);
    if (compressed.length < bestIdat.length) bestIdat = compressed;
  }
  return assemblePng(width, height, colourType, built.palette, built.trns, new Uint8Array(bestIdat));
}

/** The (colour type, palette order) variants worth trying for this image. */
function candidateVariants(info) {
  if (info.palette !== null) {
    const list = [[3, 'first'], [3, 'luma']];
    if (info.isGrey) list.push([info.hasAlpha ? 4 : 0, 'first']);
    return list;
  }
  if (info.isGrey) return [[info.hasAlpha ? 4 : 0, 'first']];
  return [[info.hasAlpha ? 6 : 2, 'first']];
}

/** Compress one instance and return its PNG bytes. */
function squeezeOne(inputBytes) {
  const image = decodePng(new Uint8Array(inputBytes));
  const info = analyse(image.rgba);
  let best = null;
  for (const [colourType, paletteOrder] of candidateVariants(info)) {
    const png = encodeAs(image.rgba, image.width, image.height, info, colourType, paletteOrder);
    if (best === null || png.length < best.length) best = png;
  }
  return best;
}

/**
 * Self-check: decode the answer just written to disk with this program's
 * own decoder and confirm it holds exactly the input's pixels, at the same
 * dimensions, and in fewer bytes than the stored input. Throws on any
 * mismatch, so a bad answer fails loudly instead of being submitted
 * silently.
 */
function verifyWritten(inputBytes, outputPath) {
  const input = decodePng(new Uint8Array(inputBytes));
  const written = new Uint8Array(readFileSync(outputPath));
  const output = decodePng(written);
  if (output.width !== input.width || output.height !== input.height) {
    throw new Error(outputPath + ': dimensions changed');
  }
  for (let i = 0; i < input.rgba.length; i++) {
    if (output.rgba[i] !== input.rgba[i]) {
      throw new Error(outputPath + ': pixel ' + Math.floor(i / 4) + ' differs');
    }
  }
  if (written.length >= inputBytes.length) {
    throw new Error(outputPath + ': not smaller than the input');
  }
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const inputPath = join(INPUT_DIR, id, 'image.png');
  const input = readFileSync(inputPath);
  const output = squeezeOne(input);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  const outputPath = join(OUTPUT_DIR, id, 'image.png');
  writeFileSync(outputPath, output);
  verifyWritten(input, outputPath);
  console.log(id + ': ' + input.length + ' -> ' + output.length + ' bytes');
}
