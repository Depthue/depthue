// GENERATED from Depthue Studio (src/lib/slice.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * STL to SVG engine: flat outlines from 3D meshes for laser cutting,
 * engraving, plotting and CNC. Pure functions, no DOM, so everything here
 * runs the same in a worker, on the main thread or in a test.
 *
 * Three ways to flatten a model:
 * - `silhouette`: the union of the model's projection seen from one side.
 *   Triangles are rasterised at a known pixel size and the mask is traced
 *   back to vectors, so overlapping or messy meshes still give one clean
 *   outline, holes included.
 * - `sliceAt`: the exact cross-section where a plane cuts the mesh. Every
 *   crossing triangle gives one segment; segments are chained through the
 *   mesh edges they cross, so loops close exactly on a watertight mesh.
 * - `sliceMany`: many parallel cross-sections in one pass over the mesh, for
 *   stacked (layered) laser-cut models.
 *
 * Then the output side: sheet packing, single-stroke layer numbers and the
 * SVG and DXF writers.
 *
 * Units are the file's units (millimetres for nearly every STL). 2D points
 * are [u, v] in a view frame with v pointing up. The SVG writer flips v.
 */

import { weld } from "./mesh";
import { writeDxf, type DxfLayer, type DxfPath } from "./dxf-write";
import { loopsToPathData, pointInLoop, regionsFromLoops, signedArea, simplifyLoop, traceField, type Loop, type Pt, type Region } from "./vector";

export type { Loop, Pt, Region };

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Triangles from a binary or ASCII STL: 9 floats per triangle. Triangles with
 * non-finite coordinates are dropped. Throws when nothing usable is found.
 */
export function parseStl(buffer: ArrayBuffer): Float32Array {
  const size = buffer.byteLength;
  if (size >= 84) {
    const count = new DataView(buffer).getUint32(80, true);
    if (count > 0 && 84 + count * 50 === size) return readBinary(new DataView(buffer), count);
  }
  const head = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(size, 512)));
  if (/^\s*solid\b/i.test(head)) {
    const tris = readAscii(new TextDecoder().decode(new Uint8Array(buffer)));
    if (tris.length) return tris;
  }
  // A binary STL whose declared count disagrees with its length: trust the bytes.
  if (size >= 84 + 50) {
    const fit = Math.floor((size - 84) / 50);
    const declared = new DataView(buffer).getUint32(80, true);
    const tris = readBinary(new DataView(buffer), declared > 0 ? Math.min(fit, declared) : fit);
    if (tris.length) return tris;
  }
  throw new Error("This file is not a readable STL.");
}

function readBinary(view: DataView, count: number): Float32Array {
  const out = new Float32Array(count * 9);
  let o = 0;
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50 + 12;
    let ok = true;
    for (let k = 0; k < 9; k++) {
      const v = view.getFloat32(base + k * 4, true);
      if (!Number.isFinite(v)) ok = false;
      out[o + k] = v;
    }
    if (ok) o += 9;
  }
  return o === out.length ? out : out.slice(0, o);
}

function readAscii(text: string): Float32Array {
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  let out = new Float32Array(Math.max(900, Math.ceil(text.length / 30)));
  let n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (n + 3 > out.length) {
      const grown = new Float32Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    out[n++] = Number.parseFloat(m[1]);
    out[n++] = Number.parseFloat(m[2]);
    out[n++] = Number.parseFloat(m[3]);
  }
  n -= n % 9;
  // Drop triangles with unreadable numbers.
  let o = 0;
  for (let i = 0; i < n; i += 9) {
    let ok = true;
    for (let k = 0; k < 9; k++) if (!Number.isFinite(out[i + k])) ok = false;
    if (!ok) continue;
    if (o !== i) out.copyWithin(o, i, i + 9);
    o += 9;
  }
  return out.slice(0, o);
}

// ---------------------------------------------------------------------------
// Frames: which 3D axes a 2D drawing uses
// ---------------------------------------------------------------------------

export type Axis = "x" | "y" | "z";
export type View = "top" | "bottom" | "front" | "back" | "left" | "right";
export type Box3 = { min: [number, number, number]; max: [number, number, number] };

/**
 * A 2D frame on the model: `u` runs right and `v` runs up on the drawing,
 * each a model axis (0 x, 1 y, 2 z) times a sign; `w` is the depth axis the
 * viewer looks along. Z is up, as in every slicer.
 */
export type Frame = { u: 0 | 1 | 2; su: 1 | -1; v: 0 | 1 | 2; sv: 1 | -1; w: 0 | 1 | 2 };

