// GENERATED from Depthue Studio (src/lib/extrude.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Flat artwork to printable solids: the engine behind SVG to STL, PNG to STL
 * and Text to STL. Pure functions and one cache-holding class, no DOM, so it
 * runs in a worker and in Node tests.
 *
 * Pipeline (all 2D work in pixel space, y down, like vector.ts):
 *
 *   coverage fields (one per colour, 0..1)      SVG and text are rasterised
 *        │                                      on the page; images are split
 *        ▼                                      into colours here
 *   traceField → clean, simplify → loops        a loop that the simplifier
 *        │                                      makes cross another falls
 *        ▼                                      back to its exact trace
 *   regionsFromLoops → earcut (verified)        every loop edge must come back
 *        │                                      exactly once, or the shape is
 *        ▼                                      retried, then dropped
 *   caps + walls in millimetres, Z up           each shell is closed and
 *                                               consistently wound by
 *                                               construction
 *
 * Why rasterise instead of extruding SVG paths directly: overlapping paths,
 * strokes, paint order and overlapping glyphs (script fonts) all need boolean
 * operations. A fine raster plus a sub-pixel trace gets the union right every
 * time, and the error is a small fraction of a pixel.
 *
 * Shells in one exported object never overlap: one trace per colour gives
 * disjoint regions, colours are a partition of the canvas (later paint covers
 * earlier paint), and adjacent colours are traced a hair inside their shared
 * boundary so no two shells share an edge. The base and the artwork touch
 * face to face, which every slicer merges.
 */
import { Earcut } from "three/src/extras/Earcut.js";
import { blur, edgeReport } from "./mesh";
import {
  distanceField,
  loopsBounds,
  loopsToPathData,
  otsuThreshold,
  regionsFromLoops,
  signedArea,
  simplifyLoop,
  smoothLoop,
  traceField,
  type Loop,
  type Pt,
  type Region,
} from "./vector";

/* ------------------------------------------------------------------------ */
/* Loops                                                                     */
/* ------------------------------------------------------------------------ */

/** Drops consecutive points closer than `minDist` and a repeated closing point. */
export function cleanLoop(loop: Loop, minDist = 1e-6): Loop {
  const out: Loop = [];
  for (const p of loop) {
    const q = out[out.length - 1];
    if (!q || Math.abs(p[0] - q[0]) > minDist || Math.abs(p[1] - q[1]) > minDist) out.push(p);
  }
  while (out.length > 2) {
    const a = out[0], b = out[out.length - 1];
    if (Math.abs(a[0] - b[0]) <= minDist && Math.abs(a[1] - b[1]) <= minDist) out.pop();
    else break;
  }
  return out;
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function within(ax: number, ay: number, bx: number, by: number, px: number, py: number) {
  return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by);
}

/** True when segments a-b and c-d cross or touch anywhere. */
export function segmentsTouch(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o1 = orient(a[0], a[1], b[0], b[1], c[0], c[1]);
  const o2 = orient(a[0], a[1], b[0], b[1], d[0], d[1]);
  const o3 = orient(c[0], c[1], d[0], d[1], a[0], a[1]);
  const o4 = orient(c[0], c[1], d[0], d[1], b[0], b[1]);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  if (o1 === 0 && within(a[0], a[1], b[0], b[1], c[0], c[1])) return true;
  if (o2 === 0 && within(a[0], a[1], b[0], b[1], d[0], d[1])) return true;
  if (o3 === 0 && within(c[0], c[1], d[0], d[1], a[0], a[1])) return true;
  if (o4 === 0 && within(c[0], c[1], d[0], d[1], b[0], b[1])) return true;
  return false;
}

/**
 * Indices of loops that cross or touch another loop, or themselves. A uniform
 * grid keeps it near linear: segments are bucketed by the cells they pass
 * through and only segments sharing a cell are compared.
 */
export function findCrossings(loops: Loop[]): Set<number> {
  const bad = new Set<number>();
  let total = 0;
  for (const l of loops) total += l.length;
  const b = loopsBounds(loops);
  if (!b || total < 3) return bad;
  const spanX = Math.max(1e-9, b[2] - b[0]), spanY = Math.max(1e-9, b[3] - b[1]);
  const cell = Math.max(1e-6, Math.sqrt((spanX * spanY) / total) * 2);
  const cols = Math.floor(spanX / cell) + 1;
  const rows = Math.floor(spanY / cell) + 1;
  const segLoop = new Int32Array(total), segIdx = new Int32Array(total);
  const buckets = new Map<number, number[]>();
  const add = (cx: number, cy: number, s: number) => {
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return;
    const key = cy * cols + cx;
    const list = buckets.get(key);
    if (list) {
      if (list[list.length - 1] !== s) list.push(s);
    } else buckets.set(key, [s]);
  };
  let s = 0;
  loops.forEach((loop, li) => {
    for (let i = 0; i < loop.length; i++, s++) {
      segLoop[s] = li;
      segIdx[s] = i;
      const p = loop[i], q = loop[(i + 1) % loop.length];
      const x0 = (Math.min(p[0], q[0]) - b[0]) / cell, x1 = (Math.max(p[0], q[0]) - b[0]) / cell;
      const y0 = (Math.min(p[1], q[1]) - b[1]) / cell, y1 = (Math.max(p[1], q[1]) - b[1]) / cell;
      const cx0 = Math.floor(x0), cx1 = Math.floor(x1), cy0 = Math.floor(y0), cy1 = Math.floor(y1);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= 9) {
        for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) add(cx, cy, s);
        continue;
      }
      // Long segment: walk the cells it crosses and take their neighbours too,
      // so a crossing exactly on a cell corner is never missed.
      const ax = (p[0] - b[0]) / cell, ay = (p[1] - b[1]) / cell, bx = (q[0] - b[0]) / cell, by = (q[1] - b[1]) / cell;
      const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2) + 1;
      let lastX = -1, lastY = -1;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const cx = Math.floor(ax + (bx - ax) * t), cy = Math.floor(ay + (by - ay) * t);
        if (cx === lastX && cy === lastY) continue;
        lastX = cx;
        lastY = cy;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(cx + dx, cy + dy, s);
      }
    }
  });

  const adjacent = (s1: number, s2: number) => {
    if (segLoop[s1] !== segLoop[s2]) return false;
    const n = loops[segLoop[s1]].length;
    const i = segIdx[s1], j = segIdx[s2];
    return (i + 1) % n === j || (j + 1) % n === i;
  };
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    for (let x = 0; x < list.length; x++) {
      const s1 = list[x];
      const l1 = segLoop[s1];
      const loop1 = loops[l1];
      const a = loop1[segIdx[s1]], bb = loop1[(segIdx[s1] + 1) % loop1.length];
      for (let y = x + 1; y < list.length; y++) {
        const s2 = list[y];
        const l2 = segLoop[s2];
        if (bad.has(l1) && bad.has(l2)) continue;
        const loop2 = loops[l2];
        const c = loop2[segIdx[s2]], d = loop2[(segIdx[s2] + 1) % loop2.length];
        if (adjacent(s1, s2)) {
          // Neighbours share a point by design. They are only wrong when they
          // fold back on each other (a zero-width spike).
          const n = loop1.length;
          if (n < 4) continue;
          const shared = segIdx[s2] === (segIdx[s1] + 1) % n ? bb : a;
          const other1 = shared === bb ? a : bb;
          const other2 = shared === c ? d : c;
          const o = orient(other1[0], other1[1], shared[0], shared[1], other2[0], other2[1]);
          const dot = (other1[0] - shared[0]) * (other2[0] - shared[0]) + (other1[1] - shared[1]) * (other2[1] - shared[1]);
          if (o === 0 && dot > 0) {
            bad.add(l1);
          }
          continue;
        }
        if (segmentsTouch(a, bb, c, d)) {
          bad.add(l1);
          bad.add(l2);
        }
      }
    }
  }
  return bad;
}

