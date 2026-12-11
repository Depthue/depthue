// GENERATED from Depthue Studio (src/lib/mesh-export.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Engine of the STL file converter and its landing pages (OBJ to STL, STL to
 * OBJ, STL to 3MF, GLB to STL).
 *
 * Readers turn STL, OBJ, glTF/GLB, PLY and zipped bundles of them into
 * triangle soups (Float32Array, 9 floats per triangle, the shape src/lib/mesh.ts
 * uses) in the file's own units and axes. `plan` maps every part to
 * millimetres with Z up, the slicer convention, and lays the assembly out.
 * Writers then convert to each format's convention (glTF: metres, Y up) and
 * produce STL, OBJ, GLB, PLY or 3MF. 3MF input is read on the main thread with
 * readThreeMf, which needs DOMParser.
 *
 * The module is also the converter's Web Worker. Loaded with
 * `new Worker(new URL("../../lib/mesh-export.ts", import.meta.url))` it answers
 * `handle()` requests, so reading a two million triangle file or writing its
 * 3MF never blocks the page. Everything else is plain functions that run the
 * same on the main thread, in the worker or in Node (the tests).
 */
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { unzipSync, zipSync } from "fflate";
import { edgeReport, trianglesToStl, weld, type EdgeReport } from "./mesh";
import { writeThreeMf } from "./threemf";
import { cadFormat, readCad, writeStep } from "./cad-step";

export type InputFormat = "stl" | "obj" | "glb" | "gltf" | "ply" | "3mf" | "step" | "iges";
export type OutputFormat = "stl" | "obj" | "glb" | "ply" | "3mf" | "step";
export type Unit = "mm" | "cm" | "m" | "in";
export type UpAxis = "z" | "y";
export type Vec3 = [number, number, number];
export type Bounds = { min: Vec3; max: Vec3 };

export const UNIT_MM: Record<Unit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };
export const UNIT_NAME: Record<Unit, string> = { mm: "millimetres", cm: "centimetres", m: "metres", in: "inches" };

/** Units and up axis each format uses by convention. glTF fixes both in its spec; the others are habits. */
export const FORMAT_DEFAULTS: Record<InputFormat, { unit: Unit; up: UpAxis }> = {
  stl: { unit: "mm", up: "z" },
  "3mf": { unit: "mm", up: "z" },
  ply: { unit: "mm", up: "z" },
  obj: { unit: "mm", up: "y" },
  glb: { unit: "m", up: "y" },
  gltf: { unit: "m", up: "y" },
  // OpenCascade converts the file's own unit to millimetres while reading.
  step: { unit: "mm", up: "z" },
  iges: { unit: "mm", up: "z" },
};

export const FORMAT_LABEL: Record<InputFormat | OutputFormat, string> = {
  stl: "STL",
  obj: "OBJ",
  glb: "GLB",
  gltf: "glTF",
  ply: "PLY",
  "3mf": "3MF",
  step: "STEP",
  iges: "IGES",
};

export const MIME: Record<OutputFormat | "zip", string> = {
  stl: "model/stl",
  obj: "model/obj",
  glb: "model/gltf-binary",
  ply: "application/octet-stream",
  "3mf": "model/3mf",
  step: "model/step",
  zip: "application/zip",
};

/** What a file name says it is. `bin` is the data half of a .gltf; `zip` may hold several models. */
export function inputFormat(name: string): InputFormat | "zip" | "bin" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "zip" || ext === "bin") return ext;
  const cad = cadFormat(name);
  if (cad) return cad;
  return ext === "stl" || ext === "obj" || ext === "glb" || ext === "gltf" || ext === "ply" || ext === "3mf" ? ext : null;
}

export type ParsedPart = { name: string; triangles: Float32Array; bounds: Bounds };
export type ParsedFile = {
  name: string;
  format: InputFormat;
  parts: ParsedPart[];
  warnings: string[];
  /** The format's convention; the converter may still guess another unit from the size. */
  unit: Unit;
  up: UpAxis;
};

/** File names safe for downloads and zip entries. */
export function safeName(name: string) {
  return name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "model";
}

function stemOf(name: string) {
  return (name.split(/[\\/]/).pop() ?? name).replace(/\.[^.]+$/, "") || "model";
}

/* ------------------------------------------------------------------ */
/* Growable typed lists                                                */
/* ------------------------------------------------------------------ */

class FloatList {
  data: Float32Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity);
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) {
      const next = new Float32Array(this.data.length * 2 + 3);
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }
    const d = this.data;
    const n = this.length;
    d[n] = a;
    d[n + 1] = b;
    d[n + 2] = c;
    this.length = n + 3;
  }
  toArray() {
    return this.data.slice(0, this.length);
  }
}

class IntList {
  data: Int32Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Int32Array(capacity);
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) {
      const next = new Int32Array(this.data.length * 2 + 3);
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }
    const d = this.data;
    const n = this.length;
    d[n] = a;
    d[n + 1] = b;
    d[n + 2] = c;
    this.length = n + 3;
  }
}

/* ------------------------------------------------------------------ */
/* Bounds and transforms                                               */
/* ------------------------------------------------------------------ */

export function boundsOf(points: ArrayLike<number>): Bounds {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return { min: [x0, y0, z0], max: [x1, y1, z1] };
}

export function boundsSize(b: Bounds): Vec3 {
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

export function unionBounds(list: Bounds[]): Bounds {
  const out: Bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const b of list) {
    for (let k = 0; k < 3; k++) {
      out.min[k] = Math.min(out.min[k], b.min[k]);
      out.max[k] = Math.max(out.max[k], b.max[k]);
    }
  }
  return out;
}

/** Row-major 3x4 affine matrix: [r00 r01 r02 tx, r10 r11 r12 ty, r20 r21 r22 tz]. */
export type Affine = number[];

export const IDENTITY_AFFINE: Affine = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `a` after `b`: a point goes through `b` first. */
export function compose(a: Affine, b: Affine): Affine {
  const r = new Array<number>(12);
  for (let i = 0; i < 3; i++) {
    const a0 = a[i * 4], a1 = a[i * 4 + 1], a2 = a[i * 4 + 2];
    r[i * 4] = a0 * b[0] + a1 * b[4] + a2 * b[8];
    r[i * 4 + 1] = a0 * b[1] + a1 * b[5] + a2 * b[9];
    r[i * 4 + 2] = a0 * b[2] + a1 * b[6] + a2 * b[10];
    r[i * 4 + 3] = a0 * b[3] + a1 * b[7] + a2 * b[11] + a[i * 4 + 3];
  }
  return r;
}

const scaleAffine = (k: number): Affine => [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0];
const translateAffine = (t: Vec3): Affine => [1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2]];

/**
 * File coordinates to millimetres with Z up. A Y-up file turns +90° about X,
 * (x, y, z) to (x, -z, y): up becomes +Z and the glTF front (+Z) faces -Y,
 * the front of a print bed. A proper rotation, so triangle winding survives.
 */
export function sourceAffine(unit: Unit, up: UpAxis): Affine {
  const s = UNIT_MM[unit];
  return up === "y" ? [s, 0, 0, 0, 0, 0, -s, 0, 0, s, 0, 0] : scaleAffine(s);
}

/** Millimetres with Z up to an output's units and up axis: the inverse rotation, (x, y, z) to (x, z, -y). */
export function outputAffine(unit: Unit, up: UpAxis): Affine {
  const s = 1 / UNIT_MM[unit];
  return up === "y" ? [s, 0, 0, 0, 0, 0, s, 0, 0, -s, 0, 0] : scaleAffine(s);
}

export function applyAffine(src: ArrayLike<number>, m: Affine, out = new Float32Array(src.length)): Float32Array {
  const [a, b, c, d, e, f, g, h, i, j, k, l] = m;
  for (let p = 0; p < src.length; p += 3) {
    const x = src[p], y = src[p + 1], z = src[p + 2];
    out[p] = a * x + b * y + c * z + d;
    out[p + 1] = e * x + f * y + g * z + h;
    out[p + 2] = i * x + j * y + k * z + l;
  }
  return out;
}

