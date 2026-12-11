// GENERATED from Depthue Studio (src/lib/studio/files.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
import { zlibSync, zipSync, strToU8 } from "fflate";
import { trianglesToStl } from "@/lib/mesh";
import { buildRelief, flattenMesh, inspectMesh } from "./geometry";
import type { Recipe } from "./model";
const encoder = new TextEncoder();
const crcTable = new Uint32Array(256).map((_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(data.length + 12),
    view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(encoder.encode(type), 4);
  out.set(data, 8);
  view.setUint32(out.length - 4, crc(out.subarray(4, out.length - 4)));
  return out;
}
/** True 16-bit grayscale encoding of normalized float values, not an 8-bit canvas copy. */
export function png16(field: Float32Array, width: number, height: number) {
  const header = new Uint8Array(13);
  const h = new DataView(header.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  header[8] = 16;
  const raw = new Uint8Array(height * (width * 2 + 1));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = Math.round(
        Math.min(1, Math.max(0, field[y * width + x])) * 65535,
      );
      const i = y * (width * 2 + 1) + 1 + x * 2;
      raw[i] = value >>> 8;
      raw[i + 1] = value & 255;
    }
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
export function floatBytes(field: Float32Array) {
  const out = new Uint8Array(field.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < field.length; i++) view.setFloat32(i * 4, field[i], true);
  return out;
}
export function readFloat(bytes: ArrayBuffer) {
  if (bytes.byteLength % 4) throw new Error("Invalid depth file.");
  const data = new Float32Array(bytes.byteLength / 4),
    view = new DataView(bytes);
  for (let i = 0; i < data.length; i++) {
    data[i] = view.getFloat32(i * 4, true);
    if (!Number.isFinite(data[i]) || data[i] < 0 || data[i] > 1)
      throw new Error("Invalid depth value.");
  }
  return data;
}
export function productionPackage(
  field: Float32Array,
  width: number,
  height: number,
  recipe: Recipe,
  info: {
    title: string;
    version?: number;
    approval?: { reviewer: string; decidedAt: string; fingerprint: string };
  },
) {
  const mesh = buildRelief(field, width, height, recipe);
  const checks = inspectMesh(mesh, recipe);
  if (!checks.watertight)
    throw new Error("Mesh validation failed. Export stopped.");
  const manifest = {
    product: "Depthue Studio",
    formatVersion: 1,
    units: "millimeters",
    title: info.title,
    version: info.version ?? null,
    approval: info.approval ?? null,
    exportedAt: new Date().toISOString(),
    recipe,
    field: {
      width,
      height,
      encoding: "float32 little-endian",
      normalized: true,
      rowZero: "top",
      white: "raised",
      precisionNote:
        "A 16-bit encoding preserves available input precision; it does not add information to an 8-bit source.",
    },
    checks,
    manufacturingNote:
      "Closed mesh and base thickness are checked. Validate tool reach, minimum feature size, material and machine settings in your CAM or slicer. No toolpaths are included.",
  };
  let obj = "# Depthue Studio. Units: millimeters.\n";
  const lines: string[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3)
    lines.push(
      `v ${mesh.positions[i]} ${mesh.positions[i + 1]} ${mesh.positions[i + 2]}`,
    );
  for (let i = 0; i < mesh.indices.length; i += 3)
    lines.push(
      `f ${mesh.indices[i] + 1} ${mesh.indices[i + 1] + 1} ${mesh.indices[i + 2] + 1}`,
    );
  obj += lines.join("\n");
  return zipSync(
    {
      "relief.stl": new Uint8Array(
        trianglesToStl(
          flattenMesh(mesh),
          "Depthue Studio - millimeters",
        ),
      ),
      "relief.obj": strToU8(obj),
      "height-16bit.png": png16(field, width, height),
      "height.f32": floatBytes(field),
      "recipe.json": strToU8(JSON.stringify(manifest, null, 2)),
      "READ-ME.txt": strToU8(
        `Depthue Studio\n${info.approval ? "Customer-approved revision" : "DRAFT: no customer approval is included"}\n\nImport STL/OBJ in millimeters. PNG is 16-bit grayscale, white raised. height.f32 is row-major little-endian float32, normalized 0..1. Z = baseMm + value * reliefMm. Recipe and measured checks are in recipe.json. Inspect the model in your machine software before production. No toolpaths are included.\n`,
      ),
    },
    { level: 6 },
  );
}