export type TraceSettings = {
  /** Iso level of the coverage field (0.5 is the drawn edge). */
  level: number;
  /** Douglas-Peucker tolerance in pixels. */
  tolerance: number;
  /** Loops with a smaller area (px²) are dropped: specks and pin holes. */
  minArea: number;
  /** Chaikin corner cutting passes before simplifying (0 for vector sources). */
  smooth?: number;
};

/**
 * Outlines of one coverage field: sub-pixel trace, then smoothing and
 * simplification. Any simplified loop that ends up crossing another (or
 * itself) is replaced by its exact trace, which marching squares guarantees
 * to be simple and disjoint. `ox`/`oy` place a cropped field on the canvas.
 */
export function traceLoops(field: ArrayLike<number>, w: number, h: number, ox: number, oy: number, t: TraceSettings): Loop[] {
  // Keep samples off the level itself: a sample exactly on it would put two
  // contour points on the same spot.
  const f = new Float32Array(w * h);
  const lo = t.level - 0.02, hi = t.level + 0.02;
  for (let i = 0; i < f.length; i++) {
    const v = field[i];
    f[i] = v > lo && v < hi ? (v < t.level ? lo : hi) : v;
  }
  const raw: Loop[] = [];
  for (const loop of traceField(f, w, h, t.level)) {
    const shifted: Loop = ox || oy ? loop.map((p) => [p[0] + ox, p[1] + oy] as Pt) : loop;
    const clean = cleanLoop(shifted);
    if (clean.length >= 3 && Math.abs(signedArea(clean)) >= Math.max(t.minArea, 1e-6)) raw.push(clean);
  }
  const processed = raw.map((loop) => {
    let p = loop;
    if (t.smooth) p = smoothLoop(p, t.smooth);
    if (t.tolerance > 0) p = simplifyLoop(p, t.tolerance);
    p = cleanLoop(p);
    if (p.length < 3) return loop;
    const a0 = signedArea(loop), a1 = signedArea(p);
    // A loop the simplifier collapsed or turned inside out keeps its exact trace.
    if (Math.sign(a0) !== Math.sign(a1) || Math.abs(a1) < Math.abs(a0) * 0.25) return loop;
    return p;
  });
  return repairCrossings(processed, raw);
}

/** Replaces crossing loops with their fallbacks until nothing crosses. */
export function repairCrossings(loops: Loop[], fallback: Loop[]): Loop[] {
  const out = loops.slice();
  for (let round = 0; round < 8; round++) {
    const bad = findCrossings(out);
    if (!bad.size) break;
    let changed = false;
    for (const i of bad) {
      if (out[i] !== fallback[i]) {
        out[i] = fallback[i];
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Triangulation                                                             */
/* ------------------------------------------------------------------------ */

/** A filled region ready to extrude: its loops, flat coordinates and a verified triangulation. */
export type Shape = {
  /** Outer loop first, then holes. Outer has positive signed area (y down). */
  loops: Loop[];
  /** Index of each loop's first vertex in `xy`. */
  starts: number[];
  /** Flat [x0, y0, x1, y1, ...] in pixels. */
  xy: Float64Array;
  /** Vertex indices, three per triangle, wound like the outer loop. */
  tri: Uint32Array;
};

function hash01(i: number, salt: number) {
  let h = Math.imul(i ^ Math.imul(salt, 0x27d4eb2d), 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca77);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae3d);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296 - 0.5;
}

/**
 * Earcut on a region, checked. Earcut drops exactly collinear points, which
 * would leave cracks against the side walls, so it runs on a copy jittered by
 * a millionth of a pixel (no three points stay exactly collinear) and the
 * indices are applied to the true coordinates. The result must use every loop
 * edge exactly once, in the loop's direction, and nothing else may be open.
 */
export function triangulate(region: Region): Shape | null {
  const loops = [region.outer, ...region.holes].filter((l) => l.length >= 3);
  if (!loops.length || loops[0] !== region.outer) return null;
  const starts: number[] = [];
  let count = 0;
  for (const l of loops) {
    starts.push(count);
    count += l.length;
  }
  const xy = new Float64Array(count * 2);
  let k = 0;
  for (const l of loops) {
    for (const p of l) {
      xy[k++] = p[0];
      xy[k++] = p[1];
    }
  }
  const holes = starts.slice(1);
  for (let attempt = 0; attempt < 3; attempt++) {
    const eps = 2e-6 * (attempt + 1);
    const data: number[] = new Array(count * 2);
    for (let i = 0; i < count; i++) {
      data[2 * i] = xy[2 * i] + eps * hash01(i, 11 + attempt * 7);
      data[2 * i + 1] = xy[2 * i + 1] + eps * hash01(i, 29 + attempt * 13);
    }
    const idx = Earcut.triangulate(data, holes.length ? holes : undefined, 2);
    const tri = verifyTriangulation(idx, xy, loops, starts);
    if (tri) return { loops, starts, xy, tri };
  }
  return null;
}

function verifyTriangulation(idx: number[], xy: Float64Array, loops: Loop[], starts: number[]): Uint32Array | null {
  const V = xy.length / 2;
  const H = loops.length - 1;
  if (idx.length !== 3 * (V + 2 * H - 2)) return null;
  let sum = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 2, b = idx[t + 1] * 2, c = idx[t + 2] * 2;
    sum += (xy[b] - xy[a]) * (xy[c + 1] - xy[a + 1]) - (xy[b + 1] - xy[a + 1]) * (xy[c] - xy[a]);
  }
  const flip = sum < 0;
  const tri = new Uint32Array(idx.length);
  const edges = new Map<number, number>();
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = flip ? idx[t + 2] : idx[t + 1], c = flip ? idx[t + 1] : idx[t + 2];
    tri[t] = a;
    tri[t + 1] = b;
    tri[t + 2] = c;
    if (a === b || b === c || a === c) return null;
    for (const key of [a * V + b, b * V + c, c * V + a]) edges.set(key, (edges.get(key) ?? 0) + 1);
  }
  let loopEdges = 0;
  for (let li = 0; li < loops.length; li++) {
    const s = starts[li], n = loops[li].length;
    for (let i = 0; i < n; i++) {
      const a = s + i, b = s + ((i + 1) % n);
      if (edges.get(a * V + b) !== 1 || edges.has(b * V + a)) return null;
      loopEdges++;
    }
  }
  let open = 0;
  for (const [key, c] of edges) {
    if (c !== 1) return null;
    const a = Math.floor(key / V), b = key - a * V;
    if (!edges.has(b * V + a)) open++;
  }
  return open === loopEdges ? tri : null;
}

/** Groups loops into regions and triangulates each. Failures are counted, never exported. */
export function shapesFromLoops(loops: Loop[]): { shapes: Shape[]; failed: number } {
  const shapes: Shape[] = [];
  let failed = 0;
  for (const region of regionsFromLoops(loops, true)) {
    const shape = triangulate(region);
    if (shape) shapes.push(shape);
    else failed++;
  }
  return { shapes, failed };
}

/* ------------------------------------------------------------------------ */
/* Solids                                                                    */
/* ------------------------------------------------------------------------ */

/** Pixel space to millimetres: X = (x - ox) s, or mirrored; Y = (oy - y) s (y flips to point up). */
export type Frame = { s: number; ox: number; oy: number; mirror: boolean; mirrorX: number };

/** Growable triangle buffer. */
export class TriangleSink {
  private buf = new Float32Array(9 * 4096);
  private n = 0;
  get length() {
    return this.n / 9;
  }
  tri(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
    if (this.n + 9 > this.buf.length) {
      const next = new Float32Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    const b = this.buf;
    let n = this.n;
    b[n++] = ax; b[n++] = ay; b[n++] = az;
    b[n++] = bx; b[n++] = by; b[n++] = bz;
    b[n++] = cx; b[n++] = cy; b[n++] = cz;
    this.n = n;
  }
  result(): Float32Array {
    return this.buf.slice(0, this.n);
  }
}

function mapped(shape: Shape, f: Frame): { X: Float64Array; Y: Float64Array } {
  const V = shape.xy.length / 2;
  const X = new Float64Array(V), Y = new Float64Array(V);
  for (let i = 0; i < V; i++) {
    const x = shape.xy[2 * i], y = shape.xy[2 * i + 1];
    X[i] = f.mirror ? (f.mirrorX - x) * f.s : (x - f.ox) * f.s;
    Y[i] = (f.oy - y) * f.s;
  }
  return { X, Y };
}

/** A horizontal face at height z. `up` faces +Z. */
export function emitCap(sink: TriangleSink, shape: Shape, f: Frame, z: number, up: boolean) {
  const { X, Y } = mapped(shape, f);
  // Positive in y-down pixels is clockwise once y points up, unless mirrored.
  const swap = up === !f.mirror;
  const t = shape.tri;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i], b = swap ? t[i + 2] : t[i + 1], c = swap ? t[i + 1] : t[i + 2];
    sink.tri(X[a], Y[a], z, X[b], Y[b], z, X[c], Y[c], z);
  }
}