/** Exact for the axis swaps and uniform scales used here; a safe enclosing box otherwise. */
export function transformBounds(b: Bounds, m: Affine): Bounds {
  const corners: number[] = [];
  for (const x of [b.min[0], b.max[0]]) {
    for (const y of [b.min[1], b.max[1]]) {
      for (const z of [b.min[2], b.max[2]]) {
        corners.push(m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]);
      }
    }
  }
  return boundsOf(corners);
}

export type Layout = {
  /** Uniform scale so the whole assembly is this tall in millimetres. Null keeps the size. */
  height: number | null;
  /** Lowest point at Z 0 and the assembly centred on X and Y. */
  onPlate: boolean;
  /** Put each file's parts next to the previous file's instead of on top of them. */
  spread: boolean;
};

export type PlanPart = { bounds: Bounds; unit: Unit; up: UpAxis; group: number };

/**
 * Where every part goes, as one matrix per part from file coordinates to
 * millimetres with Z up. Parts from one file keep their positions relative to
 * each other; separate files can be spread in rows 5 mm apart; then one
 * uniform scale and one shift apply to the whole assembly.
 */
export function plan(parts: PlanPart[], layout: Layout): { matrices: Affine[]; bounds: Bounds | null } {
  if (!parts.length) return { matrices: [], bounds: null };
  let matrices = parts.map((p) => sourceAffine(p.unit, p.up));
  let boxes = parts.map((p, i) => transformBounds(p.bounds, matrices[i]));
  const groups = [...new Set(parts.map((p) => p.group))];
  if (layout.spread && groups.length > 1) {
    const GAP = 5;
    const groupBox = new Map(groups.map((g) => [g, unionBounds(boxes.filter((_, i) => parts[i].group === g))]));
    const widest = Math.max(...groups.map((g) => boundsSize(groupBox.get(g)!)[0]));
    const rowLimit = Math.max(220, widest);
    const shift = new Map<number, Vec3>();
    let x = 0, y = 0, rowDepth = 0;
    for (const g of groups) {
      const b = groupBox.get(g)!;
      const [w, d] = boundsSize(b);
      if (x > 0 && x + w > rowLimit) {
        x = 0;
        y -= rowDepth + GAP;
        rowDepth = 0;
      }
      shift.set(g, [x - b.min[0], y - b.max[1], -b.min[2]]);
      x += w + GAP;
      rowDepth = Math.max(rowDepth, d);
    }
    matrices = matrices.map((m, i) => compose(translateAffine(shift.get(parts[i].group)!), m));
    boxes = parts.map((p, i) => transformBounds(p.bounds, matrices[i]));
  }
  const box = unionBounds(boxes);
  const height = box.max[2] - box.min[2];
  const k = layout.height && layout.height > 0 && height > 0 ? layout.height / height : 1;
  const t: Vec3 = layout.onPlate ? [(-(box.min[0] + box.max[0]) / 2) * k, (-(box.min[1] + box.max[1]) / 2) * k, -box.min[2] * k] : [0, 0, 0];
  const L = compose(translateAffine(t), scaleAffine(k));
  return { matrices: matrices.map((m) => compose(L, m)), bounds: transformBounds(box, L) };
}

/**
 * Units from the format's convention, unless the size says otherwise: a model
 * 0.08 units across is not a 0.08 mm print, it is an 80 mm model saved in
 * metres. 3MF declares its unit, so it is never second-guessed.
 */
export function guessUnit(format: InputFormat, bounds: Bounds): { unit: Unit; note: string | null } {
  const base = FORMAT_DEFAULTS[format].unit;
  const size = Math.max(...boundsSize(bounds));
  if (!(size > 0) || !Number.isFinite(size) || format === "3mf") return { unit: base, note: null };
  const shown = size < 1 ? size.toPrecision(2) : String(Math.round(size));
  if (base === "mm" && size < 0.5 && size * 1000 >= 2) {
    return { unit: "m", note: `Read as metres. In millimetres it would be only ${shown} mm across.` };
  }
  if (base === "m" && size > 50 && size <= 5000) {
    return { unit: "mm", note: `Read as millimetres. In metres it would be ${shown} m across.` };
  }
  return { unit: base, note: null };
}

/* ------------------------------------------------------------------ */
/* STL                                                                 */
/* ------------------------------------------------------------------ */

function looksLikeAsciiStl(bytes: Uint8Array) {
  let i = 0;
  while (i < bytes.length && i < 1024 && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13)) i++;
  const head = new TextDecoder().decode(bytes.subarray(i, Math.min(bytes.length, i + 4096))).toLowerCase();
  return head.startsWith("solid") && (head.includes("facet") || head.includes("endsolid"));
}

/**
 * Random bytes read as float32 coordinates spread over about 76 orders of magnitude, so most of them
 * land above 1e10 or just above zero; a real model in any unit has essentially none there (1e10 mm is
 * 10,000 km). More than 5% of such values means the file is not a model.
 */
export const NOT_A_MODEL = "This file does not look like a 3D model: its coordinates are not real sizes.";
export function junkCoordinates(t: Float32Array): boolean {
  let absurd = 0;
  for (let i = 0; i < t.length; i++) {
    const a = Math.abs(t[i]);
    if (a > 1e10 || (a !== 0 && a < 1e-20)) absurd++;
  }
  return t.length > 0 && absurd > 0.05 * t.length;
}

function readStl(buffer: ArrayBuffer, stem: string): { parts: Array<{ name: string; triangles: Float32Array }>; warnings: string[] } {
  const read = readStlParts(buffer, stem);
  if (read.parts.some((p) => junkCoordinates(p.triangles))) throw new Error(NOT_A_MODEL);
  return read;
}

function readStlParts(buffer: ArrayBuffer, stem: string): { parts: Array<{ name: string; triangles: Float32Array }>; warnings: string[] } {
  const bytes = new Uint8Array(buffer);
  const warnings: string[] = [];
  if (bytes.length >= 84) {
    const view = new DataView(buffer);
    const declared = view.getUint32(80, true);
    if (84 + declared * 50 === bytes.length) return { parts: [{ name: stem, triangles: binaryStl(view, declared, warnings) }], warnings };
    if (!looksLikeAsciiStl(bytes)) {
      const fromSize = Math.floor((bytes.length - 84) / 50);
      if (declared > 0 && 84 + declared * 50 < bytes.length) {
        warnings.push("Extra data after the last triangle was ignored.");
        return { parts: [{ name: stem, triangles: binaryStl(view, declared, warnings) }], warnings };
      }
      if (fromSize > 0) {
        warnings.push(`The header promised ${declared.toLocaleString("en-US")} triangles; ${fromSize.toLocaleString("en-US")} were read from the file size.`);
        return { parts: [{ name: stem, triangles: binaryStl(view, fromSize, warnings) }], warnings };
      }
      throw new Error("This STL is empty or damaged.");
    }
  }
  if (!looksLikeAsciiStl(bytes)) throw new Error("This is not an STL file.");
  return readAsciiStl(new TextDecoder().decode(bytes), stem, warnings);
}

function binaryStl(view: DataView, count: number, warnings: string[]): Float32Array {
  const out = new Float32Array(count * 9);
  let o = 0;
  let skipped = 0;
  for (let t = 0; t < count; t++) {
    const base = 96 + t * 50;
    let finite = true;
    for (let k = 0; k < 9; k++) {
      const v = view.getFloat32(base + k * 4, true);
      out[o + k] = v;
      if (v - v !== 0) finite = false;
    }
    if (finite) o += 9;
    else skipped++;
  }
  if (skipped) warnings.push(`${skipped.toLocaleString("en-US")} triangles with invalid coordinates were skipped.`);
  return o === out.length ? out : out.slice(0, o);
}