export const VIEW_FRAMES: Record<View, Frame> = {
  top: { u: 0, su: 1, v: 1, sv: 1, w: 2 },
  bottom: { u: 0, su: -1, v: 1, sv: 1, w: 2 },
  front: { u: 0, su: 1, v: 2, sv: 1, w: 1 },
  back: { u: 0, su: -1, v: 2, sv: 1, w: 1 },
  right: { u: 1, su: 1, v: 2, sv: 1, w: 0 },
  left: { u: 1, su: -1, v: 2, sv: 1, w: 0 },
};

/** Cross-sections are drawn as seen from the top (Z), the front (Y) or the right (X). */
export const AXIS_FRAMES: Record<Axis, Frame> = { z: VIEW_FRAMES.top, y: VIEW_FRAMES.front, x: VIEW_FRAMES.right };
export const AXIS_INDEX: Record<Axis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

export function boundsOf(tris: ArrayLike<number>): Box3 {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = tris[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

/** The model's bounding box in a frame: [u0, v0, u1, v1]. */
export function frameBounds(box: Box3, f: Frame): [number, number, number, number] {
  const ua = f.su * box.min[f.u], ub = f.su * box.max[f.u];
  const va = f.sv * box.min[f.v], vb = f.sv * box.max[f.v];
  return [Math.min(ua, ub), Math.min(va, vb), Math.max(ua, ub), Math.max(va, vb)];
}

// ---------------------------------------------------------------------------
// Outline (silhouette)
// ---------------------------------------------------------------------------

export type OutlineOptions = {
  /** Wanted pixel size in model units. Clamped so the raster stays between `minSide` and `maxSide` pixels long. */
  pixelMm: number;
  maxSide?: number;
  minSide?: number;
  /** Keep inner holes (a ring seen from the top). Off keeps only the outermost boundaries. */
  holes?: boolean;
  onProgress?: (fraction: number) => void;
};

export type OutlineResult = { regions: Region[]; pixelMm: number; cols: number; rows: number };

/** The pixel size and raster dimensions `silhouette` will use for a model. */
export function outlineRaster(box: Box3, frame: Frame, o: Pick<OutlineOptions, "pixelMm" | "maxSide" | "minSide">) {
  const [u0, v0, u1, v1] = frameBounds(box, frame);
  const long = Math.max(u1 - u0, v1 - v0, 1e-9);
  const maxSide = o.maxSide ?? 4096;
  const minSide = o.minSide ?? 1024;
  const pixel = Math.max(long / maxSide, Math.min(o.pixelMm, long / minSide));
  const cols = Math.max(1, Math.ceil((u1 - u0) / pixel));
  const rows = Math.max(1, Math.ceil((v1 - v0) / pixel));
  // Centre the model in the raster so the rounding error is the same on every side.
  const originU = (u0 + u1) / 2 - (cols * pixel) / 2;
  const originV = (v0 + v1) / 2 + (rows * pixel) / 2;
  return { pixel, cols, rows, originU, originV };
}

/**
 * Every pixel whose centre lies inside (or on the edge of) a projected
 * triangle is set. Pixel (c, r) has its centre at (c + 0.5, r + 0.5); row 0
 * is the top of the drawing (largest v).
 */
export function rasterize(
  tris: ArrayLike<number>,
  frame: Frame,
  r: { pixel: number; cols: number; rows: number; originU: number; originV: number },
  onProgress?: (fraction: number) => void,
): Uint8Array {
  const { cols, rows, originU, originV } = r;
  const inv = 1 / r.pixel;
  const mask = new Uint8Array(cols * rows);
  const { u, v, su, sv } = frame;
  const EPS = 1e-7;
  const n = tris.length;
  const report = Math.max(9, Math.floor(n / 9 / 20) * 9);
  let xl = 0, xr = 0;
  // Widens [xl, xr] by where the scanline y meets the edge a-b, if it does.
  const edge = (xa: number, ya: number, xb: number, yb: number, y: number) => {
    const lo = ya < yb ? ya : yb, hi = ya < yb ? yb : ya;
    if (y < lo - EPS || y > hi + EPS) return;
    if (hi - lo < 1e-12) {
      const a = xa < xb ? xa : xb, b = xa < xb ? xb : xa;
      if (a < xl) xl = a;
      if (b > xr) xr = b;
      return;
    }
    let t = (y - ya) / (yb - ya);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = xa + t * (xb - xa);
    if (x < xl) xl = x;
    if (x > xr) xr = x;
  };
  for (let i = 0; i < n; i += 9) {
    const x0 = (su * tris[i + u] - originU) * inv, y0 = (originV - sv * tris[i + v]) * inv;
    const x1 = (su * tris[i + 3 + u] - originU) * inv, y1 = (originV - sv * tris[i + 3 + v]) * inv;
    const x2 = (su * tris[i + 6 + u] - originU) * inv, y2 = (originV - sv * tris[i + 6 + v]) * inv;
    const ymin = Math.min(y0, y1, y2), ymax = Math.max(y0, y1, y2);
    const r0 = Math.max(0, Math.ceil(ymin - 0.5 - EPS));
    const r1 = Math.min(rows - 1, Math.floor(ymax - 0.5 + EPS));
    for (let row = r0; row <= r1; row++) {
      const yc = row + 0.5;
      xl = Infinity;
      xr = -Infinity;
      edge(x0, y0, x1, y1, yc);
      edge(x1, y1, x2, y2, yc);
      edge(x2, y2, x0, y0, yc);
      if (xl > xr) continue;
      const c0 = Math.max(0, Math.ceil(xl - 0.5 - EPS));
      const c1 = Math.min(cols - 1, Math.floor(xr - 0.5 + EPS));
      if (c1 >= c0) mask.fill(1, row * cols + c0, row * cols + c1 + 1);
    }
    if (onProgress && i % report === 0) onProgress(i / n);
  }
  return mask;
}

/**
 * The model's outline seen from one side: the union of every triangle's
 * projection, traced from a raster. Accurate to about one pixel (the
 * returned `pixelMm`). Regions come back in frame coordinates, outers
 * counter-clockwise with v up, largest first.
 */
export function silhouette(tris: ArrayLike<number>, frame: Frame, o: OutlineOptions): OutlineResult {
  const box = boundsOf(tris);
  const r = outlineRaster(box, frame, o);
  const mask = rasterize(tris, frame, r, o.onProgress);
  const traced = traceField(mask, r.cols, r.rows, 0.5);
  const loops: Loop[] = [];
  for (const loop of traced) {
    // Specks of a pixel or two are raster noise, not geometry.
    if (Math.abs(signedArea(loop)) < 2) continue;
    const simple = simplifyLoop(loop, 0.5);
    if (simple.length < 3) continue;
    // Pixel space is y down: flip to v up, and reverse so outers stay counter-clockwise.
    const mm: Loop = new Array(simple.length);
    for (let i = 0, j = simple.length - 1; j >= 0; i++, j--) mm[i] = [r.originU + simple[j][0] * r.pixel, r.originV - simple[j][1] * r.pixel];
    loops.push(mm);
  }
  let regions = regionsFromLoops(loops, true);
  if (o.holes === false) regions = outermost(regions);
  return { regions, pixelMm: r.pixel, cols: r.cols, rows: r.rows };
}

/** Only the outermost boundaries, without holes or islands inside holes. */
export function outermost(regions: Region[]): Region[] {
  const out: Region[] = [];
  for (const r of regions) {
    const inside = regions.some((o) => o !== r && Math.abs(signedArea(o.outer)) > Math.abs(signedArea(r.outer)) && pointInLoop(r.outer[0], o.outer));
    if (!inside) out.push({ outer: r.outer, holes: [] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Slicing
// ---------------------------------------------------------------------------

/** A welded mesh, ready to slice many times. */
export type SliceMesh = { positions: Float32Array; indices: Uint32Array; vertices: number; box: Box3 };

export function prepareMesh(tris: Float32Array): SliceMesh {
  const box = boundsOf(tris);
  const diag = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) || 1;
  const { positions, indices } = weld(tris, Math.max(1e-6, diag * 2e-7));
  return { positions, indices, vertices: positions.length / 3, box };
}

export type SliceResult = {
  /** Height that was sliced, in model units along the axis. */
  height: number;
  regions: Region[];
  /** Chains that could not be closed: the mesh has holes there. */
  open: Loop[];
  /** Gaps closed by joining nearby loose ends. */
  joined: number;
};

/**
 * Collects the segments of one cross-section. Segment ends are keyed by the
 * mesh edge they lie on, so two triangles sharing an edge share the point
 * exactly, whatever floating point does.
 */
class Section {
  keys = new Map<number, number>();
  u: number[] = [];
  v: number[] = [];
  a: number[] = [];
  b: number[] = [];
}

/**
 * Adds the segment where triangle t crosses the plane at h. A vertex exactly
 * on the plane counts as above it: the same as nudging the plane down by an
 * infinitesimal, so every crossing is a clean two-edge case and loops through
 * vertices still close.
 */
function addCrossing(m: SliceMesh, t: number, axis: number, h: number, f: Frame, s: Section) {
  const pos = m.positions, idx = m.indices, V = m.vertices;
  const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
  const c0 = pos[i0 * 3 + axis], c1 = pos[i1 * 3 + axis], c2 = pos[i2 * 3 + axis];
  const a0 = c0 >= h, a1 = c1 >= h, a2 = c2 >= h;
  if (a0 === a1 && a1 === a2) return;
  let first = -1;
  const cross = (p: number, cp: number, q: number, cq: number) => {
    const key = p < q ? p * V + q : q * V + p;
    let node = s.keys.get(key);
    if (node === undefined) {
      // Interpolate from the vertex below to the vertex above, whichever
      // triangle asks, so both neighbours compute the identical point.
      const lo = cp < h ? p : q, hi = cp < h ? q : p;
      const clo = cp < h ? cp : cq, chi = cp < h ? cq : cp;
      const k = (h - clo) / (chi - clo);
      const pu = pos[lo * 3 + f.u] + k * (pos[hi * 3 + f.u] - pos[lo * 3 + f.u]);
      const pv = pos[lo * 3 + f.v] + k * (pos[hi * 3 + f.v] - pos[lo * 3 + f.v]);
      node = s.u.length;
      s.keys.set(key, node);
      s.u.push(f.su * pu);
      s.v.push(f.sv * pv);
    }
    if (first < 0) first = node;
    else if (node !== first) {
      s.a.push(first);
      s.b.push(node);
    }
  };
  if (a0 !== a1) cross(i0, c0, i1, c1);
  if (a1 !== a2) cross(i1, c1, i2, c2);
  if (a2 !== a0) cross(i2, c2, i0, c0);
}

/** Chains a section's segments into closed loops and open chains (undirected, so flipped triangles do not matter). */
function chain(s: Section): { loops: number[][]; open: number[][] } {
  const N = s.u.length, S = s.a.length;
  const adj0 = new Int32Array(N).fill(-1), adj1 = new Int32Array(N).fill(-1);
  const extra = new Map<number, number[]>();
  const link = (node: number, seg: number) => {
    if (adj0[node] < 0) adj0[node] = seg;
    else if (adj1[node] < 0) adj1[node] = seg;
    else {
      const list = extra.get(node);
      if (list) list.push(seg);
      else extra.set(node, [seg]);
    }
  };
  for (let i = 0; i < S; i++) {
    link(s.a[i], i);
    link(s.b[i], i);
  }
  const used = new Uint8Array(S);
  const nextSeg = (node: number) => {
    if (adj0[node] >= 0 && !used[adj0[node]]) return adj0[node];
    if (adj1[node] >= 0 && !used[adj1[node]]) return adj1[node];
    const list = extra.get(node);
    if (list) for (const seg of list) if (!used[seg]) return seg;
    return -1;
  };
  const loops: number[][] = [], open: number[][] = [];
  for (let s0 = 0; s0 < S; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const nodes = [s.a[s0], s.b[s0]];
    let closed = false;
    for (let cur = s.b[s0]; ; ) {
      const seg = nextSeg(cur);
      if (seg < 0) break;
      used[seg] = 1;
      const other = s.a[seg] === cur ? s.b[seg] : s.a[seg];
      if (other === nodes[0]) {
        closed = true;
        break;
      }
      nodes.push(other);
      cur = other;
    }
    if (closed) {
      loops.push(nodes);
      continue;
    }
    const back: number[] = [];
    for (let cur = nodes[0]; ; ) {
      const seg = nextSeg(cur);
      if (seg < 0) break;
      used[seg] = 1;
      const other = s.a[seg] === cur ? s.b[seg] : s.a[seg];
      back.push(other);
      cur = other;
    }
    open.push(back.reverse().concat(nodes));
  }
  return { loops, open };
}

/** Drops repeated points (a plane through a vertex yields several). */
function dedupe(pts: Pt[], closed: boolean, eps: number): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps) continue;
    out.push(p);
  }
  if (closed) {
    while (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) <= eps && Math.abs(out[0][1] - out[out.length - 1][1]) <= eps) out.pop();
  }
  return out;
}

/**
 * Joins loose chain ends that lie within `tol` of each other, nearest pairs
 * first, and closes chains whose own ends meet. Repairs meshes whose
 * vertices do not quite match and small holes in the surface.
 */
export function joinChains(chains: Loop[], tol: number): { loops: Loop[]; open: Loop[]; joined: number } {
  const C = chains.length;
  if (!C) return { loops: [], open: [], joined: 0 };
  const endPt = (e: number): Pt => {
    const c = chains[e >> 1];
    return e & 1 ? c[c.length - 1] : c[0];
  };
  // Spatial hash of the 2C chain ends.
  const cell = Math.max(tol, 1e-9);
  const grid = new Map<string, number[]>();
  for (let e = 0; e < 2 * C; e++) {
    const [x, y] = endPt(e);
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    const list = grid.get(key);
    if (list) list.push(e);
    else grid.set(key, [e]);
  }
  const pairs: Array<[number, number, number]> = [];
  for (let e = 0; e < 2 * C; e++) {
    const [x, y] = endPt(e);
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const f of list) {
          if (f <= e) continue;
          // A chain may close on itself only if it has room to be a loop.
          if (f >> 1 === e >> 1 && chains[e >> 1].length < 3) continue;
          const [px, py] = endPt(f);
          const d = Math.hypot(px - x, py - y);
          if (d <= tol) pairs.push([d, e, f]);
        }
      }
    }
  }
  pairs.sort((p, q) => p[0] - q[0]);
  const link = new Int32Array(2 * C).fill(-1);
  let joined = 0;
  for (const [, e, f] of pairs) {
    if (link[e] >= 0 || link[f] >= 0) continue;
    link[e] = f;
    link[f] = e;
    joined++;
  }
  const seen = new Uint8Array(C);
  const loops: Loop[] = [], open: Loop[] = [];
  // Walks from end `e` of a chain through its other end and onward.
  const walk = (start: number, out: Pt[]) => {
    let e = start;
    for (let guard = 0; guard <= C; guard++) {
      const c = e >> 1;
      if (seen[c]) return true;
      seen[c] = 1;
      const pts = chains[c];
      if (e & 1) for (let i = pts.length - 1; i >= 0; i--) out.push(pts[i]);
      else for (const p of pts) out.push(p);
      const exit = e ^ 1;
      if (link[exit] < 0) return false;
      e = link[exit];
    }
    return true;
  };
  // Open runs first: start at ends that link to nothing.
  for (let e = 0; e < 2 * C; e++) {
    if (seen[e >> 1] || link[e] >= 0) continue;
    const pts: Pt[] = [];
    walk(e, pts);
    open.push(pts);
  }
  // What is left links into cycles.
  for (let c = 0; c < C; c++) {
    if (seen[c]) continue;
    const pts: Pt[] = [];
    walk(2 * c, pts);
    loops.push(pts);
  }
  return { loops, open, joined };
}