/**
 * Side walls along every loop of a shape between z0 and z1, facing out of the
 * shape (or into it with `inward`, for the walls of a pocket).
 */
export function emitWalls(sink: TriangleSink, shape: Shape, f: Frame, z0: number, z1: number, inward = false) {
  const { X, Y } = mapped(shape, f);
  // Walking a loop in pixel order keeps the material on the right once y
  // flips; the wall winding below wants it on the left, so walk backwards.
  const backwards = !f.mirror !== inward;
  shape.loops.forEach((loop, li) => {
    const s = shape.starts[li], n = loop.length;
    for (let i = 0; i < n; i++) {
      const p = backwards ? s + ((i + 1) % n) : s + i;
      const q = backwards ? s + i : s + ((i + 1) % n);
      sink.tri(X[p], Y[p], z0, X[q], Y[q], z0, X[q], Y[q], z1);
      sink.tri(X[p], Y[p], z0, X[q], Y[q], z1, X[p], Y[p], z1);
    }
  });
}

/** Closed prisms: every shape from z0 to z1. */
export function extrudeShapes(shapes: Shape[], f: Frame, z0: number, z1: number, sink = new TriangleSink()): TriangleSink {
  for (const shape of shapes) {
    emitCap(sink, shape, f, z1, true);
    emitCap(sink, shape, f, z0, false);
    emitWalls(sink, shape, f, z0, z1);
  }
  return sink;
}

/**
 * A base plate with the artwork sunk into its top. `top` is the base minus
 * the pockets (as shapes), `pockets` the artwork union. One closed shell per
 * base island: bottom, outer walls, top, pocket walls and pocket floors share
 * every edge.
 */
export function engraveShapes(base: Shape[], top: Shape[], pockets: Shape[], f: Frame, thickness: number, depth: number, sink = new TriangleSink()): TriangleSink {
  const floor = thickness - depth;
  for (const shape of base) {
    emitCap(sink, shape, f, 0, false);
    emitWalls(sink, shape, f, 0, thickness);
  }
  for (const shape of top) emitCap(sink, shape, f, thickness, true);
  for (const shape of pockets) {
    emitWalls(sink, shape, f, floor, thickness, true);
    emitCap(sink, shape, f, floor, true);
  }
  return sink;
}

/* ------------------------------------------------------------------------ */
/* Base plates and the keychain tab                                          */
/* ------------------------------------------------------------------------ */

export type BaseSpec = {
  kind: "rect" | "rounded" | "outline";
  /** Artwork bounds in pixels [x0, y0, x1, y1]. */
  bounds: [number, number, number, number];
  /** Margin around the artwork (rect, rounded) or outline radius, in pixels. */
  margin: number;
  /** Corner radius for "rounded", in pixels. */
  corner: number;
  /** Grid step in pixels (coarser than the artwork raster for large pieces). */
  step: number;
  /** Artwork coverage on the full canvas, for the outline base. */
  art?: { data: ArrayLike<number>; width: number; height: number };
  /** Tab on one side, all in pixels. `cut: false` keeps the tab solid (for measuring the hole). */
  keychain?: { side: "top" | "left" | "right"; offset: number; hole: number; ring: number; gap: number; cut?: boolean } | null;
};

export type BaseField = {
  /** Signed distance in pixels, positive inside the base. */
  field: Float32Array;
  w: number;
  h: number;
  /** Canvas position of the grid's top-left corner, and the grid step. */
  x0: number;
  y0: number;
  step: number;
  hole: { cx: number; cy: number; r: number } | null;
  tabFailed: boolean;
};

/** Signed distance to a rounded box (positive inside). r = 0 gives sharp corners. */
function roundedBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number, r: number) {
  const qx = Math.abs(px - cx) - (hx - r), qy = Math.abs(py - cy) - (hy - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return r - (outside + inside);
}

/**
 * The base plate as a signed distance field on a grid. Rectangles are exact
 * distance functions; the outline base is the artwork's distance transform
 * (radius minus distance); the keychain tab is a disc plus a neck joined with
 * max(), and the hole is cut with min(). Tracing at 0 gives the outline.
 */
export function baseField(spec: BaseSpec): BaseField {
  const g = Math.max(1, spec.step);
  const [bx0, by0, bx1, by1] = spec.bounds;
  const tab = spec.keychain;
  const tabReach = tab ? 2 * (tab.hole + tab.ring) + tab.gap : 0;
  const pad = spec.margin + tabReach + 4 * g;
  const x0 = bx0 - pad, y0 = by0 - pad;
  const w = Math.ceil((bx1 - bx0 + 2 * pad) / g) + 1;
  const h = Math.ceil((by1 - by0 + 2 * pad) / g) + 1;
  const field = new Float32Array(w * h);
  const X = (i: number) => x0 + (i + 0.5) * g;
  const Y = (j: number) => y0 + (j + 0.5) * g;

  if (spec.kind === "outline" && spec.art) {
    const { data, width, height } = spec.art;
    const mask = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) {
      const fy0 = Math.max(0, Math.floor(y0 + j * g)), fy1 = Math.min(height, Math.ceil(y0 + (j + 1) * g));
      if (fy1 <= fy0) continue;
      for (let i = 0; i < w; i++) {
        const fx0 = Math.max(0, Math.floor(x0 + i * g)), fx1 = Math.min(width, Math.ceil(x0 + (i + 1) * g));
        let hit = 0;
        for (let fy = fy0; fy < fy1 && !hit; fy++) for (let fx = fx0; fx < fx1; fx++) if (data[fy * width + fx] >= 0.5) { hit = 1; break; }
        mask[j * w + i] = hit;
      }
    }
    const dist = distanceField(mask, w, h);
    for (let i = 0; i < field.length; i++) field[i] = spec.margin - dist[i] * g;
  } else {
    const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    const hx = (bx1 - bx0) / 2 + spec.margin, hy = (by1 - by0) / 2 + spec.margin;
    const r = spec.kind === "rounded" ? Math.min(spec.corner, hx, hy) : 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) field[j * w + i] = roundedBox(X(i), Y(j), cx, cy, hx, hy, r);
  }

  let hole: BaseField["hole"] = null;
  let tabFailed = false;
  if (tab) {
    const R = tab.hole + tab.ring;
    // Base extent, to centre the tab along the chosen side.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (field[j * w + i] < 0) continue;
        if (X(i) < minX) minX = X(i);
        if (X(i) > maxX) maxX = X(i);
        if (Y(j) < minY) minY = Y(j);
        if (Y(j) > maxY) maxY = Y(j);
      }
    }
    if (minX > maxX) tabFailed = true;
    else {
      const vertical = tab.side === "top";
      const lo = vertical ? minX : minY, hi = vertical ? maxX : maxY;
      const along = Math.min(hi - R, Math.max(lo + R, (lo + hi) / 2 + tab.offset));
      // The outermost base point inside the tab's band along that side.
      let edge = Infinity;
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          if (field[j * w + i] < 0) continue;
          const a = vertical ? X(i) : Y(j);
          if (Math.abs(a - along) > R) continue;
          const d = tab.side === "top" ? Y(j) : tab.side === "left" ? X(i) : -X(i);
          if (d < edge) edge = d;
        }
      }
      if (!Number.isFinite(edge)) tabFailed = true;
      else {
        const out = tab.hole + tab.gap; // hole centre this far beyond the edge
        const hcx = tab.side === "top" ? along : tab.side === "left" ? edge - out : -edge + out;
        const hcy = tab.side === "top" ? edge - out : along;
        hole = { cx: hcx, cy: hcy, r: tab.hole };
        const neck = out + 2 * tab.ring + g; // reaches into the plate
        for (let j = 0; j < h; j++) {
          for (let i = 0; i < w; i++) {
            const px = X(i), py = Y(j);
            const disc = R - Math.hypot(px - hcx, py - hcy);
            let box: number;
            if (tab.side === "top") box = roundedBox(px, py, hcx, hcy + neck / 2, R, neck / 2, 0);
            else if (tab.side === "left") box = roundedBox(px, py, hcx + neck / 2, hcy, neck / 2, R, 0);
            else box = roundedBox(px, py, hcx - neck / 2, hcy, neck / 2, R, 0);
            const k = j * w + i;
            const solid = Math.max(field[k], disc, box);
            field[k] = tab.cut === false ? solid : Math.min(solid, Math.hypot(px - hcx, py - hcy) - tab.hole);
          }
        }
      }
    }
  }
  return { field, w, h, x0, y0, step: g, hole, tabFailed };
}