function readAsciiStl(text: string, stem: string, warnings: string[]) {
  const solids: Array<{ name: string; list: FloatList }> = [];
  let current: FloatList | null = null;
  const facet: number[] = [];
  let skipped = 0;
  const flush = () => {
    if (facet.length >= 9) {
      if (!current) {
        current = new FloatList();
        solids.push({ name: "", list: current });
      }
      for (let k = 3; k + 5 < facet.length; k += 3) {
        const tri = [facet[0], facet[1], facet[2], facet[k], facet[k + 1], facet[k + 2], facet[k + 3], facet[k + 4], facet[k + 5]];
        if (tri.some((v) => v - v !== 0)) {
          skipped++;
          continue;
        }
        current.push3(tri[0], tri[1], tri[2]);
        current.push3(tri[3], tri[4], tri[5]);
        current.push3(tri[6], tri[7], tri[8]);
      }
    }
    facet.length = 0;
  };
  const re = /\b(endsolid|solid|facet|vertex)\b[ \t]*([^\r\n]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const keyword = m[1];
    if (keyword === "vertex") {
      const n = m[2].trim().split(/\s+/);
      facet.push(Number.parseFloat(n[0]), Number.parseFloat(n[1]), Number.parseFloat(n[2]));
    } else if (keyword === "facet") {
      flush();
    } else if (keyword === "solid") {
      flush();
      current = new FloatList();
      solids.push({ name: m[2].trim(), list: current });
    } else {
      flush();
      current = null;
    }
  }
  flush();
  if (skipped) warnings.push(`${skipped.toLocaleString("en-US")} triangles with invalid coordinates were skipped.`);
  const filled = solids.filter((s) => s.list.length > 0);
  if (!filled.length) throw new Error("This STL has no triangles.");
  return {
    parts: filled.map((s, i) => ({ name: filled.length === 1 ? stem : s.name || `${stem} ${i + 1}`, triangles: s.list.toArray() })),
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* OBJ                                                                 */
/* ------------------------------------------------------------------ */

const isBlank = (c: number) => c === 32 || c === 9 || c === 13 || c === 11 || c === 12;

function readNumbers(line: string, start: number, out: number[], max: number): number {
  let k = 0;
  let i = start;
  const n = line.length;
  while (k < max && i < n) {
    while (i < n && isBlank(line.charCodeAt(i))) i++;
    if (i >= n) break;
    if (line.charCodeAt(i) === 35) break; // # comment
    let j = i;
    while (j < n && !isBlank(line.charCodeAt(j))) j++;
    out[k++] = Number.parseFloat(line.slice(i, j));
    i = j;
  }
  return k;
}

/** Face corners as 0-based vertex indices. Negative indices count back from the vertices read so far. */
function readFace(line: string, start: number, vertexCount: number, out: number[]): boolean {
  let ok = true;
  let i = start;
  const n = line.length;
  while (i < n) {
    while (i < n && isBlank(line.charCodeAt(i))) i++;
    if (i >= n || line.charCodeAt(i) === 35) break; // end of line or # comment
    let j = i;
    while (j < n && !isBlank(line.charCodeAt(j))) j++;
    const raw = Number.parseInt(line.slice(i, j), 10);
    i = j;
    if (!raw) {
      ok = false;
      continue;
    }
    const v = raw > 0 ? raw - 1 : vertexCount + raw;
    if (v < 0) ok = false;
    out.push(v);
  }
  return ok;
}

function readObj(buffer: ArrayBuffer, stem: string) {
  const text = new TextDecoder().decode(buffer);
  // Parts follow `o` when the file names objects; otherwise `g` groups.
  const byObject = /^[ \t]*o[ \t]/m.test(text);
  const verts = new FloatList(1 << 15);
  const groups = new Map<string, IntList>();
  const order: string[] = [];
  let name = stem;
  let current: IntList | null = null;
  let materials = false, linework = false, freeform = false, colours = false, broken = 0;
  const nums = [0, 0, 0, 0, 0, 0, 0];
  const face: number[] = [];
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    let end = text.indexOf("\n", pos);
    if (end === -1) end = len;
    let line = text.slice(pos, end);
    pos = end + 1;
    while (/\\\r?$/.test(line) && pos < len) {
      let next = text.indexOf("\n", pos);
      if (next === -1) next = len;
      line = line.replace(/\\\r?$/, " ") + text.slice(pos, next);
      pos = next + 1;
    }
    let i = 0;
    const n = line.length;
    while (i < n && isBlank(line.charCodeAt(i))) i++;
    if (i >= n) continue;
    const c0 = line.charCodeAt(i);
    const c1 = i + 1 < n ? line.charCodeAt(i + 1) : 32;
    const single = isBlank(c1);
    if (c0 === 118 && single) {
      // v x y z [w | r g b]
      const k = readNumbers(line, i + 1, nums, 7);
      if (k >= 3) verts.push3(nums[0], nums[1], nums[2]);
      else verts.push3(NaN, NaN, NaN); // keeps later indices aligned
      if (k >= 6 && Number.isFinite(nums[5])) colours = true;
    } else if (c0 === 102 && single) {
      face.length = 0;
      const ok = readFace(line, i + 1, verts.length / 3, face);
      if (!ok || face.length < 3) {
        broken++;
        continue;
      }
      if (!current) {
        current = groups.get(name) ?? null;
        if (!current) {
          current = new IntList(1 << 15);
          groups.set(name, current);
          order.push(name);
        }
      }
      for (let k = 1; k + 1 < face.length; k++) current.push3(face[0], face[k], face[k + 1]);
    } else if ((c0 === 111 || c0 === 103) && single) {
      if ((c0 === 111) === byObject) {
        name = line.slice(i + 2).trim() || stem;
        current = null;
      }
    } else if ((c0 === 108 || c0 === 112) && single) {
      linework = true;
    } else if (line.startsWith("usemtl", i) || line.startsWith("mtllib", i) || (c0 === 118 && c1 === 116)) {
      materials = true;
    } else if (line.startsWith("curv", i) || line.startsWith("surf", i)) {
      freeform = true;
    }
  }

  const vertexCount = verts.length / 3;
  const v = verts.data;
  const parts: Array<{ name: string; triangles: Float32Array }> = [];
  for (const key of order) {
    const idx = groups.get(key)!;
    const tris = new Float32Array(idx.length * 3);
    let o = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx.data[t] * 3, b = idx.data[t + 1] * 3, c = idx.data[t + 2] * 3;
      if (a >= vertexCount * 3 || b >= vertexCount * 3 || c >= vertexCount * 3) {
        broken++;
        continue;
      }
      tris[o] = v[a]; tris[o + 1] = v[a + 1]; tris[o + 2] = v[a + 2];
      tris[o + 3] = v[b]; tris[o + 4] = v[b + 1]; tris[o + 5] = v[b + 2];
      tris[o + 6] = v[c]; tris[o + 7] = v[c + 1]; tris[o + 8] = v[c + 2];
      let finite = true;
      for (let k = 0; k < 9; k++) if (tris[o + k] - tris[o + k] !== 0) finite = false;
      if (finite) o += 9;
      else broken++;
    }
    if (o) parts.push({ name: key, triangles: o === tris.length ? tris : tris.slice(0, o) });
  }
  if (!parts.length) throw new Error(linework ? "This OBJ holds only lines or points, no faces to convert." : "This OBJ has no faces to convert.");

  const warnings: string[] = [];
  if (materials) warnings.push("Materials and textures (the .mtl file and images) are ignored. The output keeps the shape only.");
  if (colours) warnings.push("Vertex colours are ignored.");
  if (linework) warnings.push("Lines and points were skipped. Only faces are converted.");
  if (freeform) warnings.push("Curves and free-form surfaces were skipped. Only polygon faces are converted.");
  if (broken) warnings.push(`${broken.toLocaleString("en-US")} faces pointed at missing vertices and were skipped.`);
  return { parts, warnings };
}

/* ------------------------------------------------------------------ */
/* PLY                                                                 */
/* ------------------------------------------------------------------ */

const PLY_SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function plyGetter(type: string, le: boolean): (v: DataView, o: number) => number {
  switch (type) {
    case "char": case "int8": return (v, o) => v.getInt8(o);
    case "uchar": case "uint8": return (v, o) => v.getUint8(o);
    case "short": case "int16": return (v, o) => v.getInt16(o, le);
    case "ushort": case "uint16": return (v, o) => v.getUint16(o, le);
    case "int": case "int32": return (v, o) => v.getInt32(o, le);
    case "uint": case "uint32": return (v, o) => v.getUint32(o, le);
    case "float": case "float32": return (v, o) => v.getFloat32(o, le);
    case "double": case "float64": return (v, o) => v.getFloat64(o, le);
  }
  throw new Error(`This PLY uses an unknown data type, ${type}.`);
}