/** Turns a section into classified regions. */
function finish(s: Section, height: number, tolerance: number, gap: number): SliceResult {
  const { loops: nodeLoops, open: nodeOpen } = chain(s);
  const point = (n: number): Pt => [s.u[n], s.v[n]];
  const eps = tolerance * 1e-3;
  let loops: Loop[] = nodeLoops.map((l) => dedupe(l.map(point), true, eps));
  let open: Loop[] = nodeOpen.map((l) => dedupe(l.map(point), false, eps)).filter((l) => l.length >= 2);
  let joined = 0;
  if (open.length) {
    const fixed = joinChains(open, gap);
    loops = loops.concat(fixed.loops.map((l) => dedupe(l, true, eps)));
    open = fixed.open;
    joined = fixed.joined;
  }
  const simple: Loop[] = [];
  for (const l of loops) {
    if (l.length < 3) continue;
    const q = tolerance > 0 ? simplifyLoop(l, tolerance) : l;
    if (q.length >= 3 && Math.abs(signedArea(q)) > tolerance * tolerance) simple.push(q);
  }
  return { height, regions: regionsFromLoops(simple, false), open, joined };
}

export type SliceOptions = {
  /** Points closer than this to a straight line are dropped (model units). Default 0.005. */
  tolerance?: number;
  /** Loose ends closer than this are joined (model units). Default 1% of the model, 0.05 to 2. */
  gap?: number;
};