/** Bilinear sample of a base field at a canvas point (outside the grid counts as outside the base). */
export function sampleBase(b: BaseField, x: number, y: number): number {
  const u = (x - b.x0) / b.step - 0.5, v = (y - b.y0) / b.step - 0.5;
  const i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= b.w - 1 || j >= b.h - 1) return -1e9;
  const tx = u - i, ty = v - j;
  const k = j * b.w + i;
  const a = b.field[k], c = b.field[k + 1], d = b.field[k + b.w], e = b.field[k + b.w + 1];
  return (a * (1 - tx) + c * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
}

/** Outline loops of a base field, on the artwork canvas. */
export function baseLoops(b: BaseField): Loop[] {
  const loops: Loop[] = [];
  const raw: Loop[] = [];
  for (const loop of traceField(b.field, b.w, b.h, 0)) {
    const mappedLoop = cleanLoop(loop.map((p) => [b.x0 + p[0] * b.step, b.y0 + p[1] * b.step] as Pt));
    if (mappedLoop.length < 3 || Math.abs(signedArea(mappedLoop)) < b.step * b.step) continue;
    raw.push(mappedLoop);
    const simple = cleanLoop(simplifyLoop(mappedLoop, 0.2 * b.step));
    loops.push(simple.length >= 3 && Math.sign(signedArea(simple)) === Math.sign(signedArea(mappedLoop)) ? simple : mappedLoop);
  }
  return repairCrossings(loops, raw);
}

/* ------------------------------------------------------------------------ */
/* Images: threshold or colour separation                                    */
/* ------------------------------------------------------------------------ */

export type ImageTrace = {
  /** Where the shape comes from: dark versus light pixels, or the alpha channel. */
  shape: "brightness" | "alpha";
  /** 0..1, or null for Otsu. Brightness mode only. */
  threshold: number | null;
  invert: boolean;
  /** 1 = one shape by threshold; 2..6 = colour separation. */
  colors: number;
  /** Islands and holes smaller than this many pixels are removed. */
  despeckle: number;
  /** Blur radius in pixels before tracing. */
  smoothing: number;
};

/** A coverage field for one colour, cropped to where it has ink. */
export type FieldLayer = {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  data: Float32Array;
  /** Pixels covered (sum of coverage). */
  area: number;
  /** Probably the background of an opaque image (left out by default). */
  background?: boolean;
};

const LINEAR = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return t;
})();

function oklab(r: number, g: number, b: number): [number, number, number] {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function hex(r: number, g: number, b: number) {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function parseHex(color: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A plain colour name for part and file names ("Navy", "Amber"...). */
export function colorName(color: string): string {
  const [r, g, b] = parseHex(color);
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let hue = 0;
  if (d) {
    const R = r / 255, G = g / 255, B = b / 255;
    if (max === R) hue = 60 * (((G - B) / d) % 6);
    else if (max === G) hue = 60 * ((B - R) / d + 2);
    else hue = 60 * ((R - G) / d + 4);
    if (hue < 0) hue += 360;
  }
  if (s < 0.18 || d < 0.08) return l < 0.16 ? "Black" : l > 0.86 ? "White" : l < 0.45 ? "Charcoal" : "Gray";
  if (l < 0.3 && hue > 200 && hue < 260) return "Navy";
  if (hue < 15 || hue >= 345) return l < 0.35 ? "Maroon" : "Red";
  if (hue < 40) return l < 0.4 ? "Brown" : "Orange";
  if (hue < 52) return l < 0.4 ? "Olive" : "Amber";
  if (hue < 70) return "Yellow";
  if (hue < 160) return l < 0.3 ? "Dark green" : "Green";
  if (hue < 195) return "Teal";
  if (hue < 255) return "Blue";
  if (hue < 290) return "Purple";
  return "Pink";
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** k-means in OKLab on a sample of opaque pixels, k-means++ seeded, deterministic. */
export function kmeansColors(rgba: ArrayLike<number>, opaque: Uint8Array, k: number): Float32Array {
  const n = opaque.length;
  const idx: number[] = [];
  for (let i = 0; i < n; i++) if (opaque[i]) idx.push(i);
  const rand = mulberry(1234567);
  const target = 40000;
  const pts: number[] = [];
  if (idx.length <= target) for (const i of idx) pts.push(i);
  else {
    const step = idx.length / target;
    for (let s = 0; s < target; s++) pts.push(idx[Math.min(idx.length - 1, Math.floor(s * step + rand() * step))]);
  }
  const m = pts.length;
  const lab = new Float32Array(m * 3);
  for (let s = 0; s < m; s++) {
    const p = pts[s] * 4;
    const c = oklab(rgba[p], rgba[p + 1], rgba[p + 2]);
    lab[s * 3] = c[0];
    lab[s * 3 + 1] = c[1];
    lab[s * 3 + 2] = c[2];
  }
  const centers = new Float32Array(k * 3);
  if (!m) return centers;
  const dist = new Float64Array(m).fill(Infinity);
  let first = Math.floor(rand() * m);
  for (let c = 0; c < k; c++) {
    centers.set(lab.subarray(first * 3, first * 3 + 3), c * 3);
    let total = 0;
    for (let s = 0; s < m; s++) {
      const dl = lab[s * 3] - centers[c * 3], da = lab[s * 3 + 1] - centers[c * 3 + 1], db = lab[s * 3 + 2] - centers[c * 3 + 2];
      const d = dl * dl + da * da + db * db;
      if (d < dist[s]) dist[s] = d;
      total += dist[s];
    }
    if (!(total > 0)) {
      // Fewer distinct colours than k: duplicate the last centre.
      for (let r = c + 1; r < k; r++) centers.set(centers.subarray(c * 3, c * 3 + 3), r * 3);
      break;
    }
    let pick = rand() * total;
    first = 0;
    for (let s = 0; s < m; s++) {
      pick -= dist[s];
      if (pick <= 0) {
        first = s;
        break;
      }
    }
  }
  const assign = new Int32Array(m);
  for (let iter = 0; iter < 16; iter++) {
    let moved = 0;
    for (let s = 0; s < m; s++) {
      let best = 0, bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const dl = lab[s * 3] - centers[c * 3], da = lab[s * 3 + 1] - centers[c * 3 + 1], db = lab[s * 3 + 2] - centers[c * 3 + 2];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[s] !== best || iter === 0) moved++;
      assign[s] = best;
    }
    const sums = new Float64Array(k * 4);
    for (let s = 0; s < m; s++) {
      const c = assign[s];
      sums[c * 4] += lab[s * 3];
      sums[c * 4 + 1] += lab[s * 3 + 1];
      sums[c * 4 + 2] += lab[s * 3 + 2];
      sums[c * 4 + 3]++;
    }
    for (let c = 0; c < k; c++) {
      if (!sums[c * 4 + 3]) continue;
      centers[c * 3] = sums[c * 4] / sums[c * 4 + 3];
      centers[c * 3 + 1] = sums[c * 4 + 1] / sums[c * 4 + 3];
      centers[c * 3 + 2] = sums[c * 4 + 2] / sums[c * 4 + 3];
    }
    if (!moved) break;
  }
  return centers;
}

/** Nearest centre for every pixel, through a 6-bit-per-channel lookup table. -1 for transparent. */
function assignLabels(rgba: ArrayLike<number>, opaque: Uint8Array, centers: Float32Array, k: number): Int8Array {
  const lut = new Int8Array(1 << 18).fill(-1);
  const labels = new Int8Array(opaque.length).fill(-1);
  for (let i = 0; i < opaque.length; i++) {
    if (!opaque[i]) continue;
    const p = i * 4;
    const key = ((rgba[p] >> 2) << 12) | ((rgba[p + 1] >> 2) << 6) | (rgba[p + 2] >> 2);
    let label = lut[key];
    if (label < 0) {
      const c = oklab((rgba[p] & 0xfc) | 2, (rgba[p + 1] & 0xfc) | 2, (rgba[p + 2] & 0xfc) | 2);
      let bestD = Infinity;
      label = 0;
      for (let j = 0; j < k; j++) {
        const dl = c[0] - centers[j * 3], da = c[1] - centers[j * 3 + 1], db = c[2] - centers[j * 3 + 2];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          label = j;
        }
      }
      lut[key] = label;
    }
    labels[i] = label;
  }
  return labels;
}

/** 3×3 majority vote on a label map: strips the one-pixel fringes anti-aliasing leaves between colours. */
export function majorityFilter(labels: Int8Array, w: number, h: number, k: number): Int8Array {
  const out = Int8Array.from(labels);
  const counts = new Int32Array(k + 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      counts.fill(0);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          counts[labels[yy * w + xx] + 1]++;
        }
      }
      let best = labels[y * w + x] + 1;
      for (let c = 0; c <= k; c++) if (counts[c] > counts[best]) best = c;
      if (counts[best] >= 5) out[y * w + x] = best - 1;
    }
  }
  return out;
}