type PlyProperty = { name: string; type: string; countType?: string };
type PlyElement = { name: string; count: number; properties: PlyProperty[] };

function latin1(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return s;
}

function readPly(buffer: ArrayBuffer, stem: string) {
  const bytes = new Uint8Array(buffer);
  const head = latin1(bytes.subarray(0, Math.min(bytes.length, 1 << 16)));
  if (!/^ply\r?\n/.test(head)) throw new Error("This is not a PLY file.");
  const marker = head.indexOf("end_header");
  if (marker < 0) throw new Error("This PLY has no end_header line.");
  const newline = head.indexOf("\n", marker);
  if (newline < 0) throw new Error("This PLY is truncated.");
  const bodyStart = newline + 1;

  let format = "";
  const elements: PlyElement[] = [];
  for (const raw of head.slice(0, marker).split(/\r?\n/)) {
    const t = raw.trim().split(/\s+/);
    if (t[0] === "format") format = t[1];
    else if (t[0] === "element") elements.push({ name: t[1], count: Number.parseInt(t[2], 10) || 0, properties: [] });
    else if (t[0] === "property" && elements.length) {
      const props = elements[elements.length - 1].properties;
      if (t[1] === "list") props.push({ name: t[4], type: t[3], countType: t[2] });
      else props.push({ name: t[2], type: t[1] });
    }
  }
  const vertex = elements.find((e) => e.name === "vertex");
  if (!vertex || !vertex.count) throw new Error("This PLY has no vertices.");
  const ix = vertex.properties.findIndex((p) => p.name === "x");
  const iy = vertex.properties.findIndex((p) => p.name === "y");
  const iz = vertex.properties.findIndex((p) => p.name === "z");
  if (ix < 0 || iy < 0 || iz < 0) throw new Error("This PLY has no x, y and z vertex positions.");
  const face = elements.find((e) => e.name === "face");
  const listIndex = face ? face.properties.findIndex((p) => p.countType && (p.name === "vertex_indices" || p.name === "vertex_index")) : -1;
  if (!face || !face.count || listIndex < 0) {
    throw new Error("This PLY has points but no faces. It is a point cloud: turn it into a mesh with a surface reconstruction tool first.");
  }

  const positions = new Float32Array(vertex.count * 3);
  const indices = new IntList(face.count * 3 + 3);
  const corners: number[] = [];
  const addFace = () => {
    for (let k = 1; k + 1 < corners.length; k++) indices.push3(corners[0], corners[k], corners[k + 1]);
    corners.length = 0;
  };

  if (format === "ascii") {
    const text = new TextDecoder().decode(bytes.subarray(bodyStart));
    let p = 0;
    const n = text.length;
    const space = (c: number) => isBlank(c) || c === 10;
    const next = () => {
      while (p < n && space(text.charCodeAt(p))) p++;
      const s = p;
      while (p < n && !space(text.charCodeAt(p))) p++;
      if (s === p) throw new Error("This PLY is truncated.");
      return Number(text.slice(s, p));
    };
    for (const el of elements) {
      for (let item = 0; item < el.count; item++) {
        for (let k = 0; k < el.properties.length; k++) {
          const prop = el.properties[k];
          if (prop.countType) {
            const c = next();
            for (let q = 0; q < c; q++) {
              const value = next();
              if (el === face && k === listIndex) corners.push(value);
            }
            if (el === face && k === listIndex) addFace();
          } else {
            const value = next();
            if (el === vertex) {
              if (k === ix) positions[item * 3] = value;
              else if (k === iy) positions[item * 3 + 1] = value;
              else if (k === iz) positions[item * 3 + 2] = value;
            }
          }
        }
      }
      if (el === face) break;
    }
  } else if (format === "binary_little_endian" || format === "binary_big_endian") {
    const le = format === "binary_little_endian";
    const view = new DataView(buffer);
    let o = bodyStart;
    const truncated = () => new Error("This PLY is truncated.");
    for (const el of elements) {
      for (const p of el.properties) {
        if (!PLY_SIZE[p.type] || (p.countType && !PLY_SIZE[p.countType])) throw new Error(`This PLY uses an unknown data type, ${p.type}.`);
      }
      if (el.properties.every((p) => !p.countType)) {
        const offsets: number[] = [];
        let record = 0;
        for (const p of el.properties) {
          offsets.push(record);
          record += PLY_SIZE[p.type];
        }
        if (o + record * el.count > bytes.length) throw truncated();
        if (el === vertex) {
          const gx = plyGetter(el.properties[ix].type, le), gy = plyGetter(el.properties[iy].type, le), gz = plyGetter(el.properties[iz].type, le);
          for (let item = 0; item < el.count; item++) {
            const base = o + item * record;
            positions[item * 3] = gx(view, base + offsets[ix]);
            positions[item * 3 + 1] = gy(view, base + offsets[iy]);
            positions[item * 3 + 2] = gz(view, base + offsets[iz]);
          }
        }
        o += record * el.count;
      } else {
        const readers = el.properties.map((p) => ({
          count: p.countType ? plyGetter(p.countType, le) : null,
          countSize: p.countType ? PLY_SIZE[p.countType] : 0,
          get: plyGetter(p.type, le),
          size: PLY_SIZE[p.type],
        }));
        for (let item = 0; item < el.count; item++) {
          for (let k = 0; k < readers.length; k++) {
            const r = readers[k];
            if (r.count) {
              if (o + r.countSize > bytes.length) throw truncated();
              const c = r.count(view, o);
              o += r.countSize;
              if (o + c * r.size > bytes.length) throw truncated();
              if (el === face && k === listIndex) {
                for (let q = 0; q < c; q++) corners.push(r.get(view, o + q * r.size));
                addFace();
              }
              o += c * r.size;
            } else {
              if (o + r.size > bytes.length) throw truncated();
              if (el === vertex && (k === ix || k === iy || k === iz)) positions[item * 3 + (k === ix ? 0 : k === iy ? 1 : 2)] = r.get(view, o);
              o += r.size;
            }
          }
        }
      }
      if (el === face) break;
    }
  } else {
    throw new Error(`This PLY uses an unknown format, ${format || "none"}.`);
  }

  const tris = new Float32Array(indices.length * 3);
  let o = 0;
  let broken = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices.data[t], b = indices.data[t + 1], c = indices.data[t + 2];
    if (a < 0 || b < 0 || c < 0 || a >= vertex.count || b >= vertex.count || c >= vertex.count) {
      broken++;
      continue;
    }
    for (const q of [a, b, c]) {
      tris[o++] = positions[q * 3];
      tris[o++] = positions[q * 3 + 1];
      tris[o++] = positions[q * 3 + 2];
    }
  }
  const warnings: string[] = [];
  if (vertex.properties.some((p) => p.name === "red" || p.name === "diffuse_red")) warnings.push("Vertex colours are ignored.");
  if (broken) warnings.push(`${broken.toLocaleString("en-US")} faces pointed at missing vertices and were skipped.`);
  if (!o) throw new Error("This PLY has no usable faces.");
  return { parts: [{ name: stem, triangles: o === tris.length ? tris : tris.slice(0, o) }], warnings };
}

/* ------------------------------------------------------------------ */
/* glTF 2.0 and GLB                                                    */
/* ------------------------------------------------------------------ */

type GltfAccessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
  };
};
type GltfPrimitive = { attributes?: Record<string, number>; indices?: number; mode?: number; targets?: unknown[]; extensions?: Record<string, unknown> };
type GltfNode = {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  skin?: number;
  weights?: number[];
  extensions?: Record<string, unknown>;
};
type GltfJson = {
  asset?: { version?: string };
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: Array<{ name?: string; primitives?: GltfPrimitive[]; weights?: number[] }>;
  accessors?: GltfAccessor[];
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ uri?: string; byteLength?: number; extensions?: Record<string, { fallback?: boolean } | undefined> }>;
  materials?: unknown[];
  images?: unknown[];
  animations?: unknown[];
  extensionsRequired?: string[];
};