function defaults(m: SliceMesh, o: SliceOptions) {
  const size = Math.max(m.box.max[0] - m.box.min[0], m.box.max[1] - m.box.min[1], m.box.max[2] - m.box.min[2]);
  return { tolerance: o.tolerance ?? 0.005, gap: o.gap ?? Math.min(2, Math.max(0.05, size * 0.01)) };
}

/** The cross-section where the plane `axis = h` cuts the mesh, drawn in the axis frame. */
export function sliceAt(m: SliceMesh, axis: Axis, h: number, o: SliceOptions = {}): SliceResult {
  const a = AXIS_INDEX[axis];
  const f = AXIS_FRAMES[axis];
  const s = new Section();
  const T = m.indices.length / 3;
  const pos = m.positions, idx = m.indices;
  for (let t = 0; t < T; t++) {
    const c0 = pos[idx[t * 3] * 3 + a], c1 = pos[idx[t * 3 + 1] * 3 + a], c2 = pos[idx[t * 3 + 2] * 3 + a];
    // Crossing means some vertex is below h and some is at or above it.
    const lo = c0 < c1 ? (c0 < c2 ? c0 : c2) : c1 < c2 ? c1 : c2;
    const hi = c0 > c1 ? (c0 > c2 ? c0 : c2) : c1 > c2 ? c1 : c2;
    if (lo < h && hi >= h) addCrossing(m, t, a, h, f, s);
  }
  const d = defaults(m, o);
  return finish(s, h, d.tolerance, d.gap);
}