/**
 * Removes small connected areas of any label (including transparent, -1) by
 * giving them the most common label around them, so colours stay a partition:
 * no pixel ever belongs to two colours.
 */
export function despeckleLabels(labels: Int8Array, w: number, h: number, minPixels: number): Int8Array {
  const out = Int8Array.from(labels);
  if (minPixels <= 1) return out;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const members: number[] = [];
  const around = new Map<number, number>();
  for (let start = 0; start < w * h; start++) {
    if (seen[start]) continue;
    const value = out[start];
    let top = 0;
    members.length = 0;
    around.clear();
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const p = stack[--top];
      members.push(p);
      const x = p % w, y = (p - x) / w;
      const visit = (q: number) => {
        const v = out[q];
        if (v === value) {
          if (!seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        } else around.set(v, (around.get(v) ?? 0) + 1);
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }
    if (members.length >= minPixels || !around.size) continue;
    let best = value, bestN = -1;
    for (const [v, n] of around) {
      if (n > bestN) {
        bestN = n;
        best = v;
      }
    }
    for (const p of members) out[p] = best;
  }
  return out;
}

/** Crops a full-canvas field to its ink (plus a margin) as a layer. */
export function cropLayer(id: string, name: string, color: string, field: Float32Array, w: number, h: number, margin = 2): FieldLayer | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = field[y * w + x];
      if (v <= 0.01) continue;
      area += v;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - margin);
  y0 = Math.max(0, y0 - margin);
  x1 = Math.min(w - 1, x1 + margin);
  y1 = Math.min(h - 1, y1 + margin);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const data = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) data.set(field.subarray((y + y0) * w + x0, (y + y0) * w + x0 + cw), y * cw);
  return { id, name, color, x: x0, y: y0, w: cw, h: ch, data, area };
}

/**
 * Splits an image into coverage fields: one shape by threshold (brightness
 * or alpha), or 2 to 6 colour layers by k-means. Returns the threshold used.
 */
export function imageLayers(rgba: Uint8ClampedArray, w: number, h: number, o: ImageTrace): { layers: FieldLayer[]; threshold: number | null } {
  const n = w * h;
  const minPx = Math.max(1, Math.round(o.despeckle));
  const smooth = (mask: Float32Array) => (o.smoothing > 0 ? blur(mask, w, h, o.smoothing, 2) : mask);

  if (o.colors <= 1) {
    const mask = new Uint8Array(n);
    let threshold: number | null = null;
    if (o.shape === "alpha") {
      for (let i = 0; i < n; i++) mask[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
    } else {
      const lum = new Float32Array(n);
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const a = rgba[p + 3] / 255;
        const l = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
        lum[i] = l * a + (1 - a); // transparent counts as white paper
      }
      threshold = o.threshold ?? otsuThreshold(lum);
      for (let i = 0; i < n; i++) mask[i] = lum[i] < threshold ? 1 : 0;
    }
    if (o.invert) for (let i = 0; i < n; i++) mask[i] = mask[i] ? 0 : 1;
    let labels: Int8Array = new Int8Array(n);
    for (let i = 0; i < n; i++) labels[i] = mask[i] ? 0 : -1;
    labels = despeckleLabels(labels, w, h, minPx);
    const field = new Float32Array(n);
    let r = 0, g = 0, b = 0, c = 0;
    for (let i = 0; i < n; i++) {
      if (labels[i] !== 0) continue;
      field[i] = 1;
      if (rgba[i * 4 + 3] > 128) {
        r += rgba[i * 4];
        g += rgba[i * 4 + 1];
        b += rgba[i * 4 + 2];
        c++;
      }
    }
    const color = c ? hex(r / c, g / c, b / c) : "#2b2d33";
    const layer = cropLayer("shape", "Shape", color, smooth(field), w, h, Math.ceil(o.smoothing * 2) + 2);
    return { layers: layer ? [{ ...layer, name: colorName(color) }] : [], threshold };
  }

  const k = Math.max(2, Math.min(6, Math.round(o.colors)));
  const opaque = new Uint8Array(n);
  let transparent = 0;
  for (let i = 0; i < n; i++) {
    opaque[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
    if (!opaque[i]) transparent++;
  }
  const centers = kmeansColors(rgba, opaque, k);
  let labels = assignLabels(rgba, opaque, centers, k);
  labels = majorityFilter(labels, w, h, k);
  labels = majorityFilter(labels, w, h, k);
  labels = despeckleLabels(labels, w, h, minPx);

  // The colour that owns most of the border is the background of an opaque image.
  let background = -2;
  if (transparent < n * 0.01) {
    const border = new Int32Array(k + 1);
    let total = 0;
    for (let x = 0; x < w; x++) {
      border[labels[x] + 1]++;
      border[labels[(h - 1) * w + x] + 1]++;
      total += 2;
    }
    for (let y = 1; y < h - 1; y++) {
      border[labels[y * w] + 1]++;
      border[labels[y * w + w - 1] + 1]++;
      total += 2;
    }
    let best = 0;
    for (let c = 1; c <= k; c++) if (border[c] > border[best]) best = c;
    if (best > 0 && border[best] >= total * 0.4) background = best - 1;
  }

  const layers: FieldLayer[] = [];
  for (let c = 0; c < k; c++) {
    const field = new Float32Array(n);
    let r = 0, g = 0, b = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (labels[i] !== c) continue;
      field[i] = 1;
      r += rgba[i * 4];
      g += rgba[i * 4 + 1];
      b += rgba[i * 4 + 2];
      cnt++;
    }
    if (!cnt) continue;
    const color = hex(r / cnt, g / cnt, b / cnt);
    const layer = cropLayer(`c${c}`, colorName(color), color, smooth(field), w, h, Math.ceil(o.smoothing * 2) + 2);
    if (layer) layers.push({ ...layer, background: c === background });
  }
  layers.sort((a, b) => b.area - a.area);
  return { layers: dedupeNames(layers), threshold: null };
}