const GLB_MAGIC = 0x46546c67; // "glTF"
const DRACO = "This file uses Draco mesh compression, which this converter cannot decode. Export it again without Draco compression, then drop it here.";
const MESHOPT = "This file uses meshopt compression, which this converter cannot decode. Export it again without mesh compression, then drop it here.";
const COMPONENT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function componentGetter(type: number): (v: DataView, o: number) => number {
  switch (type) {
    case 5120: return (v, o) => v.getInt8(o);
    case 5121: return (v, o) => v.getUint8(o);
    case 5122: return (v, o) => v.getInt16(o, true);
    case 5123: return (v, o) => v.getUint16(o, true);
    case 5125: return (v, o) => v.getUint32(o, true);
    default: return (v, o) => v.getFloat32(o, true);
  }
}

function normalise(type: number, v: number) {
  switch (type) {
    case 5120: return Math.max(v / 127, -1);
    case 5121: return v / 255;
    case 5122: return Math.max(v / 32767, -1);
    case 5123: return v / 65535;
    default: return v;
  }
}

type Mat4 = Float64Array; // column-major, as glTF stores it

const IDENTITY4 = (): Mat4 => Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function multiply4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function fromTRS(t?: ArrayLike<number>, q?: ArrayLike<number>, s?: ArrayLike<number>): Mat4 {
  const [x, y, z, w] = q ? [q[0], q[1], q[2], q[3]] : [0, 0, 0, 1];
  const [sx, sy, sz] = s ? [s[0], s[1], s[2]] : [1, 1, 1];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return Float64Array.from([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t ? t[0] : 0, t ? t[1] : 0, t ? t[2] : 0, 1,
  ]);
}

const det3 = (m: Mat4) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

