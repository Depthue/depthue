/**
 * A PNG to a grey height field from 0 (black) to 1 (white), for `relief`.
 * Grey, grey with alpha, RGB, RGBA and palette images at every bit depth the
 * format allows, not interlaced. Colour becomes brightness (Rec. 709 weights);
 * transparent pixels count as black. The browser decodes images with a canvas,
 * which Node does not have, so this small reader lives here.
 */
import { unzlibSync } from "fflate";
import { UsageError } from "./params";

export type HeightField = { field: Float32Array; width: number; height: number; bitDepth: number; colour: string };

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const COLOUR: Record<number, string> = { 0: "grey", 2: "RGB", 3: "palette", 4: "grey with alpha", 6: "RGBA" };

export function decodePng(bytes: Uint8Array, maxSide: number): HeightField {
  if (bytes.length < 45 || !SIGNATURE.every((v, i) => bytes[i] === v)) throw new UsageError("The image is not a PNG. Save the height map as a PNG.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, bitDepth = 0, colourType = -1, interlace = 0;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const data: Uint8Array[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    if (length > bytes.length - at - 12) throw new UsageError("The PNG is cut short.");
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      bitDepth = bytes[at + 16];
      colourType = bytes[at + 17];
      interlace = bytes[at + 20];
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!width || !height || !(colourType in CHANNELS)) throw new UsageError("The PNG header is damaged.");
  if (width > maxSide || height > maxSide) throw new UsageError(`The image is ${width} x ${height} pixels. Use at most ${maxSide} on each side.`);
  if (width < 16 || height < 16) throw new UsageError(`The image is ${width} x ${height} pixels. Use at least 16 on each side.`);
  if (interlace) throw new UsageError("The PNG is interlaced. Save it again without interlacing.");
  const allowed = colourType === 0 ? [1, 2, 4, 8, 16] : colourType === 3 ? [1, 2, 4, 8] : [8, 16];
  if (!allowed.includes(bitDepth)) throw new UsageError(`The PNG has a bit depth of ${bitDepth}, which its colour type does not allow.`);
  if (colourType === 3 && !palette) throw new UsageError("The PNG uses a palette but has none.");

  const total = data.reduce((n, d) => n + d.length, 0);
  const joined = new Uint8Array(total);
  let o = 0;
  for (const d of data) {
    joined.set(d, o);
    o += d.length;
  }
  const channels = CHANNELS[colourType];
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const pixelBytes = Math.max(1, bitsPerPixel >> 3);
  const expected = (stride + 1) * height;
  let raw: Uint8Array;
  try {
    raw = unzlibSync(joined, { out: new Uint8Array(expected) });
  } catch {
    throw new UsageError("The PNG's image data is damaged.");
  }
  if (raw.length < expected) throw new UsageError("The PNG's image data is cut short.");

  // Undo the per-row filters in place.
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const up = y ? rows.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= pixelBytes ? row[x - pixelBytes] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= pixelBytes ? up[x - pixelBytes] : 0;
      let v = src[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new UsageError("The PNG uses a row filter this reader does not know.");
      row[x] = v & 255;
    }
  }

  const max = (1 << bitDepth) - 1;
  const sample = (y: number, index: number): number => {
    if (bitDepth === 16) return (rows[y * stride + index * 2] << 8) | rows[y * stride + index * 2 + 1];
    if (bitDepth === 8) return rows[y * stride + index];
    const bit = index * bitDepth;
    return (rows[y * stride + (bit >> 3)] >> (8 - bitDepth - (bit & 7))) & max;
  };
  const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const field = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let value: number;
      if (colourType === 0) value = sample(y, x) / max;
      else if (colourType === 4) value = (sample(y, x * 2) / max) * (sample(y, x * 2 + 1) / max);
      else if (colourType === 2) value = luma(sample(y, x * 3), sample(y, x * 3 + 1), sample(y, x * 3 + 2)) / max;
      else if (colourType === 6) value = (luma(sample(y, x * 4), sample(y, x * 4 + 1), sample(y, x * 4 + 2)) / max) * (sample(y, x * 4 + 3) / max);
      else {
        const i = sample(y, x);
        const p = palette!;
        if (i * 3 + 2 >= p.length) throw new UsageError("The PNG points at a palette colour that does not exist.");
        const alpha = transparency && i < transparency.length ? transparency[i] / 255 : 1;
        value = (luma(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]) / 255) * alpha;
      }
      field[y * width + x] = Math.min(1, Math.max(0, value));
    }
  return { field, width, height, bitDepth, colour: COLOUR[colourType] };
}