function dedupeNames<T extends { name: string }>(items: T[]): T[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    const n = (seen.get(it.name) ?? 0) + 1;
    seen.set(it.name, n);
    return n > 1 ? { ...it, name: `${it.name} ${n}` } : it;
  });
}

/* ------------------------------------------------------------------------ */
/* Thin features                                                             */
/* ------------------------------------------------------------------------ */

/**
 * The width of the thinnest printable-looking feature narrower than `minMm`,
 * in mm, or null when everything is wide enough.
 *
 * 1. Opening: cells within reach of a disc of the minimum width that fits
 *    inside the shape are fine. What is left over is "thin".
 * 2. Local thickness inside each thin area: every cell takes the largest
 *    inscribed disc that covers it, so a cell at the edge of a stroke still
 *    knows the stroke's width.
 * 3. Only areas that stay narrower than 80% of the minimum for at least
 *    1.2 mm count. The corners of thick shapes and the ends of sharp tips
 *    narrow to nothing too, but only over a short distance.
 *
 * Runs on a grid of cells no larger than a quarter of the minimum width,
 * capped at about 1000 cells per side when the piece is small.
 */
export function thinFeature(layer: FieldLayer, mmPerPx: number, minMm: number): number | null {
  const f = Math.max(1, Math.min(Math.ceil(Math.max(layer.w, layer.h) / 1000), Math.floor(minMm / 4 / mmPerPx)));
  const w = Math.ceil(layer.w / f) + 2, h = Math.ceil(layer.h / f) + 2;
  const inside = new Uint8Array(w * h);
  let any = false;
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      let sum = 0, cnt = 0;
      for (let y = (j - 1) * f; y < Math.min(layer.h, j * f); y++) {
        for (let x = (i - 1) * f; x < Math.min(layer.w, i * f); x++) {
          sum += layer.data[y * layer.w + x];
          cnt++;
        }
      }
      if (cnt && sum / cnt >= 0.5) {
        inside[j * w + i] = 1;
        any = true;
      }
    }
  }
  if (!any) return null;
  const px = mmPerPx * f; // mm per cell
  const r = minMm / 2 / px; // disc radius in cells
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < outside.length; i++) outside[i] = inside[i] ? 0 : 1;
  // Distance from a cell centre to the nearest empty cell centre; the real
  // edge is half a cell closer.
  const dIn = distanceField(outside, w, h);
  const eroded = new Uint8Array(w * h);
  let kept = 0;
  for (let i = 0; i < eroded.length; i++) {
    if (inside[i] && dIn[i] >= r) {
      eroded[i] = 1;
      kept++;
    }
  }
  const dOpen = kept ? distanceField(eroded, w, h) : null;
  const thin = new Uint8Array(w * h);
  for (let i = 0; i < thin.length; i++) if (inside[i] && (!dOpen || dOpen[i] > r + 0.75)) thin[i] = 1;

  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const local = new Float32Array(w * h);
  const limit = 0.8 * minMm;
  let worst: number | null = null;
  for (let s = 0; s < thin.length; s++) {
    if (!thin[s] || seen[s]) continue;
    const cells: number[] = [];
    let top = 0;
    stack[top++] = s;
    seen[s] = 1;
    while (top) {
      const p = stack[--top];
      cells.push(p);
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (thin[q] && !seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        }
      }
    }
    if (cells.length < 3) continue;
    // Local thickness: paint each cell's inscribed disc, largest first.
    cells.sort((a, b) => dIn[b] - dIn[a]);
    for (const q of cells) {
      const d = dIn[q];
      if (local[q] >= d) continue;
      const qx = q % w, qy = (q - qx) / w;
      const R = Math.ceil(d);
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy > (d + 0.5) * (d + 0.5)) continue;
          const xx = qx + dx, yy = qy + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const k = yy * w + xx;
          if (thin[k] && local[k] < d) local[k] = d;
        }
      }
    }
    const widths: number[] = [];
    for (const q of cells) {
      const width = Math.max(1, 2 * Math.max(local[q], dIn[q]) - 1) * px;
      if (width < limit) widths.push(width);
    }
    if (widths.length < 3) continue;
    widths.sort((a, b) => a - b);
    const typical = widths[Math.floor(widths.length / 2)];
    const length = (widths.length * px * px) / typical;
    if (length >= 1.2) worst = worst === null ? typical : Math.min(worst, typical);
  }
  return worst;
}

/* ------------------------------------------------------------------------ */
/* The builder: stages with caches, so a slider only redoes what it changes  */
/* ------------------------------------------------------------------------ */

export type Source =
  | { kind: "fields"; width: number; height: number; layers: FieldLayer[]; capPx?: number }
  | { kind: "image"; width: number; height: number; rgba: Uint8ClampedArray };

export type TraceOptions = ImageTrace & {
  /** Douglas-Peucker tolerance in pixels. */
  simplify: number;
  /** Fields sources: fuse every colour into one layer. */
  merge: boolean;
};

export type LayerSetting = { include?: boolean; height?: number; color?: string; name?: string };

export type BuildOptions = {
  trace: TraceOptions;
  sizeBy: "width" | "height" | "cap";
  /** mm */
  size: number;
  layers: Record<string, LayerSetting>;
  /** mm, for layers without their own height */
  height: number;
  base: "none" | "rect" | "rounded" | "outline";
  baseThickness: number;
  /** mm: margin (rect, rounded) or radius (outline) */
  margin: number;
  /** mm, rounded corners */
  corner: number;
  baseColor: string;
  mirror: boolean;
  engrave: boolean;
  /** mm */
  engraveDepth: number;
  /** offset and hole diameter in mm */
  keychain: null | { side: "top" | "left" | "right"; offset: number; hole: number };
  /** mm, narrowest part that prints reliably (about two nozzle widths) */
  minFeature: number;
};

export type LayerInfo = {
  id: string;
  name: string;
  color: string;
  area: number;
  background: boolean;
  included: boolean;
  /** Narrowest feature below the minimum, in mm. */
  thin: number | null;
};

export type BuildObject = {
  id: string;
  name: string;
  color: string;
  triangles: Float32Array;
  watertight: boolean;
  /** Part of the single merged STL. Inlays are not: they fill the engraving and only make sense as separate parts. */
  merged: boolean;
};

export type BuildResult = {
  layers: LayerInfo[];
  objects: BuildObject[];
  /** X × Y × Z in mm */
  size: [number, number, number];
  /** mm per pixel */
  scale: number;
  triangles: number;
  /** For the 2D view: pixel-space paths and the box that frames them. */
  preview: { box: [number, number, number, number]; layers: Array<{ id: string; color: string; d: string }>; base: string | null };
  warnings: string[];
  threshold: number | null;
  ms: number;
};