function decodeDataUri(uri: string): Uint8Array {
  const comma = uri.indexOf(",");
  const meta = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  if (/;base64$/i.test(meta)) {
    const bin = atob(payload);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

function parseJson(text: string): GltfJson {
  try {
    return JSON.parse(text) as GltfJson;
  } catch {
    throw new Error("This glTF is damaged: its JSON could not be read.");
  }
}

function readGltf(buffer: ArrayBuffer, stem: string, resources: Record<string, ArrayBuffer>) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let json: GltfJson;
  let bin: Uint8Array | null = null;
  let format: "glb" | "gltf";
  if (bytes.length >= 12 && view.getUint32(0, true) === GLB_MAGIC) {
    format = "glb";
    const version = view.getUint32(4, true);
    if (version !== 2) throw new Error(version === 1 ? "This is a glTF 1.0 file. Export it again as glTF 2.0." : "This GLB has an unknown version.");
    const total = Math.min(view.getUint32(8, true), bytes.length);
    let o = 12;
    let text: string | null = null;
    while (o + 8 <= total) {
      const length = view.getUint32(o, true);
      const type = view.getUint32(o + 4, true);
      const start = o + 8;
      if (start + length > total) throw new Error("This GLB is truncated.");
      if (type === 0x4e4f534a && text === null) text = new TextDecoder().decode(bytes.subarray(start, start + length));
      else if (type === 0x004e4942 && !bin) bin = bytes.subarray(start, start + length);
      o = start + length;
    }
    if (text === null) throw new Error("This GLB has no scene description.");
    json = parseJson(text);
  } else {
    format = "gltf";
    let text = new TextDecoder().decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    json = parseJson(text);
  }
  if ((json.asset?.version ?? "").startsWith("1")) throw new Error("This is a glTF 1.0 file. Export it again as glTF 2.0.");
  const required = json.extensionsRequired ?? [];
  if (required.includes("KHR_draco_mesh_compression")) throw new Error(DRACO);
  if (required.includes("EXT_meshopt_compression") || required.includes("KHR_meshopt_compression")) throw new Error(MESHOPT);

  const buffers = new Map<number, Uint8Array>();
  const getBuffer = (i: number): Uint8Array => {
    const cached = buffers.get(i);
    if (cached) return cached;
    const def = json.buffers?.[i];
    if (!def) throw new Error("This file points at data that does not exist.");
    if (def.extensions?.EXT_meshopt_compression?.fallback || def.extensions?.KHR_meshopt_compression?.fallback) throw new Error(MESHOPT);
    let data: Uint8Array;
    if (def.uri === undefined) {
      if (i !== 0 || !bin) throw new Error(`This ${format === "glb" ? "GLB" : "glTF"} is missing its mesh data.`);
      data = bin;
    } else if (def.uri.startsWith("data:")) {
      data = decodeDataUri(def.uri);
    } else {
      const file = decodeURIComponent(def.uri).split(/[\\/]/).pop() ?? def.uri;
      const found = resources[file.toLowerCase()];
      if (!found) throw new Error(`This .gltf keeps its mesh data in a separate file, ${file}. Drop the .gltf and ${file} together, or export a single .glb instead.`);
      data = new Uint8Array(found);
    }
    buffers.set(i, data);
    return data;
  };
  const getView = (i: number) => {
    const def = json.bufferViews?.[i];
    if (!def) throw new Error("This file points at data that does not exist.");
    const data = getBuffer(def.buffer);
    const start = def.byteOffset ?? 0;
    if (start + def.byteLength > data.length) throw new Error("This file is truncated or damaged.");
    return { bytes: data.subarray(start, start + def.byteLength), stride: def.byteStride ?? 0 };
  };

  const readAccessor = (index: number, integer: boolean): { data: Float32Array | Uint32Array; size: number; count: number } => {
    const acc = json.accessors?.[index];
    if (!acc) throw new Error("This file points at data that does not exist.");
    const size = TYPE_SIZE[acc.type];
    const csize = COMPONENT_SIZE[acc.componentType];
    if (!size || !csize) throw new Error("This file stores geometry in a layout the converter cannot read.");
    const count = acc.count;
    const out = integer ? new Uint32Array(count * size) : new Float32Array(count * size);
    const norm = !integer && acc.normalized === true;
    if (acc.bufferView !== undefined) {
      const { bytes: vb, stride } = getView(acc.bufferView);
      const elem = size * csize;
      const step = stride || elem;
      const base = acc.byteOffset ?? 0;
      if (count > 0 && base + step * (count - 1) + elem > vb.length) throw new Error("This file is truncated or damaged.");
      const abs = vb.byteOffset + base;
      const packed = step === elem && abs % csize === 0;
      if (packed && !norm && acc.componentType === 5126) out.set(new Float32Array(vb.buffer, abs, count * size));
      else if (packed && !norm && acc.componentType === 5125) out.set(new Uint32Array(vb.buffer, abs, count * size));
      else if (packed && !norm && acc.componentType === 5123) out.set(new Uint16Array(vb.buffer, abs, count * size));
      else if (packed && !norm && acc.componentType === 5121) out.set(new Uint8Array(vb.buffer, abs, count * size));
      else {
        const dv = new DataView(vb.buffer, vb.byteOffset, vb.byteLength);
        const get = componentGetter(acc.componentType);
        for (let i = 0; i < count; i++) {
          const o = base + i * step;
          for (let k = 0; k < size; k++) {
            const value = get(dv, o + k * csize);
            out[i * size + k] = norm ? normalise(acc.componentType, value) : value;
          }
        }
      }
    }
    if (acc.sparse && acc.sparse.count > 0) {
      const { indices, values } = acc.sparse;
      const iv = getView(indices.bufferView), vv = getView(values.bufferView);
      const idv = new DataView(iv.bytes.buffer, iv.bytes.byteOffset, iv.bytes.byteLength);
      const vdv = new DataView(vv.bytes.buffer, vv.bytes.byteOffset, vv.bytes.byteLength);
      const getIndex = componentGetter(indices.componentType);
      const getValue = componentGetter(acc.componentType);
      const isize = COMPONENT_SIZE[indices.componentType];
      for (let s = 0; s < acc.sparse.count; s++) {
        const target = getIndex(idv, (indices.byteOffset ?? 0) + s * isize);
        if (target >= count) continue;
        for (let k = 0; k < size; k++) {
          const value = getValue(vdv, (values.byteOffset ?? 0) + (s * size + k) * csize);
          out[target * size + k] = norm ? normalise(acc.componentType, value) : value;
        }
      }
    }
    return { data: out, size, count };
  };

  let linework = false, rigged = false, morphs = false, badIndex = 0;

  const emit = (prim: GltfPrimitive, world: Mat4, out: FloatList) => {
    const mode = prim.mode ?? 4;
    if (mode < 4 || mode > 6) {
      linework = true;
      return;
    }
    const position = prim.attributes?.POSITION;
    if (position === undefined) return;
    const acc = json.accessors?.[position];
    if (prim.extensions?.KHR_draco_mesh_compression && acc && acc.bufferView === undefined && !acc.sparse) throw new Error(DRACO);
    const { data: pos, count: vcount } = readAccessor(position, false);
    const w = new Float32Array(vcount * 3);
    const bad = new Uint8Array(vcount);
    for (let i = 0; i < vcount; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      const wx = (w[i * 3] = world[0] * x + world[4] * y + world[8] * z + world[12]);
      const wy = (w[i * 3 + 1] = world[1] * x + world[5] * y + world[9] * z + world[13]);
      const wz = (w[i * 3 + 2] = world[2] * x + world[6] * y + world[10] * z + world[14]);
      if (wx - wx !== 0 || wy - wy !== 0 || wz - wz !== 0) bad[i] = 1;
    }
    const index = prim.indices !== undefined ? (readAccessor(prim.indices, true).data as Uint32Array) : null;
    const n = index ? index.length : vcount;
    // A mirrored transform flips the winding; swap two corners to keep outward faces.
    const flip = det3(world) < 0;
    const tri = (a: number, b: number, c: number) => {
      if (a >= vcount || b >= vcount || c >= vcount || bad[a] || bad[b] || bad[c]) {
        badIndex++;
        return;
      }
      const p = a * 3, q = (flip ? c : b) * 3, r = (flip ? b : c) * 3;
      out.push3(w[p], w[p + 1], w[p + 2]);
      out.push3(w[q], w[q + 1], w[q + 2]);
      out.push3(w[r], w[r + 1], w[r + 2]);
    };
    const at = index ? (i: number) => index[i] : (i: number) => i;
    if (mode === 4) for (let i = 0; i + 2 < n; i += 3) tri(at(i), at(i + 1), at(i + 2));
    else if (mode === 5) for (let i = 0; i + 2 < n; i++) {
      if (i & 1) tri(at(i), at(i + 2), at(i + 1));
      else tri(at(i), at(i + 1), at(i + 2));
    }
    else for (let i = 1; i + 1 < n; i++) tri(at(i), at(i + 1), at(0));
  };

  const instanceMatrices = (attributes: Record<string, number>): Mat4[] => {
    const t = attributes.TRANSLATION !== undefined ? readAccessor(attributes.TRANSLATION, false) : null;
    const r = attributes.ROTATION !== undefined ? readAccessor(attributes.ROTATION, false) : null;
    const s = attributes.SCALE !== undefined ? readAccessor(attributes.SCALE, false) : null;
    const count = (t ?? r ?? s)?.count ?? 0;
    const list: Mat4[] = [];
    for (let i = 0; i < count; i++) {
      list.push(fromTRS(t?.data.subarray(i * 3, i * 3 + 3), r?.data.subarray(i * 4, i * 4 + 4), s?.data.subarray(i * 3, i * 3 + 3)));
    }
    return list;
  };

  const nodes = json.nodes ?? [];
  const parts: Array<{ name: string; triangles: Float32Array }> = [];
  const meshPart = (meshIndex: number, world: Mat4, label: string | undefined, instancing?: Record<string, number>) => {
    const mesh = json.meshes?.[meshIndex];
    if (!mesh) return;
    const out = new FloatList(1 << 12);
    const instances = instancing ? instanceMatrices(instancing) : null;
    for (const prim of mesh.primitives ?? []) {
      if (prim.targets?.length) morphs = true;
      if (instances) for (const m of instances) emit(prim, multiply4(world, m), out);
      else emit(prim, world, out);
    }
    if (out.length) parts.push({ name: label || mesh.name || `${stem} ${parts.length + 1}`, triangles: out.toArray() });
  };
  const visit = (index: number, parent: Mat4, depth: number) => {
    const node = nodes[index];
    if (!node || depth > 64) return;
    const local = node.matrix?.length === 16 ? Float64Array.from(node.matrix) : fromTRS(node.translation, node.rotation, node.scale);
    const world = multiply4(parent, local);
    if (node.mesh !== undefined) {
      // A skinned mesh ignores its node transform (glTF spec); its vertices are the rest pose.
      if (node.skin !== undefined) rigged = true;
      const ext = node.extensions?.EXT_mesh_gpu_instancing as { attributes?: Record<string, number> } | undefined;
      meshPart(node.mesh, node.skin !== undefined ? IDENTITY4() : world, node.name, ext?.attributes);
    }
    for (const child of node.children ?? []) visit(child, world, depth + 1);
  };

  let roots = json.scenes?.[json.scene ?? 0]?.nodes;
  if (!roots) {
    const children = new Set<number>();
    for (const n of nodes) for (const c of n.children ?? []) children.add(c);
    roots = nodes.map((_, i) => i).filter((i) => !children.has(i));
  }
  for (const r of roots) visit(r, IDENTITY4(), 0);
  if (!parts.length && !nodes.length) (json.meshes ?? []).forEach((_, i) => meshPart(i, IDENTITY4(), undefined));
  if (!parts.length) throw new Error(linework ? "This file holds only points or lines, no surfaces to convert." : "No meshes were found in this file.");

  const warnings: string[] = [];
  if (json.materials?.length || json.images?.length) warnings.push("Materials, colours and textures are not converted. The output keeps the shape only.");
  if (json.animations?.length) warnings.push("Animations were ignored.");
  if (rigged) warnings.push("Rigged meshes were converted in their rest pose.");
  if (morphs) warnings.push("Shape keys (morph targets) were ignored; the base shape was converted.");
  if (linework) warnings.push("Points and lines were skipped. Only surfaces are converted.");
  if (badIndex) warnings.push(`${badIndex.toLocaleString("en-US")} broken triangles were skipped.`);
  return { parts, warnings, format };
}

/* ------------------------------------------------------------------ */
/* Dispatch                                                            */
/* ------------------------------------------------------------------ */

function withBounds(parts: Array<{ name: string; triangles: Float32Array }>): ParsedPart[] {
  return parts.map((p) => ({ ...p, bounds: boundsOf(p.triangles) }));
}

const exactBuffer = (u: Uint8Array): ArrayBuffer =>
  (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer) as ArrayBuffer;

/**
 * Read one dropped file. A .gltf may need its .bin buffers, passed in
 * `resources` by lower-case file name. A zip returns one entry per model in it.
 * 3MF is not handled here: it needs DOMParser, so the page reads it with
 * readThreeMf on the main thread.
 */
export function parseFile(name: string, buffer: ArrayBuffer, resources: Record<string, ArrayBuffer> = {}): ParsedFile[] {
  const kind = inputFormat(name);
  const stem = stemOf(name);
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const isGlb = head.length === 4 && new DataView(buffer).getUint32(0, true) === GLB_MAGIC;
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4;
  if (kind === "zip" || (isZip && kind !== "3mf")) return readZip(buffer, name);
  if (kind === "3mf") throw new Error("3MF files are read on the page, not in the converter worker.");
  if (kind === "bin") throw new Error("A .bin file is the data half of a .gltf. Drop it together with its .gltf file.");
  if (kind === "glb" || kind === "gltf" || isGlb) {
    const r = readGltf(buffer, stem, resources);
    return [{ name, format: r.format, parts: withBounds(r.parts), warnings: r.warnings, ...FORMAT_DEFAULTS[r.format] }];
  }
  if (kind === "obj") {
    const r = readObj(buffer, stem);
    return [{ name, format: "obj", parts: withBounds(r.parts), warnings: r.warnings, ...FORMAT_DEFAULTS.obj }];
  }
  if (kind === "ply") {
    const r = readPly(buffer, stem);
    return [{ name, format: "ply", parts: withBounds(r.parts), warnings: r.warnings, ...FORMAT_DEFAULTS.ply }];
  }
  if (kind === "stl") {
    const r = readStl(buffer, stem);
    return [{ name, format: "stl", parts: withBounds(r.parts), warnings: r.warnings, ...FORMAT_DEFAULTS.stl }];
  }
  throw new Error("This is not a 3D file the converter knows. Use STL, OBJ, GLB, glTF, PLY or 3MF.");
}

function readZip(buffer: ArrayBuffer, name: string): ParsedFile[] {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(buffer), {
      filter: (f) => !/(^|\/)__MACOSX\//.test(f.name) && /\.(stl|obj|ply|glb|gltf|bin|3mf)$/i.test(f.name),
    });
  } catch {
    throw new Error(`${name} is not a readable zip file.`);
  }
  const resources: Record<string, ArrayBuffer> = {};
  for (const [path, data] of Object.entries(entries)) {
    if (/\.bin$/i.test(path)) resources[(path.split("/").pop() ?? path).toLowerCase()] = exactBuffer(data);
  }
  const out: ParsedFile[] = [];
  const problems: string[] = [];
  for (const [path, data] of Object.entries(entries)) {
    const entry = path.split("/").pop() ?? path;
    const kind = inputFormat(entry);
    if (kind === "bin" || kind === null || kind === "zip") continue;
    if (kind === "3mf") {
      problems.push(`${entry} was skipped: open 3MF files directly, not inside a zip.`);
      continue;
    }
    try {
      out.push(...parseFile(entry, exactBuffer(data), resources));
    } catch (e) {
      problems.push(`${entry}: ${e instanceof Error ? e.message : "could not be read."}`);
    }
  }
  if (!out.length) throw new Error(problems[0] ?? `${name} holds no STL, OBJ, GLB, glTF or PLY files.`);
  out[0].warnings.push(...problems);
  return out;
}