/**
 * Cross-sections at many heights (sorted ascending) in one pass over the
 * mesh: each triangle is visited once and adds a segment to every plane it
 * spans. `onProgress` gets 0..1.
 */
export function sliceMany(m: SliceMesh, axis: Axis, heights: number[], o: SliceOptions & { onProgress?: (fraction: number) => void } = {}): SliceResult[] {
  const a = AXIS_INDEX[axis];
  const f = AXIS_FRAMES[axis];
  const sections = heights.map(() => new Section());
  const T = m.indices.length / 3;
  const pos = m.positions, idx = m.indices;
  const H = heights.length;
  const step = Math.max(1, Math.floor(T / 20));
  for (let t = 0; t < T; t++) {
    const c0 = pos[idx[t * 3] * 3 + a], c1 = pos[idx[t * 3 + 1] * 3 + a], c2 = pos[idx[t * 3 + 2] * 3 + a];
    const lo = c0 < c1 ? (c0 < c2 ? c0 : c2) : c1 < c2 ? c1 : c2;
    const hi = c0 > c1 ? (c0 > c2 ? c0 : c2) : c1 > c2 ? c1 : c2;
    // First height above lo (binary search), then every height up to hi.
    let l = 0, r = H;
    while (l < r) {
      const mid = (l + r) >> 1;
      if (heights[mid] > lo) r = mid;
      else l = mid + 1;
    }
    for (let k = l; k < H && heights[k] <= hi; k++) addCrossing(m, t, a, heights[k], f, sections[k]);
    if (o.onProgress && t % step === 0) o.onProgress((0.7 * t) / T);
  }
  const d = defaults(m, o);
  return sections.map((s, k) => {
    o.onProgress?.(0.7 + (0.3 * k) / H);
    return finish(s, heights[k], d.tolerance, d.gap);
  });
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/**
 * Plane heights for a stack of layers `step` thick through [min, max]. The
 * count is rounded to the nearest whole layer, so the stack comes out as
 * close to the model's height as the material allows, and each layer is cut
 * at its own mid-height.
 */
export function layerHeights(min: number, max: number, step: number): number[] {
  const span = max - min;
  if (!(span > 0) || !(step > 0)) return [];
  const count = Math.max(1, Math.round(span / step));
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const bottom = min + i * step;
    const mid = bottom + step / 2;
    out.push(mid < max ? mid : (Math.min(bottom, max) + max) / 2);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Geometry helpers for the output
// ---------------------------------------------------------------------------

export function regionsBounds(regions: Region[], open: Loop[] = []): [number, number, number, number] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (loop: Loop) => {
    for (const [x, y] of loop) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  };
  for (const r of regions) grow(r.outer);
  for (const l of open) grow(l);
  return minX === Infinity ? null : [minX, minY, maxX, maxY];
}

/** Every loop of the regions, outers counter-clockwise and holes clockwise (v up). */
export function regionLoops(regions: Region[]): Loop[] {
  const out: Loop[] = [];
  for (const r of regions) {
    out.push(r.outer);
    for (const h of r.holes) out.push(h);
  }
  return out;
}

export function mapLoops(loops: Loop[], fn: (p: Pt) => Pt): Loop[] {
  return loops.map((l) => l.map(fn));
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/**
 * The point inside a region farthest from its edges (its pole of
 * inaccessibility, by grid refinement) and that distance: where a label fits.
 */
export function labelSpot(region: Region): { x: number; y: number; r: number } {
  const b = regionsBounds([region])!;
  const size = Math.max(b[2] - b[0], b[3] - b[1]);
  // A lighter copy of the outline is plenty to place a label.
  const tol = size * 0.004;
  const loops = [region.outer, ...region.holes].map((l) => (l.length > 64 ? simplifyLoop(l, tol) : l)).filter((l) => l.length >= 3);
  const outer = loops[0];
  const holes = loops.slice(1);
  const score = (x: number, y: number) => {
    if (!pointInLoop([x, y], outer)) return -1;
    for (const h of holes) if (pointInLoop([x, y], h)) return -1;
    let d = Infinity;
    for (const l of loops) {
      for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
        const s = segmentDistance(x, y, l[j][0], l[j][1], l[i][0], l[i][1]);
        if (s < d) d = s;
      }
    }
    return d;
  };
  let best = { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2, r: -1 };
  let cx = best.x, cy = best.y;
  let w = b[2] - b[0], h = b[3] - b[1];
  const N = 14;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const x = cx - w / 2 + (w * i) / N, y = cy - h / 2 + (h * j) / N;
        const d = score(x, y);
        if (d > best.r) best = { x, y, r: d };
      }
    }
    cx = best.x;
    cy = best.y;
    w = (w / N) * 4;
    h = (h / N) * 4;
  }
  if (best.r < 0) {
    // Hair-thin region: fall back to a vertex.
    best = { x: region.outer[0][0], y: region.outer[0][1], r: 0 };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Single-stroke numbers for labels
// ---------------------------------------------------------------------------

/** Digits on a 4 × 6 grid as polylines, like a seven-segment display: quick to score and readable at 3 mm. */
const DIGITS: Record<string, number[][]> = {
  "0": [[0, 0, 4, 0, 4, 6, 0, 6, 0, 0]],
  "1": [[1, 5, 2, 6, 2, 0], [1, 0, 3, 0]],
  "2": [[0, 6, 4, 6, 4, 3, 0, 3, 0, 0, 4, 0]],
  "3": [[0, 6, 4, 6, 4, 0, 0, 0], [0, 3, 4, 3]],
  "4": [[0, 6, 0, 3, 4, 3], [4, 6, 4, 0]],
  "5": [[4, 6, 0, 6, 0, 3, 4, 3, 4, 0, 0, 0]],
  "6": [[4, 6, 0, 6, 0, 0, 4, 0, 4, 3, 0, 3]],
  "7": [[0, 6, 4, 6, 4, 0]],
  "8": [[0, 0, 4, 0, 4, 6, 0, 6, 0, 0], [0, 3, 4, 3]],
  "9": [[4, 3, 0, 3, 0, 6, 4, 6, 4, 0, 0, 0]],
};

/** Width of `text` in label strokes at a given character height. */
export function textWidth(text: string, height: number) {
  const n = text.length;
  return n ? ((n * 4 + (n - 1) * 2) * height) / 6 : 0;
}

/** Open polylines spelling `text` (digits), centred on (cx, cy), v up. */
export function textStrokes(text: string, cx: number, cy: number, height: number): Loop[] {
  const k = height / 6;
  const x0 = cx - textWidth(text, height) / 2;
  const y0 = cy - height / 2;
  const out: Loop[] = [];
  [...text].forEach((ch, i) => {
    for (const stroke of DIGITS[ch] ?? []) {
      const pts: Loop = [];
      for (let j = 0; j < stroke.length; j += 2) pts.push([x0 + (i * 6 + stroke[j]) * k, y0 + stroke[j + 1] * k]);
      out.push(pts);
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------

export type PackItem = { w: number; h: number };
export type Placement = { sheet: number; x: number; y: number; rotated: boolean; oversize: boolean };
export type PackResult = { placements: Placement[]; sheets: Array<{ w: number; h: number }> };

/**
 * Shelf packing by bounding box, tallest first, first fit across every open
 * shelf. `gap` is kept between parts and from the sheet edge. A part turns 90°
 * only when it does not fit otherwise; a part too big for the sheet gets a
 * sheet of its own, enlarged and flagged `oversize`. x and y are the part's
 * top-left corner, y measured down from the sheet's top edge.
 */
export function packSheets(items: PackItem[], sheet: { w: number; h: number }, gap: number): PackResult {
  const W = sheet.w, H = sheet.h;
  const placements: Placement[] = new Array(items.length);
  const sheets: Array<{ w: number; h: number; used: number }> = [];
  const shelves: Array<{ sheet: number; y: number; h: number; x: number }> = [];
  const sized = items.map((it, i) => {
    const fits = it.w <= W - 2 * gap && it.h <= H - 2 * gap;
    const fitsTurned = it.h <= W - 2 * gap && it.w <= H - 2 * gap;
    const rotated = !fits && fitsTurned;
    return { i, w: rotated ? it.h : it.w, h: rotated ? it.w : it.h, rotated, oversize: !fits && !fitsTurned };
  });
  sized.sort((a, b) => b.h - a.h || b.w - a.w || a.i - b.i);
  for (const it of sized) {
    if (it.oversize) {
      const s = sheets.push({ w: Math.max(W, it.w + 2 * gap), h: Math.max(H, it.h + 2 * gap), used: Infinity }) - 1;
      placements[it.i] = { sheet: s, x: gap, y: gap, rotated: it.rotated, oversize: true };
      continue;
    }
    const shelf = shelves.find((sh) => it.h <= sh.h && sh.x + it.w <= sheets[sh.sheet].w - gap);
    if (shelf) {
      placements[it.i] = { sheet: shelf.sheet, x: shelf.x, y: shelf.y, rotated: it.rotated, oversize: false };
      shelf.x += it.w + gap;
      continue;
    }
    let s = sheets.findIndex((sh) => sh.used + it.h <= sh.h - gap);
    if (s < 0) s = sheets.push({ w: W, h: H, used: gap }) - 1;
    const y = sheets[s].used;
    shelves.push({ sheet: s, y, h: it.h, x: gap + it.w + gap });
    sheets[s].used = y + it.h + gap;
    placements[it.i] = { sheet: s, x: gap, y, rotated: it.rotated, oversize: false };
  }
  return { placements, sheets: sheets.map(({ w, h }) => ({ w, h })) };
}

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

/** One cut part of a drawing: closed outlines, open chains, and an optional label (open strokes). */
export type DrawingPart = { id: string; closed: Loop[]; open: Loop[]; label?: Loop[]; data?: Record<string, string> };
/** A drawing in millimetres, origin bottom-left, v up. */
export type Drawing = { width: number; height: number; parts: DrawingPart[] };

export const CUT_COLOR = "#ff0000";
export const LABEL_COLOR = "#0000ff";

const num = (n: number) => {
  const s = n.toFixed(3);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
};
const escapeXml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** Path data with v flipped for SVG (y down). Open chains are left without Z. */
export function svgPathData(d: Pick<Drawing, "height">, closed: Loop[], open: Loop[] = []): string {
  const flip = (p: Pt): Pt => [p[0], d.height - p[1]];
  let out = loopsToPathData(closed, flip);
  for (const l of open) {
    if (l.length < 2) continue;
    out += l.map((p, i) => `${i ? "L" : "M"}${num(p[0])} ${num(d.height - p[1])}`).join("");
  }
  return out;
}

/**
 * True-size SVG: width and height in mm, viewBox in mm. Cut lines are red
 * 0.1 mm hairlines; `fill` instead fills shapes black (even-odd) for
 * engraving. Labels sit in their own blue group, so laser software that maps
 * colours to layers (LightBurn does) puts them on a separate layer.
 */
export function drawingToSvg(d: Drawing, o: { fill?: boolean; title?: string } = {}): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(d.width)}mm" height="${num(d.height)}mm" viewBox="0 0 ${num(d.width)} ${num(d.height)}">`,
  );
  if (o.title) lines.push(`  <title>${escapeXml(o.title)}</title>`);
  lines.push("  <desc>Made with the Depthue STL to SVG converter (depthue.com). Units: millimetres.</desc>");
  const style = o.fill ? `fill="#000000" fill-rule="evenodd" stroke="none"` : `fill="none" stroke="${CUT_COLOR}" stroke-width="0.1"`;
  lines.push(`  <g id="${o.fill ? "engrave" : "cut"}" ${style}>`);
  for (const p of d.parts) {
    const data = Object.entries(p.data ?? {})
      .map(([k, v]) => ` data-${k}="${escapeXml(v)}"`)
      .join("");
    const path = svgPathData(d, p.closed, o.fill ? [] : p.open);
    lines.push(`    <g id="${escapeXml(p.id)}"${data}>${path ? `<path d="${path}"/>` : ""}</g>`);
  }
  lines.push("  </g>");
  const openParts = o.fill ? d.parts.filter((p) => p.open.length) : [];
  if (openParts.length) {
    lines.push(`  <g id="open-paths" fill="none" stroke="${CUT_COLOR}" stroke-width="0.1">`);
    for (const p of openParts) lines.push(`    <path d="${svgPathData(d, [], p.open)}"/>`);
    lines.push("  </g>");
  }
  const labelled = d.parts.filter((p) => p.label?.length);
  if (labelled.length) {
    lines.push(`  <g id="labels" fill="none" stroke="${LABEL_COLOR}" stroke-width="0.1" stroke-linecap="round" stroke-linejoin="round">`);
    for (const p of labelled) lines.push(`    <path id="label-${escapeXml(p.id)}" d="${svgPathData(d, [], p.label)}"/>`);
    lines.push("  </g>");
  }
  lines.push("</svg>");
  return lines.join("\n") + "\n";
}

/**
 * R12 DXF in millimetres: closed polylines for outlines, open ones for loose
 * chains and labels. With `layerPerPart` each part gets its own DXF layer
 * (one per slice); otherwise every outline goes on CUT. Labels go on LABELS.
 */
export function drawingToDxf(d: Drawing, o: { layerPerPart?: boolean } = {}): string {
  const paths: DxfPath[] = [];
  const layers: DxfLayer[] = [];
  if (!o.layerPerPart) layers.push({ name: "CUT", color: 1 });
  for (const p of d.parts) {
    const layer = o.layerPerPart ? p.id.toUpperCase() : "CUT";
    if (o.layerPerPart) layers.push({ name: layer, color: 1 });
    for (const l of p.closed) if (l.length >= 3) paths.push({ points: l.map(([x, y]) => [x, y]), closed: true, layer });
    for (const l of p.open) if (l.length >= 2) paths.push({ points: l.map(([x, y]) => [x, y]), closed: false, layer });
  }
  const labels = d.parts.flatMap((p) => p.label ?? []);
  if (labels.length) {
    layers.push({ name: "LABELS", color: 5 });
    for (const l of labels) paths.push({ points: l.map(([x, y]) => [x, y]), closed: false, layer: "LABELS" });
  }
  return writeDxf({ paths, layers, units: "mm" });
}

/** Counts for the stats panel. */
export function countRegions(regions: Region[]) {
  let holes = 0, points = 0;
  for (const r of regions) {
    holes += r.holes.length;
    points += r.outer.length;
    for (const h of r.holes) points += h.length;
  }
  return { parts: regions.length, holes, loops: regions.length + holes, points };
}