type Traced = { shapes: Shape[]; failed: number; bounds: [number, number, number, number] | null; d: string };
type BaseBuild = { field: BaseField; shapes: Shape[]; loops: Loop[]; failed: number; d: string };
type PocketBuild = { pockets: Shape[]; top: Shape[]; clipped: boolean; broken: boolean };

/** Adjacent colours are traced slightly inside their shared edge so their shells never share a vertex. */
const MULTI_LEVEL = 0.54;

function union(layers: FieldLayer[], width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (const l of layers) {
    for (let y = 0; y < l.h; y++) {
      const row = (y + l.y) * width + l.x;
      for (let x = 0; x < l.w; x++) out[row + x] += l.data[y * l.w + x];
    }
  }
  for (let i = 0; i < out.length; i++) if (out[i] > 1) out[i] = 1;
  return out;
}

function boundsOf(list: Array<[number, number, number, number] | null>): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  for (const x of list) {
    if (!x) continue;
    b = b ? [Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])] : [x[0], x[1], x[2], x[3]];
  }
  return b;
}

function shapesPath(shapes: Shape[], map?: (p: Pt) => Pt, precision = 2) {
  return loopsToPathData(
    shapes.flatMap((sh) => sh.loops),
    map,
    precision,
  );
}

/** One-entry cache: keeps the latest value for a key. */
class Slot<T> {
  private key = "";
  private value: T | undefined;
  get(key: string, make: () => T): T {
    if (this.value !== undefined && key === this.key) return this.value;
    this.value = make();
    this.key = key;
    return this.value;
  }
  clear() {
    this.key = "";
    this.value = undefined;
  }
}

/**
 * Holds one source and rebuilds only what an option change requires:
 *   trace options → colour fields → outlines and triangulations (per layer)
 *   geometry options → base, engraving, solids (cheap)
 */
export class ModelBuilder {
  private source: Source | null = null;
  private fields = new Slot<{ layers: FieldLayer[]; threshold: number | null }>();
  private traced = new Map<string, Traced>();
  private thin = new Map<string, { key: string; value: number | null }>();
  private base = new Slot<BaseBuild>();
  private pockets = new Slot<PocketBuild>();
  private last: { options: BuildOptions; result: BuildResult; frame: Frame; base: BaseBuild | null; traced: Map<string, Traced> } | null = null;

  setSource(source: Source) {
    this.source = source;
    this.fields.clear();
    this.traced.clear();
    this.thin.clear();
    this.base.clear();
    this.pockets.clear();
    this.last = null;
  }

  hasSource() {
    return this.source !== null;
  }

  private stageFields(t: TraceOptions) {
    const src = this.source!;
    const key = src.kind === "image" ? JSON.stringify([t.shape, t.threshold, t.invert, t.colors, t.despeckle, t.smoothing]) : JSON.stringify([t.merge]);
    return this.fields.get(key, () => {
      this.traced.clear();
      this.thin.clear();
      this.base.clear();
      this.pockets.clear();
      if (src.kind === "image") return imageLayers(src.rgba, src.width, src.height, t);
      if (t.merge && src.layers.length > 1) {
        const all = union(src.layers, src.width, src.height);
        const biggest = src.layers.reduce((a, b) => (b.area > a.area ? b : a));
        const merged = cropLayer("all", "Artwork", biggest.color, all, src.width, src.height, 1);
        return { layers: merged ? [merged] : [], threshold: null };
      }
      return { layers: src.layers, threshold: null };
    });
  }

  private settings(t: TraceOptions, multi: boolean): TraceSettings {
    const vector = this.source!.kind === "fields";
    return {
      level: multi ? MULTI_LEVEL : 0.5,
      tolerance: Math.max(0.05, t.simplify),
      minArea: vector ? 0.5 : Math.max(1, t.despeckle * 0.5),
      smooth: 0,
    };
  }

  private trace(layer: FieldLayer, t: TraceOptions, multi: boolean): Traced {
    const key = `${layer.id}|${t.simplify}|${multi ? 1 : 0}`;
    const hit = this.traced.get(key);
    if (hit) return hit;
    const loops = traceLoops(layer.data, layer.w, layer.h, layer.x, layer.y, this.settings(t, multi));
    const { shapes, failed } = shapesFromLoops(loops);
    const traced: Traced = { shapes, failed, bounds: loopsBounds(shapes.map((s) => s.loops[0])), d: shapesPath(shapes) };
    this.traced.set(key, traced);
    return traced;
  }