/* ------------------------------------------------------------------ */
/* Writers                                                             */
/* ------------------------------------------------------------------ */

type ReadyPart = { name: string; triangles: Float32Array };

/** Decimal with trailing zeros trimmed: "12.5", "-0.0003", "40". */
function decimal(v: number, digits: number) {
  let s = v.toFixed(digits);
  if (s.includes(".")) {
    let end = s.length;
    while (s.charCodeAt(end - 1) === 48) end--;
    if (s.charCodeAt(end - 1) === 46) end--;
    s = s.slice(0, end);
  }
  return s === "-0" ? "0" : s;
}

/** Collects text lines into chunks so huge outputs never build one giant string. */
class TextSink {
  chunks: string[] = [];
  private lines: string[] = [];
  push(line: string) {
    this.lines.push(line);
    if (this.lines.length >= 16384) this.flush();
  }
  flush() {
    if (this.lines.length) this.chunks.push(this.lines.join("\n") + "\n");
    this.lines = [];
  }
  blob(type: string) {
    this.flush();
    return new Blob(this.chunks, { type });
  }
}

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim() || "mesh";

function writeAsciiStl(tris: Float32Array, name: string): Blob {
  const label = oneLine(name);
  const out = new TextSink();
  const e = (v: number) => v.toExponential(6);
  out.push(`solid ${label}`);
  for (let i = 0; i < tris.length; i += 9) {
    const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
    const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    out.push(`  facet normal ${e(nx / len)} ${e(ny / len)} ${e(nz / len)}`);
    out.push("    outer loop");
    out.push(`      vertex ${e(tris[i])} ${e(tris[i + 1])} ${e(tris[i + 2])}`);
    out.push(`      vertex ${e(tris[i + 3])} ${e(tris[i + 4])} ${e(tris[i + 5])}`);
    out.push(`      vertex ${e(tris[i + 6])} ${e(tris[i + 7])} ${e(tris[i + 8])}`);
    out.push("    endloop");
    out.push("  endfacet");
  }
  out.push(`endsolid ${label}`);
  return out.blob(MIME.stl);
}

const degenerate = (ix: Uint32Array, t: number) => ix[t] === ix[t + 1] || ix[t + 1] === ix[t + 2] || ix[t] === ix[t + 2];

function writeObj(parts: ReadyPart[], unit: Unit, up: UpAxis, normals: boolean): { blob: Blob; triangles: number; dropped: number } {
  const digits = { mm: 4, cm: 5, m: 7, in: 6 }[unit];
  const out = new TextSink();
  out.push("# Converted by depthue.com");
  out.push(`# Units: ${UNIT_NAME[unit]}. Up axis: ${up.toUpperCase()}.`);
  let vBase = 0, nBase = 0, triangles = 0, dropped = 0;
  for (const p of parts) {
    const { positions, indices } = weld(p.triangles, 1e-5 / UNIT_MM[unit]);
    out.push(`o ${oneLine(p.name)}`);
    for (let k = 0; k < positions.length; k += 3) {
      out.push(`v ${decimal(positions[k], digits)} ${decimal(positions[k + 1], digits)} ${decimal(positions[k + 2], digits)}`);
    }
    if (normals) {
      for (let t = 0; t < indices.length; t += 3) {
        if (degenerate(indices, t)) continue;
        const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        out.push(len ? `vn ${decimal(nx / len, 5)} ${decimal(ny / len, 5)} ${decimal(nz / len, 5)}` : "vn 0 0 1");
      }
    }
    let face = 0;
    for (let t = 0; t < indices.length; t += 3) {
      if (degenerate(indices, t)) {
        dropped++;
        continue;
      }
      const a = indices[t] + 1 + vBase, b = indices[t + 1] + 1 + vBase, c = indices[t + 2] + 1 + vBase;
      if (normals) {
        const n = nBase + face + 1;
        out.push(`f ${a}//${n} ${b}//${n} ${c}//${n}`);
      } else out.push(`f ${a} ${b} ${c}`);
      face++;
    }
    vBase += positions.length / 3;
    if (normals) nBase += face;
    triangles += face;
  }
  return { blob: out.blob(MIME.obj), triangles, dropped };
}

function writePly(parts: ReadyPart[]): { blob: Blob; triangles: number; dropped: number } {
  const welded = parts.map((p) => weld(p.triangles, 1e-5));
  let vertices = 0, faces = 0, dropped = 0;
  for (const w of welded) {
    vertices += w.positions.length / 3;
    for (let t = 0; t < w.indices.length; t += 3) {
      if (degenerate(w.indices, t)) dropped++;
      else faces++;
    }
  }
  const header = new TextEncoder().encode(
    [
      "ply",
      "format binary_little_endian 1.0",
      "comment Converted by depthue.com",
      "comment Units: millimetres. Up axis: Z.",
      `element vertex ${vertices}`,
      "property float x",
      "property float y",
      "property float z",
      `element face ${faces}`,
      "property list uchar int vertex_indices",
      "end_header",
      "",
    ].join("\n"),
  );
  const body = new ArrayBuffer(vertices * 12 + faces * 13);
  const view = new DataView(body);
  let o = 0;
  for (const w of welded) {
    for (let k = 0; k < w.positions.length; k++, o += 4) view.setFloat32(o, w.positions[k], true);
  }
  let base = 0;
  for (const w of welded) {
    for (let t = 0; t < w.indices.length; t += 3) {
      if (degenerate(w.indices, t)) continue;
      view.setUint8(o, 3);
      view.setInt32(o + 1, base + w.indices[t], true);
      view.setInt32(o + 5, base + w.indices[t + 1], true);
      view.setInt32(o + 9, base + w.indices[t + 2], true);
      o += 13;
    }
    base += w.positions.length / 3;
  }
  return { blob: new Blob([header, body], { type: MIME.ply }), triangles: faces, dropped };
}

