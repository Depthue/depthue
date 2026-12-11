// GENERATED from Depthue Studio (src/lib/studio/kernel/evaluate.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The geometry kernel: node sources to solids, operations to Manifold calls,
 * content hashing and a bounded cache.
 *
 * No DOM assumptions. The same class runs inside kernel.worker.ts and in the
 * Node tests. Every Manifold object made here is deleted through a Scope, so
 * WASM memory never leaks when an operation throws.
 *
 * Sign convention for the signed distance grid: positive inside, negative
 * outside, which is what Manifold.levelSet expects. A positive level insets
 * the surface (hollow), a negative level outsets it (thicken).
 */
import type { Box, ExecutionContext, Mat4 as ManifoldMat4, Polygons, Vec2, Vec3 as ManifoldVec3 } from "manifold-3d/manifold";
import type * as opentype from "opentype.js";
import { edgeReport, meshStats, weld } from "@/lib/mesh";
import { applyAffine, parseFile, sourceAffine, FORMAT_DEFAULTS, type InputFormat, type ParsedPart, type Unit, type UpAxis } from "@/lib/mesh-export";
import { repairMesh } from "@/lib/mesh-repair";
import { traceLoops } from "@/lib/extrude";
import { despeckle, type Loop } from "@/lib/vector";
import { FIELD_SIZE } from "../model";
import { nodeDependencies, type ExtrudeSource, type MeshSource, type PrimitiveSource, type ReliefSource, type SceneNode, type ScriptSource, type StudioDocument } from "../document";
import { fontById } from "../fonts";
import { boundsOfPositions, IDENTITY_MAT4, invert, matrixOf, multiply, type Bounds, type Mat4, type Vec3 } from "../transform";
import { buildRelief, prepareField } from "../geometry";
import { addLettering, fontFace } from "../text";
import { manifold, MANIFOLD_VERSION, type ManifoldModule, type ManifoldSolid } from "./manifold";
import { bend, patternCut, surfaceTexture, taper, twist, type DeformOutcome } from "./deform";
import { OPS, isOpType, opParamsError, parseOpParams, type OpParams, type OpType } from "./ops";
import type { AssetPayload, EvaluateResult, KernelResults } from "./protocol";
import { runScript } from "./script";
import { buildGenerator, generatorAssetIds } from "./generators";
import type { EvaluatedNode, MeshReport, TriMesh } from "./types";
import { readThreeMfLite } from "./threemf-lite";
import { holeLoops } from "./holes";

/** Bump when the geometry of an unchanged document would change, so cached hashes expire. */
export const KERNEL_VERSION = 1;

/** True when at least one triangle of a soup has an area: a file of only flat triangles prints nothing. */
export function hasArea(soup: ArrayLike<number>): boolean {
  for (let i = 0; i + 8 < soup.length; i += 9) {
    const ux = soup[i + 3] - soup[i], uy = soup[i + 4] - soup[i + 1], uz = soup[i + 5] - soup[i + 2];
    const vx = soup[i + 6] - soup[i], vy = soup[i + 7] - soup[i + 1], vz = soup[i + 8] - soup[i + 2];
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 1e-9) return true;
  }
  return false;
}

// ---------------------------------------------------------------- errors

/** A message meant for the UI, no stack trace needed. */
export class KernelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KernelError";
  }
}

export function abortError() {
  const error = new Error("Cancelled.");
  error.name = "AbortError";
  return error;
}

export const isAbortError = (error: unknown) => error instanceof Error && error.name === "AbortError";

const NOT_SOLID = "This shape is not a closed solid. Add a Repair operation first.";

/** Manifold's status words to plain sentences. */
export function statusMessage(status: string) {
  switch (status) {
    case "NotManifold":
      return "The mesh is not a closed solid: some edges are open or shared by more than two faces.";
    case "NonFiniteVertex":
      return "The mesh has corners with invalid coordinates.";
    case "VertexOutOfBounds":
      return "The mesh points at corners that do not exist.";
    case "ResultTooLarge":
      return "The result is too large to build.";
    case "Cancelled":
      return "Cancelled.";
    default:
      return `The mesh could not be used as a solid (${status}).`;
  }
}

export function plainMessage(error: unknown): string {
  if (isAbortError(error)) throw error;
  if (error instanceof KernelError) return error.message;
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return statusMessage((error as { code: string }).code);
  }
  if (error instanceof RangeError) return "The browser ran out of memory for this shape. Lower the resolution or simplify it.";
  if (error instanceof Error && error.message && error.message.length < 200) return error.message;
  return "The shape could not be built.";
}

// ---------------------------------------------------------------- memory

type Deletable = { delete(): void };

/** Owns Manifold objects for one block of work and deletes them at the end. */
export class Scope {
  private owned: Deletable[] = [];
  /** Take ownership. */
  keep<T extends Deletable>(value: T): T {
    this.owned.push(value);
    return value;
  }
  /** Hand ownership to someone else (a cache). */
  release<T extends Deletable>(value: T): T {
    const at = this.owned.indexOf(value);
    if (at >= 0) this.owned.splice(at, 1);
    return value;
  }
  dispose() {
    for (const value of this.owned.splice(0)) {
      try {
        value.delete();
      } catch {
        // Already freed.
      }
    }
  }
}

export async function withScope<T>(fn: (scope: Scope) => Promise<T> | T): Promise<T> {
  const scope = new Scope();
  try {
    return await fn(scope);
  } finally {
    scope.dispose();
  }
}

export const checkAbort = (signal?: AbortSignal) => {
  if (signal?.aborted) throw abortError();
};

/** Let queued messages (a cancel) through between synchronous steps. */
export const yieldToEvents = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------- hashing

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(record[k])}`).join(",")}}`;
}

/** FNV-1a 64-bit as 16 hex characters. */
const FNV_OFFSET = BigInt("0xcbf29ce484222325");
const FNV_PRIME = BigInt("0x100000001b3");
const FNV_MASK = BigInt("0xffffffffffffffff");

export function fnv1a64(text: string): string {
  let h = FNV_OFFSET;
  const prime = FNV_PRIME;
  const mask = FNV_MASK;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

// ---------------------------------------------------------------- assets

export type MeshAsset = { kind: "mesh"; parts: ParsedPart[]; unit: Unit; up: UpAxis; format: string; bytes: number; name: string };
export type DepthAsset = { kind: "depth"; field: Float32Array; width: number; height: number; bytes: number };
export type MaskAsset = { kind: "mask"; mask: Uint8Array; width: number; height: number; bytes: number };
export type BlobAsset = { kind: "image" | "svg"; bytes: number; data: ArrayBuffer };
export type LoadedAsset = MeshAsset | DepthAsset | MaskAsset | BlobAsset;

const count = (n: number) => n.toLocaleString("en-US");

// ---------------------------------------------------------------- shapes

/** A node's geometry while it is being built. */
type Shape = {
  /** Closed solid, or null when the mesh is not one. */
  solid: ManifoldSolid | null;
  /** The mesh when there is no solid. */
  raw: { positions: Float32Array; indices: Uint32Array } | null;
  /** Manifold's status word, "NoError" for a solid. */
  status: string;
  repaired: boolean;
  warnings: string[];
};

type Hooks = { progress?(step: string, fraction?: number): void; signal?: AbortSignal };

type Output = { mesh: TriMesh; bounds: Bounds; report: MeshReport; warnings: string[] };

type CacheEntry = { hash: string; solid: ManifoldSolid | null; raw: Shape["raw"]; output: Output; ms: number };

const NODE_CACHE = 48;
const SOURCE_CACHE = 16;
/** Total triangles kept across cached node results. Big imports evict sooner than small ones. */
const NODE_CACHE_TRIANGLES = 6_000_000;

const toManifoldMat4 = (m: Mat4) => m as unknown as ManifoldMat4;

/**
 * Builds a solid from an indexed mesh. A closed mesh whose faces point inward
 * has a negative volume; Manifold accepts it but every later operation would
 * treat the outside as the inside, so it is flipped here and reported.
 */
function solidFromIndexed(m: ManifoldModule, positions: Float32Array, indices: Uint32Array): { solid: ManifoldSolid | null; status: string; flipped?: boolean } {
  const mesh = new m.Mesh({ numProp: 3, vertProperties: positions, triVerts: indices });
  mesh.merge();
  try {
    let solid = new m.Manifold(mesh);
    const status = solid.status();
    if (status !== "NoError") {
      solid.delete();
      return { solid: null, status };
    }
    if (solid.volume() < 0) {
      solid.delete();
      const flipped = new Uint32Array(indices.length);
      for (let i = 0; i < indices.length; i += 3) {
        flipped[i] = indices[i];
        flipped[i + 1] = indices[i + 2];
        flipped[i + 2] = indices[i + 1];
      }
      const again = new m.Mesh({ numProp: 3, vertProperties: positions, triVerts: flipped });
      again.merge();
      solid = new m.Manifold(again);
      const flippedStatus = solid.status();
      if (flippedStatus !== "NoError") {
        solid.delete();
        return { solid: null, status: flippedStatus };
      }
      return { solid, status: flippedStatus, flipped: true };
    }
    return { solid, status };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "NotManifold";
    return { solid: null, status: code };
  }
}

function soupOf(positions: Float32Array, indices: Uint32Array): Float32Array {
  const out = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    out[i * 3] = positions[v];
    out[i * 3 + 1] = positions[v + 1];
    out[i * 3 + 2] = positions[v + 2];
  }
  return out;
}

/** Connected pieces of an indexed mesh through shared vertices. Returns a label per triangle and the piece count. */
function shellsOf(indices: Uint32Array, vertexCount: number): { label: Int32Array; shells: number } {
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let t = 0; t < indices.length; t += 3) {
    union(indices[t], indices[t + 1]);
    union(indices[t], indices[t + 2]);
  }
  const ids = new Map<number, number>();
  const label = new Int32Array(indices.length / 3);
  for (let t = 0; t < label.length; t++) {
    const root = find(indices[t * 3]);
    let id = ids.get(root);
    if (id === undefined) {
      id = ids.size;
      ids.set(root, id);
    }
    label[t] = id;
  }
  return { label, shells: ids.size };
}

function vertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return normals;
}

// ---------------------------------------------------------------- 2D profiles

function profileBounds(polygons: Vec2[][]): { min: Vec2; max: Vec2 } {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const loop of polygons)
    for (const [x, y] of loop) {
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
    }
  return { min, max };
}

function shiftPolygons(polygons: Vec2[][], dx: number, dy: number): Vec2[][] {
  return polygons.map((loop) => loop.map(([x, y]) => [x + dx, y + dy] as Vec2));
}

/** Glyph outlines of a text in millimetres, y up, cap height = sizeMm. Curves are flattened. */
export async function textPolygons(profile: Extract<ExtrudeSource["profile"], { kind: "text" }>): Promise<Vec2[][]> {
  const face = await fontFace(profile.font);
  const text = fontById(profile.font).capitalsOnly ? profile.text.toUpperCase() : profile.text;
  for (const character of text) {
    if (character === " " || character === "\t") continue;
    if (face.charToGlyph(character).index === 0) throw new KernelError(`The font cannot render "${character}". Use letters, numbers and common punctuation.`);
  }
  const os2 = (face.tables as Record<string, Record<string, number> | undefined>).os2;
  const capHeight = os2?.sCapHeight || face.charToGlyph("H").getBoundingBox().y2 || face.unitsPerEm * 0.7;
  const fontSize = (profile.sizeMm * face.unitsPerEm) / capHeight;
  // Glyph by glyph with kerning, instead of face.getPath: that route applies
  // GSUB substitutions, and opentype.js rejects the chained lookups some
  // display fonts carry. Ligatures are not wanted in solid text anyway.
  const scale = fontSize / face.unitsPerEm;
  const commands: opentype.PathCommand[] = [];
  let pen = 0;
  let previous: opentype.Glyph | null = null;
  for (const character of text) {
    const glyph = face.charToGlyph(character);
    if (previous) pen += face.getKerningValue(previous, glyph) * scale;
    if (character !== " " && character !== "\t") commands.push(...glyph.getPath(pen, 0, fontSize).commands);
    pen += (glyph.advanceWidth ?? face.unitsPerEm / 2) * scale + profile.letterSpacing * fontSize;
    previous = glyph;
  }
  const path = { commands };
  // Chord length in mm for flattened curves: fine enough to print, coarse enough to stay light.
  const step = Math.max(0.05, profile.sizeMm / 60);
  const loops: Vec2[][] = [];
  let current: Vec2[] = [];
  let cx = 0, cy = 0;
  const close = () => {
    if (current.length >= 3) loops.push(current);
    current = [];
  };
  const push = (x: number, y: number) => {
    const last = current[current.length - 1];
    if (last && Math.abs(last[0] - x) < 1e-6 && Math.abs(last[1] + y) < 1e-6) return;
    current.push([x, -y]);
  };
  const curve = (points: Array<[number, number]>) => {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    const n = Math.min(64, Math.max(3, Math.ceil(length / step)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const [x, y] = bezierPoint(points, t);
      push(x, y);
    }
  };
  for (const command of path.commands) {
    if (command.type === "M") {
      close();
      cx = command.x;
      cy = command.y;
      push(cx, cy);
    } else if (command.type === "L") {
      cx = command.x;
      cy = command.y;
      push(cx, cy);
    } else if (command.type === "Q") {
      curve([[cx, cy], [command.x1, command.y1], [command.x, command.y]]);
      cx = command.x;
      cy = command.y;
    } else if (command.type === "C") {
      curve([[cx, cy], [command.x1, command.y1], [command.x2, command.y2], [command.x, command.y]]);
      cx = command.x;
      cy = command.y;
    } else if (command.type === "Z") {
      close();
    }
  }
  close();
  // Drop a repeated closing point.
  for (const loop of loops) {
    const a = loop[0], b = loop[loop.length - 1];
    if (loop.length > 3 && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6) loop.pop();
  }
  if (!loops.length) throw new KernelError("The text has no outline to extrude.");
  const b = profileBounds(loops);
  const dy = -(b.min[1] + b.max[1]) / 2;
  const dx = profile.align === "left" ? -b.min[0] : profile.align === "right" ? -b.max[0] : -(b.min[0] + b.max[0]) / 2;
  return shiftPolygons(loops, dx, dy);
}

function bezierPoint(points: Array<[number, number]>, t: number): [number, number] {
  if (points.length === 3) {
    const [p0, p1, p2] = points;
    const u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
  }
  const [p0, p1, p2, p3] = points;
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

/** Outline of a mask in millimetres, y up, centred on the origin. */
export function maskPolygons(asset: MaskAsset, profile: Extract<ExtrudeSource["profile"], { kind: "mask" }>): Vec2[][] {
  const { width: w, height: h } = asset;
  const binary = new Uint8Array(w * h);
  let filled = 0;
  for (let i = 0; i < binary.length; i++) {
    binary[i] = asset.mask[i] >= 128 ? 1 : 0;
    filled += binary[i];
  }
  if (!filled) throw new KernelError("The mask has no filled area to extrude.");
  const clean = despeckle(binary, w, h, 4);
  const loops: Loop[] = traceLoops(clean, w, h, 0, 0, { level: 0.5, tolerance: profile.simplifyPx, minArea: 2, smooth: profile.smoothing });
  if (!loops.length) throw new KernelError("The mask outline is empty after cleaning. Lower the simplification.");
  const s = profile.mmPerPx;
  const polygons: Vec2[][] = loops.map((loop) => loop.map(([x, y]) => [x * s, -y * s] as Vec2));
  const b = profileBounds(polygons);
  return shiftPolygons(polygons, -(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2);
}

/** Polygons to a CrossSection with area, trying the non-zero then the even-odd fill rule. Owned by the caller. */
export function crossSectionOf(m: ManifoldModule, polygons: Vec2[][], what: string) {
  if (!polygons.length) throw new KernelError(`The ${what} outline is empty.`);
  let cs = new m.CrossSection(polygons as Polygons, "NonZero");
  if (cs.area() <= 1e-9) {
    cs.delete();
    cs = new m.CrossSection(polygons as Polygons, "EvenOdd");
  }
  if (cs.area() <= 1e-9) {
    cs.delete();
    throw new KernelError(`The ${what} outline has no area to extrude.`);
  }
  return cs;
}

/** Round segment count for a corner or join of the given radius. */
const roundSegments = (radius: number) => Math.max(8, Math.min(64, Math.ceil(radius * 6) * 4));

/** Segments for a full circle of the given radius: chords of about 0.75 mm, at least 32, at most 256. */
const circleSegments = (radius: number) => Math.max(32, Math.min(256, 4 * Math.ceil((2 * Math.PI * radius) / 0.75 / 4)));

const AXIS_NAMES = ["x", "y", "z"] as const;
const ARRAY_MAX_COPIES = 400;
const ARRAY_MAX_TRIANGLES = 2_000_000;
/** Raised text starts this far inside the top face so it fuses with the solid. */
const EMBOSS_SINK_MM = 0.05;
/** Ends the source warning for an open mesh; dropped once an op closes it. */
const OPEN_MESH_ADVICE = "Booleans, cuts and hollowing need a closed solid: add a Repair operation.";
/** A script slower than this gets a warning: the editor cannot stop it while it runs. */
const SCRIPT_SLOW_MS = 5000;

// ---------------------------------------------------------------- distance grid

type Grid = {
  nx: number;
  ny: number;
  nz: number;
  origin: Vec3;
  res: number;
  /** Signed distance in mm at each grid point, positive inside. */
  sdf: Float32Array;
  bounds: Box;
};

const GRID_VOXELS = 4_000_000;
const INF = 1e20;

/** Felzenszwalb 1D squared distance transform of f (in place into d). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Squared distance transform along one axis of a 3D grid, in place (voxel units). */
function edtAlong(grid: Float32Array, nx: number, ny: number, nz: number, axis: 0 | 1 | 2) {
  const n = [nx, ny, nz][axis];
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const stride = axis === 0 ? 1 : axis === 1 ? nx : nx * ny;
  const [la, lb] = axis === 0 ? [ny, nz] : axis === 1 ? [nx, nz] : [nx, ny];
  const strideA = axis === 0 ? nx : 1;
  const strideB = axis === 2 ? nx : nx * ny;
  for (let b = 0; b < lb; b++)
    for (let a = 0; a < la; a++) {
      const base = a * strideA + b * strideB;
      for (let i = 0; i < n; i++) f[i] = grid[base + i * stride];
      edt1d(f, n, d, v, z);
      for (let i = 0; i < n; i++) grid[base + i * stride] = d[i];
    }
}

/**
 * Signed distance to a solid sampled on a grid. One ray per grid line along
 * each axis gives the exact crossing positions along that line; the squared
 * distance to those crossings is then spread across the other two axes with
 * a Euclidean distance transform, so every grid point holds its exact
 * distance to the nearest sampled surface point. Inside is decided by the
 * Z rays.
 */
async function distanceGrid(solid: ManifoldSolid, requestedRes: number, marginMm: number, hooks: Hooks, warnings: string[], label: string): Promise<Grid> {
  const box = solid.boundingBox();
  let res = requestedRes;
  const size: Vec3 = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  const dims = (r: number) => size.map((s) => Math.ceil((s + 2 * (marginMm + 2 * r)) / r) + 2) as Vec3;
  let [nx, ny, nz] = dims(res);
  if (nx * ny * nz > GRID_VOXELS) {
    res = res * Math.cbrt((nx * ny * nz) / GRID_VOXELS) * 1.02;
    res = Math.ceil(res * 100) / 100;
    [nx, ny, nz] = dims(res);
    warnings.push(`${label}: resolution coarsened to ${res} mm so the grid stays within memory.`);
  }
  const pad = marginMm + 2 * res;
  // A fractional offset keeps grid lines off flat faces that sit on round numbers.
  const origin: Vec3 = [box.min[0] - pad + 0.37 * res, box.min[1] - pad + 0.37 * res, box.min[2] - pad + 0.37 * res];
  const total = nx * ny * nz;
  const inside = new Uint8Array(total);
  const best = new Float32Array(total).fill(INF);
  const field = new Float32Array(total);
  const at = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const dir: ManifoldVec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const n = [nx, ny, nz];
  let done = 0;
  const rays = ny * nz + nx * nz + nx * ny;
  const crossings: number[] = [];
  for (let axis = 2; axis >= 0; axis--) {
    const [a, b] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    const length = (n[axis] - 1) * res + 2 * res;
    const stride = axis === 0 ? 1 : axis === 1 ? nx : nx * ny;
    field.fill(INF);
    for (let jb = 0; jb < n[b]; jb++) {
      for (let ia = 0; ia < n[a]; ia++) {
        const start: ManifoldVec3 = [origin[0], origin[1], origin[2]];
        start[a] += ia * res;
        start[b] += jb * res;
        start[axis] -= res;
        const end: ManifoldVec3 = [start[0] + dir[axis][0] * length, start[1] + dir[axis][1] * length, start[2] + dir[axis][2] * length];
        const hits = solid.rayCast(start, end);
        crossings.length = 0;
        let entered: number | null = null;
        let lastSign = 0;
        for (const hit of hits) {
          const sign = Math.sign(hit.normal[axis]);
          if (!sign || sign === lastSign) continue; // grazing, or the same crossing hit twice at an edge
          lastSign = sign;
          const g = (hit.position[axis] - origin[axis]) / res;
          crossings.push(g);
          if (axis === 2) {
            if (sign < 0) entered = g;
            else if (entered !== null) {
              const k0 = Math.max(0, Math.ceil(entered)), k1 = Math.min(nz - 1, Math.floor(g));
              for (let k = k0; k <= k1; k++) inside[at(ia, jb, k)] = 1;
              entered = null;
            }
          }
        }
        if (!crossings.length) continue;
        // Exact 1D distance along the line to the nearest crossing.
        const base = axis === 0 ? at(0, ia, jb) : axis === 1 ? at(ia, 0, jb) : at(ia, jb, 0);
        let c = 0;
        for (let i = 0; i < n[axis]; i++) {
          while (c < crossings.length - 1 && Math.abs(crossings[c + 1] - i) <= Math.abs(crossings[c] - i)) c++;
          const d = Math.abs(crossings[c] - i);
          field[base + i * stride] = d * d;
        }
      }
      done += n[a];
      if ((jb & 15) === 15) {
        hooks.progress?.(`${label}: scanning`, (0.5 * done) / rays);
        await yieldToEvents();
        checkAbort(hooks.signal);
      }
    }
    hooks.progress?.(`${label}: measuring distances`, 0.5 + (0.15 * (2 - axis)) / 3);
    await yieldToEvents();
    checkAbort(hooks.signal);
    edtAlong(field, nx, ny, nz, a as 0 | 1 | 2);
    edtAlong(field, nx, ny, nz, b as 0 | 1 | 2);
    for (let i = 0; i < total; i++) if (field[i] < best[i]) best[i] = field[i];
  }
  const sdf = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const d = Math.sqrt(best[i]) * res;
    sdf[i] = inside[i] ? d : -d;
  }
  const bounds: Box = {
    min: [origin[0], origin[1], origin[2]],
    max: [origin[0] + (nx - 1) * res, origin[1] + (ny - 1) * res, origin[2] + (nz - 1) * res],
  };
  return { nx, ny, nz, origin, res, sdf, bounds };
}

/** Trilinear lookup into the grid, for Manifold.levelSet. Outside the grid counts as far outside. */
function gridSampler(grid: Grid): (p: ManifoldVec3) => number {
  const { nx, ny, nz, origin, res, sdf } = grid;
  return (p) => {
    const gx = (p[0] - origin[0]) / res, gy = (p[1] - origin[1]) / res, gz = (p[2] - origin[2]) / res;
    if (gx < 0 || gy < 0 || gz < 0 || gx > nx - 1 || gy > ny - 1 || gz > nz - 1) return -4 * res;
    const x0 = Math.min(nx - 2, Math.floor(gx)), y0 = Math.min(ny - 2, Math.floor(gy)), z0 = Math.min(nz - 2, Math.floor(gz));
    const tx = gx - x0, ty = gy - y0, tz = gz - z0;
    const i000 = (z0 * ny + y0) * nx + x0;
    const i100 = i000 + 1, i010 = i000 + nx, i110 = i010 + 1;
    const i001 = i000 + nx * ny, i101 = i001 + 1, i011 = i001 + nx, i111 = i011 + 1;
    const c00 = sdf[i000] * (1 - tx) + sdf[i100] * tx;
    const c10 = sdf[i010] * (1 - tx) + sdf[i110] * tx;
    const c01 = sdf[i001] * (1 - tx) + sdf[i101] * tx;
    const c11 = sdf[i011] * (1 - tx) + sdf[i111] * tx;
    const c0 = c00 * (1 - ty) + c10 * ty;
    const c1 = c01 * (1 - ty) + c11 * ty;
    return c0 * (1 - tz) + c1 * tz;
  };
}

// ---------------------------------------------------------------- the kernel

export class Kernel {
  private assets = new Map<string, LoadedAsset>();
  private nodeCache = new Map<string, CacheEntry>();
  private sourceCache = new Map<string, { shape: Shape }>();
  private module: ManifoldModule | null = null;

  async ready() {
    this.module ??= await manifold();
    return { manifoldVersion: MANIFOLD_VERSION };
  }

  private async m() {
    return (this.module ??= await manifold());
  }

  // -------------------------------------------------------------- assets

  loadAsset(payload: AssetPayload): KernelResults["load-asset"] {
    const bytes = payload.bytes.byteLength;
    if (payload.kind === "mesh") {
      const format = (payload.format ?? payload.name.split(".").pop() ?? "").toLowerCase();
      let parts: ParsedPart[];
      let convention: { unit: Unit; up: UpAxis };
      const warnings: string[] = [];
      if (format === "3mf") {
        const read = readThreeMfLite(payload.bytes);
        parts = read.parts.map((p) => ({ name: p.name, triangles: p.triangles, bounds: boundsOfPositions(p.triangles) }));
        convention = FORMAT_DEFAULTS["3mf"];
        warnings.push(...read.warnings);
      } else {
        const name = /\.(stl|obj|glb|gltf|ply)$/i.test(payload.name) ? payload.name : `${payload.name}.${format || "stl"}`;
        const files = parseFile(name, payload.bytes);
        parts = files.flatMap((f) => f.parts);
        const first = files[0];
        convention = { unit: first.unit, up: first.up };
        for (const f of files) warnings.push(...f.warnings);
      }
      const triangles = parts.reduce((n, p) => n + p.triangles.length / 9, 0);
      if (!parts.length || !triangles) throw new KernelError("This file has no triangles.");
      // Repair drops flat triangles, so a file of nothing else would join the plate as an empty object.
      if (!parts.some((p) => hasArea(p.triangles))) throw new KernelError("Every triangle in this file is flat, so there is nothing to print.");
      this.dropAsset(payload.id);
      this.assets.set(payload.id, { kind: "mesh", parts, unit: convention.unit, up: convention.up, format: format as InputFormat, bytes, name: payload.name });
      const summary = `${count(triangles)} triangles${parts.length > 1 ? ` in ${parts.length} parts` : ""}${warnings.length ? `. ${warnings[0]}` : ""}`;
      return { assetId: payload.id, summary, triangles, parts: parts.map((p) => p.name) };
    }
    if (payload.kind === "depth") {
      const { width, height } = payload;
      if (!width || !height) throw new KernelError("Depth data needs a width and a height.");
      if (bytes !== width * height * 4) throw new KernelError(`Depth data is ${count(bytes)} bytes, expected ${count(width * height * 4)} for ${width} x ${height}.`);
      const field = new Float32Array(payload.bytes.slice(0));
      for (let i = 0; i < field.length; i++) {
        const v = field[i];
        if (!(v >= 0 && v <= 1)) throw new KernelError("Depth data holds values outside 0 to 1.");
      }
      this.dropAsset(payload.id);
      this.assets.set(payload.id, { kind: "depth", field, width, height, bytes });
      return { assetId: payload.id, summary: `${width} x ${height} depth field`, width, height };
    }
    if (payload.kind === "mask") {
      const { width, height } = payload;
      if (!width || !height) throw new KernelError("A mask needs a width and a height.");
      if (bytes !== width * height) throw new KernelError(`Mask data is ${count(bytes)} bytes, expected ${count(width * height)} for ${width} x ${height}.`);
      const mask = new Uint8Array(payload.bytes.slice(0));
      let filled = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i] >= 128) filled++;
      this.dropAsset(payload.id);
      this.assets.set(payload.id, { kind: "mask", mask, width, height, bytes });
      return { assetId: payload.id, summary: `${width} x ${height} mask, ${Math.round((100 * filled) / mask.length)}% filled`, width, height };
    }
    this.dropAsset(payload.id);
    this.assets.set(payload.id, { kind: payload.kind, bytes, data: payload.bytes });
    return { assetId: payload.id, summary: `${payload.kind} asset, ${count(bytes)} bytes`, width: payload.width, height: payload.height };
  }

  dropAsset(id: string): boolean {
    return this.assets.delete(id);
  }

  hasAsset(id: string) {
    return this.assets.has(id);
  }

  /** Free every cached solid. */
  dispose() {
    for (const entry of this.nodeCache.values()) entry.solid?.delete();
    this.nodeCache.clear();
    for (const entry of this.sourceCache.values()) entry.shape.solid?.delete();
    this.sourceCache.clear();
    this.assets.clear();
  }

  // -------------------------------------------------------------- hashing

  private assetRefs(node: SceneNode): Array<{ id: string; bytes: number }> {
    const ids: string[] = [];
    const s = node.source;
    if (s.kind === "relief" && s.depthAssetId) ids.push(s.depthAssetId);
    else if (s.kind === "mesh") ids.push(s.assetId);
    else if (s.kind === "extrude" && s.profile.kind === "mask") ids.push(s.profile.assetId);
    else if (s.kind === "generator") ids.push(...generatorAssetIds(s));
    return ids.map((id) => ({ id, bytes: this.assets.get(id)?.bytes ?? -1 }));
  }

  private enabledOps(node: SceneNode) {
    return node.ops.filter((op) => op.enabled).map((op) => ({ type: op.type, params: op.params }));
  }

  private sourceHash(node: SceneNode) {
    return fnv1a64(stable({ v: KERNEL_VERSION, manifold: MANIFOLD_VERSION, source: node.source, assets: this.assetRefs(node) }));
  }

  private nodeHash(node: SceneNode, deps: Array<{ node: SceneNode; hash: string }>) {
    const ops = this.enabledOps(node);
    const hasBoolean = ops.some((op) => op.type === "boolean");
    return fnv1a64(
      stable({
        v: KERNEL_VERSION,
        manifold: MANIFOLD_VERSION,
        source: node.source,
        assets: this.assetRefs(node),
        ops,
        deps: deps.map((d) => ({ id: d.node.id, hash: d.hash, matrix: matrixOf(d.node.transform).map((x) => Math.round(x * 1e6) / 1e6) })),
        self: hasBoolean ? matrixOf(node.transform).map((x) => Math.round(x * 1e6) / 1e6) : undefined,
      }),
    );
  }

  // -------------------------------------------------------------- evaluate

  async evaluate(nodes: SceneNode[], only?: string[], known?: Record<string, string>, hooks: Hooks = {}): Promise<EvaluateResult> {
    const m = await this.m();
    checkAbort(hooks.signal);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const doc = { nodes } as unknown as StudioDocument;
    const wanted = only ? only.map((id) => byId.get(id)).filter((n): n is SceneNode => !!n) : nodes.filter((n) => n.visible);

    // Dependencies first, in a stable order, with loops detected.
    const order: SceneNode[] = [];
    const state = new Map<string, "visiting" | "done">();
    const cyclic = new Set<string>();
    const visit = (node: SceneNode) => {
      const current = state.get(node.id);
      if (current === "done") return;
      if (current === "visiting") {
        cyclic.add(node.id);
        return;
      }
      state.set(node.id, "visiting");
      for (const dep of nodeDependencies(doc, node)) {
        visit(dep);
        if (cyclic.has(dep.id)) cyclic.add(node.id);
      }
      state.set(node.id, "done");
      order.push(node);
    };
    for (const node of wanted) visit(node);

    const results: EvaluatedNode[] = [];
    const unchanged: string[] = [];
    const failed: EvaluateResult["failed"] = [];
    const hashes = new Map<string, string>();
    const entries = new Map<string, CacheEntry>();
    const failedIds = new Set<string>();
    const total = order.length;

    for (let index = 0; index < order.length; index++) {
      const node = order[index];
      checkAbort(hooks.signal);
      hooks.progress?.(`Building ${node.name}`, index / total);
      const deps = nodeDependencies(doc, node);
      if (cyclic.has(node.id)) {
        failed.push({ nodeId: node.id, message: "Two objects cut each other in a loop. Remove one of the Booleans." });
        failedIds.add(node.id);
        continue;
      }
      const missing = deps.find((d) => failedIds.has(d.id));
      if (missing) {
        failed.push({ nodeId: node.id, message: `"${missing.name}" could not be built, so this boolean has nothing to work with.` });
        failedIds.add(node.id);
        continue;
      }
      const hash = this.nodeHash(
        node,
        deps.map((d) => ({ node: d, hash: hashes.get(d.id)! })),
      );
      hashes.set(node.id, hash);
      const isKnown = known?.[node.id] === hash;
      let entry = this.nodeCache.get(hash);
      if (entry) {
        this.touch(this.nodeCache, hash);
      } else {
        try {
          entry = await this.evaluateNode(m, node, hash, deps, hooks, index, total, entries);
        } catch (error) {
          if (isAbortError(error)) throw error;
          failed.push({ nodeId: node.id, message: plainMessage(error) });
          failedIds.add(node.id);
          continue;
        }
      }
      entries.set(node.id, entry);
      if (isKnown) {
        unchanged.push(node.id);
        continue;
      }
      results.push({
        nodeId: node.id,
        hash,
        mesh: {
          positions: entry.output.mesh.positions.slice(),
          indices: entry.output.mesh.indices.slice(),
          normals: entry.output.mesh.normals?.slice(),
        },
        bounds: entry.output.bounds,
        report: entry.output.report,
        warnings: entry.output.warnings.slice(),
        ms: entry.ms,
      });
      await yieldToEvents();
    }
    hooks.progress?.("Done", 1);
    return { results, unchanged, failed };
  }

  /** The cached solid of a node evaluated earlier, borrowed (do not delete). */
  cachedSolid(hash: string): ManifoldSolid | null {
    return this.nodeCache.get(hash)?.solid ?? null;
  }

  /** Evaluate one node and return its cached entry, building the node if needed. */
  async evaluateOne(nodes: SceneNode[], nodeId: string, hooks: Hooks = {}): Promise<{ entry: CacheEntry; evaluated: EvaluatedNode }> {
    const result = await this.evaluate(nodes, [nodeId], undefined, hooks);
    const failure = result.failed.find((f) => f.nodeId === nodeId);
    if (failure) throw new KernelError(failure.message);
    const evaluated = result.results.find((r) => r.nodeId === nodeId);
    if (!evaluated) throw new KernelError("This object could not be built. Undo the last change and try again.");
    const entry = this.nodeCache.get(evaluated.hash);
    if (!entry) throw new KernelError("This object changed while it was building. Try again.");
    return { entry, evaluated };
  }

  private touch<V>(cache: Map<string, V>, key: string) {
    const value = cache.get(key);
    if (value === undefined) return;
    cache.delete(key);
    cache.set(key, value);
  }

  private remember(hash: string, entry: CacheEntry) {
    this.nodeCache.set(hash, entry);
    const triangles = (e: CacheEntry) => e.output.mesh.indices.length / 3;
    let total = 0;
    for (const e of this.nodeCache.values()) total += triangles(e);
    // Evict the oldest entries by count and by triangle budget, always keeping the newest.
    while (this.nodeCache.size > 1 && (this.nodeCache.size > NODE_CACHE || total > NODE_CACHE_TRIANGLES)) {
      const oldest = this.nodeCache.keys().next().value as string;
      const victim = this.nodeCache.get(oldest);
      if (!victim || oldest === hash) break;
      total -= triangles(victim);
      victim.solid?.delete();
      this.nodeCache.delete(oldest);
    }
  }

  private async evaluateNode(m: ManifoldModule, node: SceneNode, hash: string, deps: SceneNode[], hooks: Hooks, index: number, total: number, depEntries: Map<string, CacheEntry>): Promise<CacheEntry> {
    const started = performance.now();
    const step = (name: string, fraction = 0) => hooks.progress?.(`${node.name}: ${name}`, (index + Math.min(0.95, fraction)) / total);
    return withScope(async (scope) => {
      const source = await this.sourceShape(m, node, hooks, step);
      const warnings = [...source.warnings];
      // Work on the borrowed source; every op result is owned by the scope.
      let shape: Shape = { ...source, warnings: [] };
      const borrowed = source.solid;
      const enabled = node.ops.filter((op) => op.enabled);
      for (let i = 0; i < enabled.length; i++) {
        const op = enabled[i];
        checkAbort(hooks.signal);
        if (!isOpType(op.type)) {
          warnings.push(`Unknown operation "${op.type}" was skipped.`);
          continue;
        }
        const type: OpType = op.type;
        const label = OPS[type].label;
        step(label, 0.1 + (0.7 * i) / enabled.length);
        const next = await this.applyOp(m, scope, shape, type, op.params, node, deps, depEntries, hooks, (name, f) => step(`${label}, ${name}`, 0.1 + (0.7 * (i + (f ?? 0))) / enabled.length));
        warnings.push(...next.warnings);
        if (next.solid && next.solid !== shape.solid && shape.solid && shape.solid !== borrowed) scope.release(shape.solid).delete();
        shape = next;
        await yieldToEvents();
      }
      step("finishing", 0.9);
      // The source's "not a closed solid" advice is stale once an op (Repair, say) closed the mesh.
      if (shape.solid && enabled.length) {
        for (let w = warnings.length - 1; w >= 0; w--) if (warnings[w].endsWith(OPEN_MESH_ADVICE)) warnings.splice(w, 1);
      }
      let solid = shape.solid;
      if (solid && solid === borrowed) {
        // Own a copy for the cache. Reading a property applies the lazy transform once, so later ray casts and booleans do not repeat it.
        solid = scope.keep(solid.transform(toManifoldMat4(IDENTITY_MAT4)));
        solid.numVert();
      }
      const output = this.output(m, scope, { ...shape, solid }, warnings);
      if (solid) scope.release(solid);
      const entry: CacheEntry = { hash, solid, raw: solid ? null : shape.raw, output, ms: Math.round(performance.now() - started) };
      this.remember(hash, entry);
      return entry;
    });
  }

  // -------------------------------------------------------------- sources

  private async sourceShape(m: ManifoldModule, node: SceneNode, hooks: Hooks, step: (name: string, fraction?: number) => void): Promise<Shape> {
    const key = this.sourceHash(node);
    const cached = this.sourceCache.get(key);
    if (cached) {
      this.touch(this.sourceCache, key);
      return cached.shape;
    }
    step("source", 0.02);
    const shape = await this.buildSource(m, node, hooks, step);
    this.sourceCache.set(key, { shape });
    while (this.sourceCache.size > SOURCE_CACHE) {
      const oldest = this.sourceCache.keys().next().value as string;
      this.sourceCache.get(oldest)?.shape.solid?.delete();
      this.sourceCache.delete(oldest);
    }
    return shape;
  }

  private async buildSource(m: ManifoldModule, node: SceneNode, hooks: Hooks, step: (name: string, fraction?: number) => void): Promise<Shape> {
    const s = node.source;
    switch (s.kind) {
      case "relief":
        return this.reliefShape(m, s);
      case "mesh":
        return this.meshShape(m, s, hooks, step);
      case "primitive":
        return this.primitiveShape(m, s);
      case "extrude":
        return this.extrudeShape(m, s);
      case "script":
        return this.scriptShape(m, s, step);
      case "generator": {
        step("generating", 0.05);
        const built = await buildGenerator(m, s, this.assets, { signal: hooks.signal, progress: step });
        return { solid: built.solid, raw: null, status: "NoError", repaired: false, warnings: built.warnings };
      }
    }
  }

  /**
   * Runs the node's code in the worker (see script.ts for what that means)
   * and keeps the returned solid. Cached like every source by the hash of
   * the code and its params.
   */
  private scriptShape(m: ManifoldModule, source: ScriptSource, step: (name: string, fraction?: number) => void): Shape {
    step("running the script", 0.05);
    const run = runScript(m, source.code, source.params ?? {});
    if (!run.ok) throw new KernelError(run.message);
    const { solid, status } = run;
    if (status !== "NoError") {
      solid.delete();
      throw new KernelError(`The script returned a shape that is not a closed solid. ${statusMessage(status)}`);
    }
    if (solid.isEmpty()) {
      solid.delete();
      throw new KernelError("The script returned an empty shape. Check its dimensions.");
    }
    const warnings: string[] = [];
    if (run.ms > SCRIPT_SLOW_MS) warnings.push(`The script took ${(run.ms / 1000).toFixed(1)} s. The editor cannot stop a script while it runs, so keep them quick.`);
    return { solid, raw: null, status, repaired: false, warnings };
  }

  private async reliefShape(m: ManifoldModule, source: ReliefSource): Promise<Shape> {
    let raw: Float32Array, width: number, height: number;
    if (source.depthAssetId) {
      const asset = this.assets.get(source.depthAssetId);
      if (!asset) throw new KernelError("The depth data for this relief is not loaded yet.");
      if (asset.kind !== "depth") throw new KernelError("The relief points at an asset that is not depth data.");
      raw = asset.field;
      width = asset.width;
      height = asset.height;
    } else {
      width = source.width;
      height = source.height;
      raw = new Float32Array(width * height);
    }
    const prepared = prepareField(raw, width, height, source.recipe, FIELD_SIZE);
    const field = await addLettering(prepared, FIELD_SIZE, source.recipe);
    const relief = buildRelief(field, FIELD_SIZE, FIELD_SIZE, source.recipe);
    const { solid, status } = solidFromIndexed(m, relief.positions, relief.indices);
    if (!solid) throw new KernelError(`The relief could not be closed into a solid. ${statusMessage(status)}`);
    return { solid, raw: null, status, repaired: false, warnings: [] };
  }

  private async meshShape(m: ManifoldModule, source: MeshSource, hooks: Hooks, step: (name: string, fraction?: number) => void): Promise<Shape> {
    const asset = this.assets.get(source.assetId);
    if (!asset) throw new KernelError("The mesh file for this object is not loaded yet. Wait a moment or reopen the project.");
    if (asset.kind !== "mesh") throw new KernelError("This object points at a file that is not a mesh. Import the mesh again.");
    let parts = asset.parts;
    if (source.part !== undefined) {
      const part = asset.parts[source.part];
      if (!part) throw new KernelError(`This file has ${asset.parts.length} parts, so part ${source.part + 1} does not exist.`);
      parts = [part];
    }
    const total = parts.reduce((n, p) => n + p.triangles.length, 0);
    const soup = new Float32Array(total);
    let offset = 0;
    const affine = sourceAffine(source.unit, source.up);
    for (const part of parts) {
      applyAffine(part.triangles, affine, soup.subarray(offset, offset + part.triangles.length));
      offset += part.triangles.length;
    }
    const warnings: string[] = [];
    let welded = weld(soup);
    let built = solidFromIndexed(m, welded.positions, welded.indices);
    let repaired = false;
    if (!built.solid && source.repair) {
      step("repairing", 0.05);
      await yieldToEvents();
      checkAbort(hooks.signal);
      const result = repairMesh(soup, { maxHoleEdges: Infinity, removeSmallShells: false }, (name) => step(`repairing, ${name.toLowerCase()}`, 0.05));
      welded = weld(result.triangles);
      built = solidFromIndexed(m, welded.positions, welded.indices);
      repaired = true;
      if (built.solid) warnings.push("The mesh was repaired on import so it is a closed solid.");
    }
    if (!built.solid) {
      warnings.push(`${statusMessage(built.status)} ${OPEN_MESH_ADVICE}`);
      return { solid: null, raw: welded, status: built.status, repaired, warnings };
    }
    if (built.flipped) warnings.push("The faces pointed inward, so the mesh was flipped to face outward.");
    return { solid: built.solid, raw: null, status: "NoError", repaired, warnings };
  }

  private primitiveShape(m: ManifoldModule, source: PrimitiveSource): Shape {
    const p = source.params;
    const { Manifold, CrossSection } = m;
    let solid: ManifoldSolid;
    switch (source.shape) {
      case "box":
        solid = Manifold.cube([p.widthMm, p.depthMm, p.heightMm], true).translate([0, 0, p.heightMm / 2]);
        break;
      case "cylinder":
        solid = Manifold.cylinder(p.heightMm, p.radiusMm, p.radiusMm, p.segments);
        break;
      case "sphere":
        solid = Manifold.sphere(p.radiusMm, p.segments).translate([0, 0, p.radiusMm]);
        break;
      case "cone":
        solid = Manifold.cylinder(p.heightMm, p.radiusMm, p.radiusTopMm, p.segments);
        break;
      case "plate": {
        const corner = Math.min(p.cornerMm, p.widthMm / 2, p.depthMm / 2);
        if (corner > 0) {
          const inner = CrossSection.square([Math.max(1e-3, p.widthMm - 2 * corner), Math.max(1e-3, p.depthMm - 2 * corner)], true);
          const rounded = inner.offset(corner, "Round", 2, roundSegments(corner));
          solid = rounded.extrude(p.heightMm);
          inner.delete();
          rounded.delete();
        } else {
          const square = CrossSection.square([p.widthMm, p.depthMm], true);
          solid = square.extrude(p.heightMm);
          square.delete();
        }
        break;
      }
    }
    if (solid.isEmpty()) {
      solid.delete();
      throw new KernelError("The primitive has no volume. Check its dimensions.");
    }
    return { solid, raw: null, status: "NoError", repaired: false, warnings: [] };
  }

  private crossSection(m: ManifoldModule, polygons: Vec2[][], what: string) {
    return crossSectionOf(m, polygons, what);
  }

  private async extrudeShape(m: ManifoldModule, source: ExtrudeSource): Promise<Shape> {
    const { CrossSection } = m;
    const warnings: string[] = [];
    let polygons: Vec2[][];
    let what: string;
    if (source.profile.kind === "text") {
      polygons = await textPolygons(source.profile);
      what = "text";
    } else {
      const asset = this.assets.get(source.profile.assetId);
      if (!asset) throw new KernelError("The mask for this shape is not loaded yet.");
      if (asset.kind !== "mask") throw new KernelError("This shape points at an asset that is not a mask.");
      polygons = maskPolygons(asset, source.profile);
      what = "mask";
    }
    return withScope((scope) => {
      const profile = scope.keep(this.crossSection(m, polygons, what));
      const base = source.base;
      if (base.shape === "none") {
        if (source.engrave) throw new KernelError("Engraving needs a base plate to cut into. Choose a base shape.");
        const solid = profile.extrude(source.heightMm);
        return { solid, raw: null, status: "NoError", repaired: false, warnings };
      }
      const b = profileBounds(polygons);
      const centre: Vec2 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
      const width = b.max[0] - b.min[0] + 2 * base.marginMm;
      const depth = b.max[1] - b.min[1] + 2 * base.marginMm;
      let plate: InstanceType<typeof CrossSection>;
      if (base.shape === "outline") {
        plate = base.marginMm > 0 ? scope.keep(profile.offset(base.marginMm, "Round", 2, roundSegments(base.marginMm))) : profile;
      } else if (base.shape === "rounded" && base.cornerMm > 0) {
        const corner = Math.min(base.cornerMm, width / 2, depth / 2);
        const inner = scope.keep(CrossSection.square([Math.max(1e-3, width - 2 * corner), Math.max(1e-3, depth - 2 * corner)], true));
        plate = scope.keep(scope.keep(inner.offset(corner, "Round", 2, roundSegments(corner))).translate(centre));
      } else {
        plate = scope.keep(scope.keep(CrossSection.square([width, depth], true)).translate(centre));
      }
      const plateSolid = scope.keep(plate.extrude(base.thicknessMm));
      if (source.engrave) {
        const depthMm = Math.min(source.heightMm, base.thicknessMm);
        if (source.heightMm >= base.thicknessMm) warnings.push("The engraving is as deep as the base plate, so it cuts right through it.");
        const cutter = scope.keep(scope.keep(profile.extrude(depthMm + 0.01)).translate([0, 0, base.thicknessMm - depthMm]));
        const solid = plateSolid.subtract(cutter);
        if (solid.isEmpty()) {
          solid.delete();
          throw new KernelError("The engraving removed the whole base plate.");
        }
        return { solid, raw: null, status: "NoError", repaired: false, warnings };
      }
      const raised = scope.keep(scope.keep(profile.extrude(source.heightMm)).translate([0, 0, base.thicknessMm]));
      const solid = plateSolid.add(raised);
      return { solid, raw: null, status: "NoError", repaired: false, warnings };
    });
  }

  // -------------------------------------------------------------- operations

  private needSolid(shape: Shape): ManifoldSolid {
    if (!shape.solid) throw new KernelError(NOT_SOLID);
    return shape.solid;
  }

  private async applyOp(
    m: ManifoldModule,
    scope: Scope,
    shape: Shape,
    type: OpType,
    rawParams: Record<string, unknown>,
    node: SceneNode,
    deps: SceneNode[],
    depEntries: Map<string, CacheEntry>,
    hooks: Hooks,
    progress: (name: string, fraction?: number) => void,
  ): Promise<Shape> {
    // A Boolean added before its partner is chosen changes nothing yet; it is not an error.
    if (type === "boolean" && !rawParams.withNodeId) return { ...shape, warnings: ["Boolean needs a second object. Choose one under With object; nothing changes until then."] };
    let params: OpParams<OpType>;
    try {
      params = parseOpParams(type, rawParams);
    } catch (error) {
      throw new KernelError(opParamsError(type, error));
    }
    const warnings: string[] = [];
    const next = (solid: ManifoldSolid, extra: string[] = []): Shape => {
      if (solid.isEmpty()) {
        solid.delete();
        throw new KernelError(`${OPS[type].label} left nothing of the shape.`);
      }
      scope.keep(solid);
      return { solid, raw: null, status: "NoError", repaired: shape.repaired, warnings: [...warnings, ...extra] };
    };
    /** A deformer's outcome as the next shape: a null solid keeps the input, and its warnings say why. */
    const settle = (outcome: DeformOutcome): Shape => {
      if (!outcome.ok) throw outcome.cancelled ? abortError() : new KernelError(outcome.message);
      if (!outcome.solid) return { ...shape, warnings: [...warnings, ...outcome.warnings] };
      return next(outcome.solid, outcome.warnings);
    };
    const deformHooks = () => ({ ctx: this.context(m, scope, hooks), signal: hooks.signal, progress });
    const { Manifold } = m;
    switch (type) {
      case "mirror": {
        const p = params as OpParams<"mirror">;
        const axis = p.axis === "x" ? 0 : p.axis === "y" ? 1 : 2;
        if (shape.solid) {
          const box = shape.solid.boundingBox();
          const c = (box.min[axis] + box.max[axis]) / 2;
          const shift: ManifoldVec3 = [0, 0, 0];
          shift[axis] = -c;
          const normal: ManifoldVec3 = [0, 0, 0];
          normal[axis] = 1;
          const moved = scope.keep(shape.solid.translate(shift));
          const mirrored = scope.keep(moved.mirror(normal));
          shift[axis] = c;
          return next(mirrored.translate(shift));
        }
        const raw = shape.raw!;
        const bounds = boundsOfPositions(raw.positions);
        const c = (bounds.min[axis] + bounds.max[axis]) / 2;
        const positions = raw.positions.slice();
        for (let i = axis; i < positions.length; i += 3) positions[i] = 2 * c - positions[i];
        const indices = raw.indices.slice();
        for (let t = 0; t < indices.length; t += 3) {
          const tmp = indices[t + 1];
          indices[t + 1] = indices[t + 2];
          indices[t + 2] = tmp;
        }
        return { ...shape, raw: { positions, indices }, warnings };
      }
      case "plane-cut": {
        const p = params as OpParams<"plane-cut">;
        const solid = this.needSolid(shape);
        const normal: ManifoldVec3 = [0, 0, 0];
        normal[p.axis === "x" ? 0 : p.axis === "y" ? 1 : 2] = p.keep === "above" ? 1 : -1;
        const offset = p.keep === "above" ? p.offsetMm : -p.offsetMm;
        const cut = solid.trimByPlane(normal, offset);
        if (cut.isEmpty()) {
          cut.delete();
          throw new KernelError("The cut removed the whole shape. Move the plane or keep the other side.");
        }
        return next(cut);
      }
      case "flatten-base": {
        const p = params as OpParams<"flatten-base">;
        const solid = this.needSolid(shape);
        const box = solid.boundingBox();
        const level = box.min[2] + p.heightMm;
        if (level >= box.max[2]) throw new KernelError("Flatten base would remove the whole shape. Lower the height.");
        const cut = scope.keep(solid.trimByPlane([0, 0, 1], level));
        return next(cut.translate([0, 0, -level]));
      }
      case "hole": {
        const p = params as OpParams<"hole">;
        const solid = this.needSolid(shape);
        const box = solid.boundingBox();
        const axis = p.axis === "x" ? 0 : p.axis === "y" ? 1 : 2;
        // The two axes the position is given on: z uses (x, y), x uses (y, z), y uses (x, z).
        const [a, b] = axis === 2 ? [0, 1] : axis === 0 ? [1, 2] : [0, 2];
        const radius = p.diameterMm / 2;
        const misses = p.aMm + radius <= box.min[a] || p.aMm - radius >= box.max[a] || p.bMm + radius <= box.min[b] || p.bMm - radius >= box.max[b];
        if (misses) {
          warnings.push(`The hole at ${AXIS_NAMES[a]} = ${p.aMm} mm, ${AXIS_NAMES[b]} = ${p.bMm} mm lies outside the shape, so nothing was drilled.`);
          return { ...shape, warnings };
        }
        const span = box.max[axis] - box.min[axis];
        const through = p.depthMm <= 0 || p.depthMm >= span;
        const depth = through ? span : p.depthMm;
        // The drill pokes 1 mm out of the entry face, and out of the exit face when it goes through, so no faces are left coplanar.
        const length = depth + (through ? 2 : 1);
        let drill = scope.keep(Manifold.cylinder(length, radius, radius, circleSegments(radius)));
        if (axis === 0) drill = scope.keep(drill.rotate([0, 90, 0]));
        else if (axis === 1) drill = scope.keep(drill.rotate([-90, 0, 0]));
        const at: ManifoldVec3 = [0, 0, 0];
        at[axis] = through ? box.min[axis] - 1 : box.max[axis] - depth;
        at[a] = p.aMm;
        at[b] = p.bMm;
        drill = scope.keep(drill.translate(at));
        return next(solid.subtract(drill));
      }
      case "base-plate": {
        const p = params as OpParams<"base-plate">;
        const bounds = shape.solid ? shape.solid.boundingBox() : boundsOfPositions(shape.raw!.positions);
        const profile = this.plateProfile(m, scope, p, bounds, shape.solid, warnings);
        const plateSolid = scope.keep(scope.keep(profile.extrude(p.thicknessMm)).translate([0, 0, bounds.min[2] - p.thicknessMm]));
        if (shape.solid) {
          const result = scope.keep(shape.solid.add(plateSolid));
          const pieces = result.decompose();
          const remaining = pieces.length;
          for (const piece of pieces) piece.delete();
          if (remaining > 1) warnings.push(`The plate does not reach every piece: ${remaining} pieces remain. Raise the margin or add Flatten base before it.`);
          scope.release(result);
          return next(result);
        }
        // Not a closed solid: the plate is appended as its own closed piece under the raw triangles.
        const raw = shape.raw!;
        const mesh = plateSolid.getMesh();
        const stride = mesh.numProp;
        const plateVertices = mesh.numVert;
        const positions = new Float32Array(raw.positions.length + plateVertices * 3);
        positions.set(raw.positions);
        for (let v = 0; v < plateVertices; v++) {
          positions[raw.positions.length + v * 3] = mesh.vertProperties[v * stride];
          positions[raw.positions.length + v * 3 + 1] = mesh.vertProperties[v * stride + 1];
          positions[raw.positions.length + v * 3 + 2] = mesh.vertProperties[v * stride + 2];
        }
        const offset = raw.positions.length / 3;
        const indices = new Uint32Array(raw.indices.length + mesh.triVerts.length);
        indices.set(raw.indices);
        for (let i = 0; i < mesh.triVerts.length; i++) indices[raw.indices.length + i] = mesh.triVerts[i] + offset;
        warnings.push("The shape is not a closed solid, so the plate was built from its bounds and sits under it as a separate piece. Add a Repair operation before the plate to fuse them.");
        return { ...shape, raw: { positions, indices }, warnings };
      }
      case "array": {
        const p = params as OpParams<"array">;
        const total = p.countX * p.countY;
        if (total > ARRAY_MAX_COPIES) throw new KernelError(`Array would make ${count(total)} copies. The limit is ${ARRAY_MAX_COPIES}: lower the counts.`);
        if (total === 1) return { ...shape, warnings: [] };
        const triangles = shape.solid ? shape.solid.numTri() : shape.raw!.indices.length / 3;
        if (triangles * total > ARRAY_MAX_TRIANGLES) {
          throw new KernelError(`Array would make ${count(triangles * total)} triangles. The limit is ${count(ARRAY_MAX_TRIANGLES)}: add a Simplify operation before it or lower the counts.`);
        }
        const bounds = shape.solid ? shape.solid.boundingBox() : boundsOfPositions(shape.raw!.positions);
        const stepX = bounds.max[0] - bounds.min[0] + p.spacingXMm;
        const stepY = bounds.max[1] - bounds.min[1] + p.spacingYMm;
        if (shape.solid) {
          const solid = shape.solid;
          const copies: ManifoldSolid[] = [];
          for (let j = 0; j < p.countY; j++)
            for (let i = 0; i < p.countX; i++) copies.push(i === 0 && j === 0 ? solid : scope.keep(solid.translate([i * stepX, j * stepY, 0])));
          // Copies with a gap never touch, so a topological compose is exact and fast. Touching copies need a real union.
          const touching = (p.countX > 1 && p.spacingXMm <= 0) || (p.countY > 1 && p.spacingYMm <= 0);
          return next(touching ? Manifold.union(copies) : Manifold.compose(copies));
        }
        const raw = shape.raw!;
        const vertices = raw.positions.length / 3;
        const positions = new Float32Array(raw.positions.length * total);
        const indices = new Uint32Array(raw.indices.length * total);
        let copy = 0;
        for (let j = 0; j < p.countY; j++)
          for (let i = 0; i < p.countX; i++, copy++) {
            const dx = i * stepX, dy = j * stepY;
            const po = copy * raw.positions.length;
            for (let v = 0; v < raw.positions.length; v += 3) {
              positions[po + v] = raw.positions[v] + dx;
              positions[po + v + 1] = raw.positions[v + 1] + dy;
              positions[po + v + 2] = raw.positions[v + 2];
            }
            const io = copy * raw.indices.length;
            const shift = copy * vertices;
            for (let t = 0; t < raw.indices.length; t++) indices[io + t] = raw.indices[t] + shift;
          }
        return { ...shape, raw: { positions, indices }, warnings };
      }
      case "emboss-text": {
        const p = params as OpParams<"emboss-text">;
        const solid = this.needSolid(shape);
        if (!p.text.trim()) return { ...shape, warnings: ["Emboss or engrave text: type the text to cut or raise. Nothing changes until then."] };
        const polygons = await textPolygons({ kind: "text", text: p.text, font: p.font, sizeMm: p.sizeMm, letterSpacing: p.letterSpacing ?? 0, align: "center" });
        let profile = scope.keep(this.crossSection(m, polygons, "text"));
        if (p.rotationDeg % 360 !== 0) profile = scope.keep(profile.rotate(p.rotationDeg));
        if (p.xMm !== 0 || p.yMm !== 0) profile = scope.keep(profile.translate([p.xMm, p.yMm]));
        const box = solid.boundingBox();
        const rect = profile.bounds();
        const tolerance = 1e-6;
        const outside = rect.min[0] < box.min[0] - tolerance || rect.min[1] < box.min[1] - tolerance || rect.max[0] > box.max[0] + tolerance || rect.max[1] > box.max[1] + tolerance;
        // The surface under the letters, not the top of the whole part: text over a
        // base plate sits on the plate, not at the height of the tallest feature.
        const span = box.max[2] - box.min[2];
        const column = scope.keep(scope.keep(profile.extrude(span + 2)).translate([0, 0, box.min[2] - 1]));
        const under = scope.keep(solid.intersect(column));
        if (under.isEmpty()) {
          return { ...shape, warnings: [`The text lies outside the shape's footprint, so nothing was ${p.mode === "raise" ? "raised" : "engraved"}. Move it with Offset X and Y or make it smaller.`] };
        }
        const top = under.boundingBox().max[2];
        if (p.mode === "raise") {
          if (outside) warnings.push("Part of the text lies outside the shape's footprint and will not be attached to it. Move the text or make it smaller.");
          const letters = scope.keep(scope.keep(profile.extrude(p.depthMm + EMBOSS_SINK_MM)).translate([0, 0, top - EMBOSS_SINK_MM]));
          return next(solid.add(letters));
        }
        if (outside) warnings.push("Part of the text lies outside the shape's footprint, so nothing is engraved there. Move the text or make it smaller.");
        if (p.depthMm >= top - box.min[2]) warnings.push("The engraving is as deep as the shape, so it cuts right through.");
        const cutter = scope.keep(scope.keep(profile.extrude(p.depthMm + 1)).translate([0, 0, top - p.depthMm]));
        const before = solid.volume();
        const engraved = solid.subtract(cutter);
        if (Math.abs(before - engraved.volume()) < 1e-6) warnings.push("The engraving removed nothing. Move the text over the part or make it deeper.");
        return next(engraved);
      }
      case "boolean": {
        const p = params as OpParams<"boolean">;
        const solid = this.needSolid(shape);
        const other = deps.find((d) => d.id === p.withNodeId);
        if (!other) throw new KernelError("The Boolean's other object no longer exists. Choose another one under With object.");
        if (other.id === node.id) throw new KernelError("An object cannot be combined with itself. Choose another one under With object.");
        const otherEntry = depEntries.get(other.id);
        const otherSolid = otherEntry?.solid ?? null;
        if (!otherEntry) throw new KernelError(`"${other.name}" has not been built yet.`);
        if (!otherSolid) throw new KernelError(`"${other.name}" is not a closed solid. Add a Repair operation to it first.`);
        const inverse = invert(matrixOf(node.transform));
        if (!inverse) throw new KernelError("This object has a zero scale, so the Boolean cannot be placed. Set a scale above 0.");
        const relative = multiply(inverse, matrixOf(other.transform));
        const tool = scope.keep(otherSolid.transform(toManifoldMat4(relative)));
        const result = p.operation === "union" ? solid.add(tool) : p.operation === "subtract" ? solid.subtract(tool) : solid.intersect(tool);
        if (result.isEmpty()) {
          result.delete();
          throw new KernelError(p.operation === "intersect" ? "The two shapes do not overlap, so the intersection is empty." : "The boolean left nothing of the shape.");
        }
        return next(result);
      }
      case "simplify": {
        const p = params as OpParams<"simplify">;
        if (!shape.solid) return { ...shape, warnings: ["Simplify needs a closed solid and was skipped. Add a Repair operation before it."] };
        return next(shape.solid.simplify(p.toleranceMm));
      }
      case "smooth": {
        const p = params as OpParams<"smooth">;
        const solid = this.needSolid(shape);
        const CAP = 400_000;
        let edge = p.edgeMm;
        const estimate = (2.31 * solid.surfaceArea()) / (edge * edge);
        if (estimate > CAP) {
          edge = Math.ceil(Math.sqrt((2.31 * solid.surfaceArea()) / CAP) * 100) / 100;
          warnings.push(`Smooth: edge length raised to ${edge} mm to stay under ${count(CAP)} triangles.`);
        }
        progress("smoothing", 0.2);
        const ctx = this.context(m, scope, hooks);
        const smoothed = scope.keep(scope.keep(solid.withContext(ctx)).smoothOut(p.sharpAngleDeg));
        const refined = scope.keep(smoothed.withContext(ctx)).refineToLength(edge);
        if (refined.status() === "Cancelled") {
          refined.delete();
          throw abortError();
        }
        return next(refined);
      }
      case "repair": {
        const p = params as OpParams<"repair">;
        if (shape.solid && shape.status === "NoError") return { ...shape, warnings: [] };
        const raw = shape.raw ?? (() => {
          const mesh = shape.solid!.getMesh();
          return { positions: mesh.vertProperties.slice(), indices: mesh.triVerts.slice() };
        })();
        progress("repairing", 0.1);
        await yieldToEvents();
        checkAbort(hooks.signal);
        const result = repairMesh(soupOf(raw.positions, raw.indices), { maxHoleEdges: p.fillHoles ? Infinity : 0, removeSmallShells: p.removeTinyShells }, (name) => progress(name.toLowerCase(), 0.3));
        const welded = weld(result.triangles);
        const built = solidFromIndexed(m, welded.positions, welded.indices);
        if (!built.solid) {
          return {
            solid: null,
            raw: welded,
            status: built.status,
            repaired: true,
            warnings: [`Repair could not close the mesh completely. ${statusMessage(built.status)}`],
          };
        }
        const stats = result.stats;
        const fixed = [
          stats.holes.filled ? `${count(stats.holes.filled)} ${stats.holes.filled === 1 ? "hole" : "holes"} filled` : "",
          stats.flippedTotal ? `${count(stats.flippedTotal)} ${stats.flippedTotal === 1 ? "face" : "faces"} turned outward` : "",
        ].filter(Boolean);
        scope.keep(built.solid);
        return { solid: built.solid, raw: null, status: "NoError", repaired: true, warnings: fixed.length ? [`Repaired: ${fixed.join(", ")}.`] : [] };
      }
      case "round-edges": {
        const p = params as OpParams<"round-edges">;
        const solid = this.needSolid(shape);
        const BUDGET = 3000;
        const tris = solid.numTri();
        if (tris > BUDGET) throw new KernelError(`Round edges works on shapes under ${count(BUDGET)} triangles. This one has ${count(tris)}. Add a Simplify operation before it.`);
        const segments = Math.max(8, Math.min(24, Math.ceil(p.radiusMm * 3) * 4));
        const ball = scope.keep(Manifold.sphere(p.radiusMm, segments));
        progress("sweeping", 0.2);
        const ctx = this.context(m, scope, hooks);
        const rounded = scope.keep(solid.withContext(ctx)).minkowskiSum(ball);
        if (rounded.status() === "Cancelled") {
          rounded.delete();
          throw abortError();
        }
        return next(rounded);
      }
      case "keep-largest": {
        if (shape.solid) {
          const pieces = shape.solid.decompose();
          if (pieces.length <= 1) {
            for (const piece of pieces) piece.delete();
            return { ...shape, warnings: [] };
          }
          let best = pieces[0], bestVolume = -1;
          for (const piece of pieces) {
            const v = piece.volume();
            if (v > bestVolume) {
              bestVolume = v;
              best = piece;
            }
          }
          for (const piece of pieces) if (piece !== best) piece.delete();
          return next(best, [`Kept the largest of ${pieces.length} pieces.`]);
        }
        const raw = shape.raw!;
        const vertexCount = raw.positions.length / 3;
        const { label, shells } = shellsOf(raw.indices, vertexCount);
        if (shells <= 1) return { ...shape, warnings: [] };
        const volumes = new Float64Array(shells);
        for (let t = 0; t < label.length; t++) {
          const a = raw.indices[t * 3] * 3, b = raw.indices[t * 3 + 1] * 3, c = raw.indices[t * 3 + 2] * 3;
          const P = raw.positions;
          volumes[label[t]] += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
        }
        let best = 0;
        for (let s = 1; s < shells; s++) if (Math.abs(volumes[s]) > Math.abs(volumes[best])) best = s;
        const keep: number[] = [];
        for (let t = 0; t < label.length; t++) if (label[t] === best) keep.push(raw.indices[t * 3], raw.indices[t * 3 + 1], raw.indices[t * 3 + 2]);
        const welded = weld(soupOf(raw.positions, Uint32Array.from(keep)));
        return { ...shape, raw: welded, warnings: [`Kept the largest of ${shells} pieces.`] };
      }
      case "hollow": {
        const p = params as OpParams<"hollow">;
        const solid = this.needSolid(shape);
        const box = solid.boundingBox();
        const thinnest = Math.min(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
        if (p.wallMm * 2 >= thinnest) throw new KernelError(`A ${p.wallMm} mm wall fills a shape only ${thinnest.toFixed(1)} mm thick. Lower the wall thickness.`);
        const grid = await distanceGrid(solid, p.resolutionMm, 0, { ...hooks, progress: (s, f) => progress(s.replace(/^[^:]*: /, ""), f) }, warnings, "Hollow");
        progress("carving the inside", 0.7);
        await yieldToEvents();
        checkAbort(hooks.signal);
        const ctx = this.context(m, scope, hooks);
        const inner = scope.keep(ctx.levelSet(gridSampler(grid), grid.bounds, grid.res, p.wallMm));
        if (inner.status() === "Cancelled") throw abortError();
        if (inner.isEmpty()) throw new KernelError("The wall is thicker than the shape allows, so nothing would be hollowed. Lower the wall thickness.");
        let result = scope.keep(solid.subtract(inner));
        if (p.drainHoles > 0) {
          progress("drilling drain holes", 0.9);
          const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2;
          const spread = 0.35 * Math.min(box.max[0] - box.min[0], box.max[1] - box.min[1]);
          const height = p.wallMm * 2 + grid.res * 2 + 1;
          const drills: ManifoldSolid[] = [];
          for (let i = 0; i < p.drainHoles; i++) {
            const angle = (2 * Math.PI * i) / p.drainHoles;
            const x = p.drainHoles === 1 ? cx : cx + Math.cos(angle) * spread;
            const y = p.drainHoles === 1 ? cy : cy + Math.sin(angle) * spread;
            drills.push(scope.keep(scope.keep(Manifold.cylinder(height, p.drainDiameterMm / 2, p.drainDiameterMm / 2, 32)).translate([x, y, box.min[2] - 1])));
          }
          const drill = scope.keep(Manifold.union(drills));
          result = scope.keep(result.subtract(drill));
        }
        scope.release(result);
        return next(result);
      }
      case "twist":
        return settle(await twist(scope, this.needSolid(shape), params as OpParams<"twist">, deformHooks()));
      case "taper":
        return settle(await taper(scope, this.needSolid(shape), params as OpParams<"taper">, deformHooks()));
      case "bend":
        return settle(await bend(scope, this.needSolid(shape), params as OpParams<"bend">, deformHooks()));
      case "surface-texture":
        return settle(await surfaceTexture(m, scope, this.needSolid(shape), params as OpParams<"surface-texture">, deformHooks()));
      case "pattern-cut":
        progress("cutting holes", 0.2);
        return settle(patternCut(m, scope, this.needSolid(shape), params as OpParams<"pattern-cut">));
      case "offset": {
        const p = params as OpParams<"offset">;
        const solid = this.needSolid(shape);
        if (p.distanceMm === 0) return { ...shape, warnings: [] };
        const grid = await distanceGrid(solid, p.resolutionMm, Math.max(0, p.distanceMm), { ...hooks, progress: (s, f) => progress(s.replace(/^[^:]*: /, ""), f) }, warnings, p.distanceMm > 0 ? "Thicken" : "Shrink");
        progress("rebuilding the surface", 0.7);
        await yieldToEvents();
        checkAbort(hooks.signal);
        const ctx = this.context(m, scope, hooks);
        const result = ctx.levelSet(gridSampler(grid), grid.bounds, grid.res, -p.distanceMm);
        if (result.status() === "Cancelled") {
          result.delete();
          throw abortError();
        }
        if (result.isEmpty()) {
          result.delete();
          throw new KernelError("Shrinking by this distance removes the whole shape. Use a smaller distance.");
        }
        return next(result);
      }
    }
  }

  /**
   * The footprint of a base plate as a cross-section, owned by the scope.
   * Rect, rounded and disc come from the XY bounds; outline is the solid's
   * projection grown by the margin, falling back to rounded when there is no
   * solid or the projection is empty.
   */
  private plateProfile(m: ManifoldModule, scope: Scope, p: OpParams<"base-plate">, bounds: Bounds, solid: ManifoldSolid | null, warnings: string[]) {
    const { CrossSection } = m;
    const sizeX = bounds.max[0] - bounds.min[0], sizeY = bounds.max[1] - bounds.min[1];
    const centre: Vec2 = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2];
    const width = sizeX + 2 * p.marginMm, depth = sizeY + 2 * p.marginMm;
    let shape = p.shape;
    if (shape === "outline") {
      if (!solid) {
        warnings.push("The outline plate needs a closed solid, so a rounded plate was used instead.");
        shape = "rounded";
      } else {
        const projected = scope.keep(solid.project());
        if (projected.isEmpty() || projected.area() <= 1e-9) {
          warnings.push("The shape's outline could not be projected, so a rounded plate was used instead.");
          shape = "rounded";
        } else {
          const clean = scope.keep(projected.simplify(0.01));
          return p.marginMm > 0 ? scope.keep(clean.offset(p.marginMm, "Round", 2, roundSegments(p.marginMm))) : clean;
        }
      }
    }
    if (shape === "disc") {
      const radius = Math.hypot(sizeX / 2, sizeY / 2) + p.marginMm;
      return scope.keep(scope.keep(CrossSection.circle(Math.max(1e-3, radius), circleSegments(radius))).translate(centre));
    }
    const corner = shape === "rounded" ? Math.min(p.cornerMm, width / 2, depth / 2) : 0;
    if (corner > 0) {
      const inner = scope.keep(CrossSection.square([Math.max(1e-3, width - 2 * corner), Math.max(1e-3, depth - 2 * corner)], true));
      return scope.keep(scope.keep(inner.offset(corner, "Round", 2, roundSegments(corner))).translate(centre));
    }
    return scope.keep(scope.keep(CrossSection.square([Math.max(1e-3, width), Math.max(1e-3, depth)], true)).translate(centre));
  }

  private context(m: ManifoldModule, scope: Scope, hooks: Hooks): ExecutionContext {
    // The runtime exports ExecutionContext; the published types do not list it yet.
    const { ExecutionContext } = m as unknown as { ExecutionContext: new () => ExecutionContext };
    const ctx = new ExecutionContext();
    const signal = hooks.signal;
    const cancel = () => ctx.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) ctx.cancel();
    // The listener goes with the context. A cancel that arrives after this object's work is done (an edit
    // stopping the rest of the same build) must never reach freed WASM memory.
    scope.keep({
      delete() {
        signal?.removeEventListener("abort", cancel);
        ctx.delete();
      },
    });
    return ctx;
  }

  // -------------------------------------------------------------- output

  private output(m: ManifoldModule, scope: Scope, shape: Shape, warnings: string[]): Output {
    if (shape.solid) {
      const solid = shape.solid;
      const withNormals = scope.keep(solid.calculateNormals(0, 30));
      const mesh = withNormals.getMesh();
      const stride = mesh.numProp;
      const vertices = mesh.numVert;
      const positions = new Float32Array(vertices * 3);
      const normals = new Float32Array(vertices * 3);
      const props = mesh.vertProperties;
      for (let v = 0; v < vertices; v++) {
        const o = v * stride;
        positions[v * 3] = props[o];
        positions[v * 3 + 1] = props[o + 1];
        positions[v * 3 + 2] = props[o + 2];
        if (stride >= 6) {
          normals[v * 3] = props[o + 3];
          normals[v * 3 + 1] = props[o + 4];
          normals[v * 3 + 2] = props[o + 5];
        }
      }
      const indices = mesh.triVerts.slice();
      const pieces = solid.decompose();
      let genus = 0;
      for (const piece of pieces) {
        genus += piece.genus();
        piece.delete();
      }
      const edges = edgeReport(soupOf(positions, indices));
      const report: MeshReport = {
        triangles: solid.numTri(),
        vertices: solid.numVert(),
        manifold: true,
        status: "NoError",
        repaired: shape.repaired,
        volumeMm3: solid.volume(),
        areaMm2: solid.surfaceArea(),
        shells: pieces.length,
        genus,
        openEdges: edges.boundaryEdges,
        nonManifoldEdges: edges.nonManifoldEdges,
        inconsistentEdges: edges.inconsistentEdges,
        degenerate: edges.degenerate,
      };
      if (!edges.watertight) warnings.push("The output mesh did not pass the independent edge check.");
      return { mesh: { positions, indices, normals: stride >= 6 ? normals : undefined }, bounds: boundsOfPositions(positions), report, warnings };
    }
    const raw = shape.raw!;
    const soup = soupOf(raw.positions, raw.indices);
    const edges = edgeReport(soup);
    const stats = meshStats(raw.positions, raw.indices);
    const { shells } = shellsOf(raw.indices, raw.positions.length / 3);
    const report: MeshReport = {
      triangles: raw.indices.length / 3,
      vertices: raw.positions.length / 3,
      manifold: false,
      status: shape.status,
      repaired: shape.repaired,
      volumeMm3: stats.volume,
      areaMm2: stats.area,
      shells,
      genus: null,
      openEdges: edges.boundaryEdges,
      holes: edges.boundaryEdges ? holeLoops(raw.positions.length / 3, raw.indices) : 0,
      nonManifoldEdges: edges.nonManifoldEdges,
      inconsistentEdges: edges.inconsistentEdges,
      degenerate: edges.degenerate,
    };
    return {
      mesh: { positions: raw.positions.slice(), indices: raw.indices.slice(), normals: vertexNormals(raw.positions, raw.indices) },
      bounds: boundsOfPositions(raw.positions),
      report,
      warnings,
    };
  }
}