  build(o: BuildOptions): BuildResult {
    const t0 = Date.now();
    if (!this.source) throw new Error("Nothing to build yet.");
    const src = this.source;
    const warnings: string[] = [];
    const { layers, threshold } = this.stageFields(o.trace);
    const multi = layers.length > 1;
    const setting = (l: FieldLayer): LayerSetting => o.layers[l.id] ?? {};
    const included = layers.filter((l) => setting(l).include ?? !l.background);
    const traced = new Map<string, Traced>();
    for (const l of included) traced.set(l.id, this.trace(l, o.trace, multi));
    const failed = [...traced.values()].reduce((n, t) => n + t.failed, 0);
    if (failed) warnings.push(`${failed} tiny ${failed === 1 ? "shape" : "shapes"} could not be closed cleanly and ${failed === 1 ? "was" : "were"} left out.`);
    const live = included.filter((l) => traced.get(l.id)!.shapes.length > 0);
    const art = boundsOf(live.map((l) => traced.get(l.id)!.bounds));

    const infos: LayerInfo[] = layers.map((l) => ({
      id: l.id,
      name: setting(l).name ?? l.name,
      color: setting(l).color ?? l.color,
      area: l.area,
      background: Boolean(l.background),
      included: included.includes(l),
      thin: null,
    }));
    if (!art) {
      warnings.push(included.length ? "Nothing printable was found. Check the threshold or the colours." : "Every layer is turned off. Turn one on to build a model.");
      this.last = null;
      return {
        layers: infos,
        objects: [],
        size: [0, 0, 0],
        scale: 0,
        triangles: 0,
        preview: { box: [0, 0, src.width, src.height], layers: [], base: null },
        warnings,
        threshold,
        ms: Date.now() - t0,
      };
    }

    // Scale: the artwork's width, height or cap height becomes the size in mm.
    const artW = art[2] - art[0], artH = art[3] - art[1];
    const capPx = src.kind === "fields" ? src.capPx : undefined;
    const ref = o.sizeBy === "cap" && capPx ? capPx : o.sizeBy === "width" ? artW : artH;
    const s = Math.max(1e-6, o.size) / Math.max(1e-6, ref);

    for (const info of infos) {
      if (!info.included) continue;
      const layer = layers.find((l) => l.id === info.id)!;
      const key = `${s.toPrecision(6)}|${o.minFeature}`;
      let entry = this.thin.get(layer.id);
      if (!entry || entry.key !== key) {
        entry = { key, value: thinFeature(layer, s, o.minFeature) };
        this.thin.set(layer.id, entry);
      }
      info.thin = entry.value;
    }

    // Base plate and keychain tab.
    const wantBase = o.base !== "none" || o.engrave || Boolean(o.keychain);
    const baseKind: BaseSpec["kind"] = o.base === "none" ? "outline" : o.base;
    const thickness = Math.max(0.2, o.baseThickness);
    let base: BaseBuild | null = null;
    let baseKey = "";
    if (wantBase) {
      const extent = Math.max(artW, artH) * s + 2 * o.margin + (o.keychain ? o.keychain.hole + 12 : 0);
      const step = Math.max(1, Math.max(0.08, extent / 1400) / s);
      const kc = o.keychain;
      // Sides and shifts are as seen on the finished model: mirroring swaps
      // left and right, and pixel y points down while the model's y points up.
      const side = kc && o.mirror && kc.side !== "top" ? (kc.side === "left" ? "right" : "left") : kc?.side;
      const shift = kc ? (kc.side === "top" ? (o.mirror ? -kc.offset : kc.offset) : -kc.offset) : 0;
      const keychain = kc && side
        ? { side, offset: shift / s, hole: Math.max(0.5, kc.hole / 2) / s, ring: Math.max(2, kc.hole * 0.45 + 1) / s, gap: 1 / s }
        : null;
      const ids = live.map((l) => l.id).join(",");
      baseKey = JSON.stringify([baseKind, art, o.margin, o.corner, s, keychain, ids, o.trace.simplify]);
      base = this.base.get(baseKey, () => {
        const field = baseField({
          kind: baseKind,
          bounds: art,
          margin: Math.max(0.5, o.margin) / s,
          corner: Math.max(0, o.corner) / s,
          step,
          art: baseKind === "outline" ? { data: union(live, src.width, src.height), width: src.width, height: src.height } : undefined,
          keychain,
        });
        const loops = baseLoops(field);
        const { shapes, failed: baseFailed } = shapesFromLoops(loops);
        return { field, shapes, loops, failed: baseFailed, d: shapesPath(shapes) };
      });
      if (base.failed) warnings.push("Part of the base could not be closed and was left out.");
      if (base.field.tabFailed) warnings.push("The keychain tab could not find an edge to attach to on that side.");
    }

    // Engraving: pockets are the union of the included colours, kept clear of the plate's edge.
    let engraving: PocketBuild | null = null;
    let depth = 0;
    if (o.engrave && base) {
      depth = Math.min(Math.max(0.2, o.engraveDepth), thickness - 0.4);
      if (depth < o.engraveDepth - 1e-6) warnings.push(`Engraving depth limited to ${depth.toFixed(1)} mm so the floor stays at least 0.4 mm thick.`);
      const b = base;
      const key = `${baseKey}|${live.map((l) => l.id).join(",")}`;
      engraving = this.pockets.get(key, () => {
        const field = union(live, src.width, src.height);
        const clearance = Math.max(1.5 * b.field.step + o.trace.simplify + 1, 0.3 / s);
        let clipped = false;
        for (let y = 0; y < src.height; y++) {
          for (let x = 0; x < src.width; x++) {
            const k = y * src.width + x;
            if (field[k] <= 0) continue;
            const d = sampleBase(b.field, x + 0.5, y + 0.5) - clearance;
            if (d < 0.5) {
              const keep = Math.max(0, Math.min(1, d + 0.5));
              if (keep < field[k]) {
                field[k] = keep;
                clipped = true;
              }
            }
          }
        }
        const loops = traceLoops(field, src.width, src.height, 0, 0, this.settings(o.trace, false));
        const pockets = shapesFromLoops(loops);
        // The top face is the plate minus the pockets: pocket outlines, reversed, become its holes.
        const topLoops = [...b.loops, ...pockets.shapes.flatMap((sh) => sh.loops.map((l) => l.slice().reverse()))];
        const crossing = findCrossings(topLoops);
        const top = crossing.size ? { shapes: [], failed: 1 } : shapesFromLoops(topLoops);
        return { pockets: pockets.shapes, top: top.shapes, clipped, broken: crossing.size > 0 || top.failed > 0 || pockets.failed > 0 };
      });
      if (engraving.broken) {
        warnings.push("The engraving could not be cut cleanly at this size, so the plate is left flat. Try a larger margin or size.");
        engraving = null;
      } else if (engraving.clipped) warnings.push("The engraving was trimmed where it came too close to the edge of the plate or the keychain hole.");
    }

    // Pixels to mm, lower-left corner at the origin.
    const all = boundsOf([art, base ? loopsBounds(base.loops) : null])!;
    const frame: Frame = { s, ox: all[0], oy: all[3], mirror: o.mirror, mirrorX: all[2] };
    const objects: BuildObject[] = [];
    const finish = (id: string, name: string, color: string, sink: TriangleSink, merged: boolean) => {
      const triangles = sink.result();
      if (!triangles.length) return;
      objects.push({ id, name, color, triangles, watertight: edgeReport(triangles).watertight, merged });
    };

    if (base) {
      const sink = new TriangleSink();
      if (engraving) engraveShapes(base.shapes, engraving.top, engraving.pockets, frame, thickness, depth, sink);
      else extrudeShapes(base.shapes, frame, 0, thickness, sink);
      finish("base", "Base", o.baseColor, sink, true);
    }
    for (const l of live) {
      const st = setting(l);
      const tr = traced.get(l.id)!;
      if (o.engrave && base) {
        // Inlays: each colour fills its part of the engraving, flush with the top.
        if (!engraving || engraving.clipped) continue;
        finish(l.id, st.name ?? l.name, st.color ?? l.color, extrudeShapes(tr.shapes, frame, thickness - depth, thickness), false);
      } else {
        const h = Math.max(0.1, st.height ?? o.height);
        const z0 = base ? thickness : 0;
        finish(l.id, st.name ?? l.name, st.color ?? l.color, extrudeShapes(tr.shapes, frame, z0, z0 + h), true);
      }
    }
    if (o.engrave && engraving?.clipped && live.length) warnings.push("Inlay parts were left out because the engraving was trimmed.");

    let maxZ = 0;
    let triangles = 0;
    for (const obj of objects) {
      triangles += obj.triangles.length / 9;
      for (let i = 2; i < obj.triangles.length; i += 3) if (obj.triangles[i] > maxZ) maxZ = obj.triangles[i];
    }
    const pad = Math.max(all[2] - all[0], all[3] - all[1]) * 0.04 + 2;
    const result: BuildResult = {
      layers: infos,
      objects,
      size: [(all[2] - all[0]) * s, (all[3] - all[1]) * s, maxZ],
      scale: s,
      triangles,
      preview: {
        box: [all[0] - pad, all[1] - pad, all[2] - all[0] + 2 * pad, all[3] - all[1] + 2 * pad],
        layers: live.map((l) => ({ id: l.id, color: setting(l).color ?? l.color, d: traced.get(l.id)!.d })),
        base: base ? base.d : null,
      },
      warnings,
      threshold,
      ms: Date.now() - t0,
    };
    this.last = { options: o, result, frame, base, traced: new Map(live.map((l) => [l.id, traced.get(l.id)!])) };
    return result;
  }

  /**
   * The outlines from the last build as an SVG at real size (mm, y down):
   * one filled path per colour plus the base outline as a hairline. For laser
   * and cutter software, so it is never mirrored.
   */
  svg(title = "Depthue trace"): string | null {
    const last = this.last;
    if (!last) return null;
    const { result, frame } = last;
    const s = result.scale;
    const ox = frame.ox, oy = frame.oy - result.size[1] / s;
    const map = (p: Pt): Pt => [(p[0] - ox) * s, (p[1] - oy) * s];
    const w = result.size[0], h = result.size[1];
    const esc = (v: string) => v.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
    const out = [
      `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">\n<title>${esc(title)}</title>\n`,
    ];
    for (const info of result.layers) {
      const tr = last.traced.get(info.id);
      if (!info.included || !tr) continue;
      const id = info.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || info.id;
      out.push(`<path id="${esc(id)}" fill="${esc(info.color)}" fill-rule="evenodd" d="${shapesPath(tr.shapes, map, 3)}"/>\n`);
    }
    if (last.base) out.push(`<path id="base" fill="none" stroke="#000000" stroke-width="0.1" d="${shapesPath(last.base.shapes, map, 3)}"/>\n`);
    out.push("</svg>\n");
    return out.join("");
  }
}