async function writeGlb(parts: ReadyPart[], title: string): Promise<{ blob: Blob; triangles: number; dropped: number }> {
  const scene = new THREE.Scene();
  scene.name = title;
  const material = new THREE.MeshStandardMaterial({ color: 0xd4d4d8, roughness: 0.6, metalness: 0 });
  material.name = "Default";
  const geometries: THREE.BufferGeometry[] = [];
  let triangles = 0, dropped = 0;
  for (const p of parts) {
    const { positions, indices } = weld(p.triangles, 1e-8); // metres: 0.01 µm
    let keep = 0;
    for (let t = 0; t < indices.length; t += 3) if (!degenerate(indices, t)) keep++;
    dropped += indices.length / 3 - keep;
    if (!keep) continue;
    const index = positions.length / 3 < 65536 ? new Uint16Array(keep * 3) : new Uint32Array(keep * 3);
    let o = 0;
    for (let t = 0; t < indices.length; t += 3) {
      if (degenerate(indices, t)) continue;
      index[o++] = indices[t];
      index[o++] = indices[t + 1];
      index[o++] = indices[t + 2];
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = oneLine(p.name);
    scene.add(mesh);
    triangles += keep;
  }
  const result = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
  for (const g of geometries) g.dispose();
  material.dispose();
  return { blob: new Blob([result], { type: MIME.glb }), triangles, dropped };
}

export type ExportOptions = {
  format: OutputFormat;
  layout: Layout;
  stl: { ascii: boolean; separate: boolean };
  obj: { normals: boolean; unit: Unit; up: UpAxis };
};

export type ExportPart = { name: string; triangles: Float32Array; unit: Unit; up: UpAxis; group: number };

export type ExportResult = { name: string; blob: Blob; triangles: number; files: number; notes: string[] };

/** Units and up axis an output format is written in. */
export function outputConvention(o: ExportOptions): { unit: Unit; up: UpAxis } {
  if (o.format === "glb") return { unit: "m", up: "y" };
  if (o.format === "obj") return { unit: o.obj.unit, up: o.obj.up };
  return { unit: "mm", up: "z" };
}

/** Lay out, convert and serialise the chosen parts. `stem` names the download. */
export async function exportParts(parts: ExportPart[], options: ExportOptions, stem: string): Promise<ExportResult> {
  if (!parts.length) throw new Error("Select at least one part to convert.");
  const { matrices } = plan(
    parts.map((p) => ({ bounds: boundsOf(p.triangles), unit: p.unit, up: p.up, group: p.group })),
    options.layout,
  );
  const convention = outputConvention(options);
  const toOutput = outputAffine(convention.unit, convention.up);
  const ready: ReadyPart[] = parts.map((p, i) => ({ name: p.name, triangles: applyAffine(p.triangles, compose(toOutput, matrices[i])) }));
  const base = safeName(stem);
  const notes: string[] = [];
  const done = (name: string, blob: Blob, triangles: number, files = 1, dropped = 0): ExportResult => {
    if (dropped) notes.push(`${dropped.toLocaleString("en-US")} zero-area triangles were left out.`);
    return { name, blob, triangles, files, notes };
  };

  switch (options.format) {
    case "stl": {
      const total = ready.reduce((n, p) => n + p.triangles.length / 9, 0);
      if (options.stl.separate && ready.length > 1) {
        const files: Record<string, Uint8Array> = {};
        const used = new Map<string, number>();
        for (const p of ready) {
          const name = safeName(p.name);
          const n = (used.get(name) ?? 0) + 1;
          used.set(name, n);
          const data = options.stl.ascii
            ? new Uint8Array(await writeAsciiStl(p.triangles, p.name).arrayBuffer())
            : new Uint8Array(trianglesToStl(p.triangles, `Converted by depthue.com: ${oneLine(p.name)}`));
          files[`${name}${n > 1 ? `-${n}` : ""}.stl`] = data;
        }
        return done(`${base}-stl.zip`, new Blob([zipSync(files)], { type: MIME.zip }), total, ready.length);
      }
      const merged = new Float32Array(total * 9);
      let o = 0;
      for (const p of ready) {
        merged.set(p.triangles, o);
        o += p.triangles.length;
      }
      const blob = options.stl.ascii
        ? writeAsciiStl(merged, stem)
        : new Blob([trianglesToStl(merged, `Converted by depthue.com: ${oneLine(stem)}`)], { type: MIME.stl });
      return done(`${base}.stl`, blob, total);
    }
    case "3mf": {
      const bytes = writeThreeMf(ready.map((p) => ({ name: p.name, triangles: p.triangles })), stem);
      const triangles = ready.reduce((n, p) => n + p.triangles.length / 9, 0);
      return done(`${base}.3mf`, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: MIME["3mf"] }), triangles, 1);
    }
    case "obj": {
      const r = writeObj(ready, options.obj.unit, options.obj.up, options.obj.normals);
      return done(`${base}.obj`, r.blob, r.triangles, 1, r.dropped);
    }
    case "ply": {
      const r = writePly(ready);
      return done(`${base}.ply`, r.blob, r.triangles, 1, r.dropped);
    }
    case "glb": {
      const r = await writeGlb(ready, stem);
      return done(`${base}.glb`, r.blob, r.triangles, 1, r.dropped);
    }
    case "step": {
      const r = writeStep(ready, stem);
      if (r.surfaces) notes.push("The mesh is not closed, so the STEP file holds surfaces, not a solid. Repair the mesh first for a solid body.");
      else notes.push(`${r.solids === 1 ? "One solid" : `${r.solids} solids`} with one flat face per triangle. Simplify dense meshes first for a lighter file.`);
      return done(`${base}.step`, new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: MIME.step }), r.faces, 1, r.skipped);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Worker protocol                                                     */
/* ------------------------------------------------------------------ */

export type ConverterRequest =
  | { type: "parse"; name: string; buffer: ArrayBuffer; resources?: Record<string, ArrayBuffer> }
  | { type: "check"; triangles: Float32Array; toMm: number }
  | { type: "export"; parts: ExportPart[]; options: ExportOptions; stem: string };

export type ConverterResponse =
  | { type: "parsed"; files: ParsedFile[] }
  | { type: "checked"; report: EdgeReport }
  | { type: "exported"; result: ExportResult };

/** One request, wherever it runs. The worker transfers the returned buffers instead of copying them. */
export async function handle(request: ConverterRequest): Promise<{ response: ConverterResponse; transfer: Transferable[] }> {
  if (request.type === "parse") {
    const cad = cadFormat(request.name);
    const files: ParsedFile[] = cad
      ? [await readCad(request.name, request.buffer, cad).then((r) => ({ name: request.name, format: cad, parts: withBounds(r.parts), warnings: r.warnings, ...FORMAT_DEFAULTS[cad] }))]
      : parseFile(request.name, request.buffer, request.resources);
    const transfer = new Set<ArrayBuffer>();
    for (const f of files) for (const p of f.parts) transfer.add(p.triangles.buffer as ArrayBuffer);
    return { response: { type: "parsed", files }, transfer: [...transfer] };
  }
  if (request.type === "check") {
    const t = request.triangles;
    if (request.toMm !== 1) for (let i = 0; i < t.length; i++) t[i] *= request.toMm;
    return { response: { type: "checked", report: edgeReport(t) }, transfer: [] };
  }
  const result = await exportParts(request.parts, request.options, request.stem);
  return { response: { type: "exported", result }, transfer: [] };
}

function describe(error: unknown) {
  if (error instanceof RangeError) return "This file is too large for the memory this browser tab can use.";
  return error instanceof Error ? error.message : "The conversion failed.";
}

// When this module is the converter's worker, serve requests. In a page or in
// Node, WorkerGlobalScope does not exist and nothing happens.
const workerScope = (globalThis as { WorkerGlobalScope?: new () => unknown }).WorkerGlobalScope;
if (workerScope && globalThis instanceof workerScope) {
  const scope = globalThis as unknown as {
    onmessage: ((event: MessageEvent<{ id: number; request: ConverterRequest }>) => void) | null;
    postMessage: (message: unknown, transfer?: Transferable[]) => void;
  };
  scope.onmessage = async (event) => {
    const { id, request } = event.data;
    try {
      const { response, transfer } = await handle(request);
      scope.postMessage({ id, ok: true, response }, transfer);
    } catch (error) {
      scope.postMessage({ id, ok: false, error: describe(error) });
    }
  };
  scope.postMessage({ ready: true });
}
