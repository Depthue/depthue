// GENERATED from Depthue Studio (src/lib/vector.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * 2D outline helpers shared by the vector tools (SVG to STL, PNG to STL, QR
 * codes, STL to SVG). Pure functions, no DOM, so they run on the main thread
 * or in a worker.
 *
 * Points are [x, y] pairs. Traced outlines come out in pixel units with the
 * origin at the image's top-left corner and y pointing down, like a canvas.
 * Callers scale them to millimetres, and flip y where a mesh or DXF needs y up.
 */

export type Pt = [number, number];
/** A closed polygon. The first point is not repeated at the end. */
export type Loop = Pt[];
/** One filled area: an outer boundary and the holes inside it. */
export type Region = { outer: Loop; holes: Loop[] };

/** Shoelace area. In y-down screen coordinates a loop that runs clockwise on screen is positive. */
export function signedArea(loop: Loop): number {
  let a = 0;
  for (let i = 0, n = loop.length; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Even-odd ray test. */
export function pointInLoop(pt: Pt, loop: Loop): boolean {
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Marching squares segment table. Cell corners: a top-left (8), b top-right (4),
// c bottom-right (2), d bottom-left (1). Edges: 0 top (a-b), 1 right (b-c),
// 2 bottom (d-c), 3 left (a-d). Each entry lists directed segments [from, to]
// so the inside (value >= level) is on the right when walking in y-down
// coordinates. Built once from unit-square geometry so the orientation cannot
// drift from the topology.
const MID: Pt[] = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
const CORNER: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]]; // a b c d
const CORNER_BIT = [8, 4, 2, 1];
const EDGE_CORNERS = [[0, 1], [1, 2], [3, 2], [0, 3]];

function buildTable(connectedSaddle: boolean): number[][][] {
  const table: number[][][] = [];
  for (let idx = 0; idx < 16; idx++) {
    const inside = (k: number) => (idx & CORNER_BIT[k]) !== 0;
    const crossed = [0, 1, 2, 3].filter((e) => inside(EDGE_CORNERS[e][0]) !== inside(EDGE_CORNERS[e][1]));
    let pairs: number[][] = [];
    if (crossed.length === 2) pairs = [crossed];
    else if (crossed.length === 4) {
      // Saddle: either the inside corners connect through the centre (cut off the
      // outside corners) or they do not (cut off the inside corners).
      const cutInside = !connectedSaddle;
      const corners = [0, 1, 2, 3].filter((k) => inside(k) === cutInside);
      pairs = corners.map((k) => {
        const edges = [0, 1, 2, 3].filter((e) => EDGE_CORNERS[e].includes(k));
        return edges;
      });
    }
    table.push(
      pairs.map(([e1, e2]) => {
        const shared = EDGE_CORNERS[e1].find((k) => EDGE_CORNERS[e2].includes(k));
        const ref = shared ?? 0;
        const p = MID[e1], q = MID[e2], r = CORNER[ref];
        const cross = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        const wantRight = inside(ref);
        return (cross > 0) === wantRight ? [e1, e2] : [e2, e1];
      }),
    );
  }
  return table;
}
const TABLE_CONNECTED = buildTable(true);
const TABLE_SPLIT = buildTable(false);

/**
 * Iso-contours of a scalar field at `level` (marching squares), linked into
 * closed loops with sub-pixel accuracy by linear interpolation along cell edges.
 *
 * `field` is row-major `w` × `h`, sampled at pixel centres, so a pixel's centre
 * sits at (x + 0.5, y + 0.5). Everything outside the image counts as below the
 * level, so every loop closes. Outer boundaries come out with positive signed
 * area and holes with negative (y-down), ready for `regionsFromLoops`. Saddle
 * cells are resolved by the cell's average value.
 *
 * For a 0/1 mask use level 0.5. For an anti-aliased or blurred grayscale image
 * the outline follows the smooth edge instead of the pixel staircase.
 */
export function traceField(field: ArrayLike<number>, w: number, h: number, level = 0.5): Loop[] {
  const W = w + 2;
  const H = h + 2;
  const outside = Math.min(0, level - 1);
  const val = (i: number, j: number) => (i < 1 || j < 1 || i > w || j > h ? outside : field[(j - 1) * w + (i - 1)]);
  const next = new Map<number, number>();

  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const va = val(i, j), vb = val(i + 1, j), vc = val(i + 1, j + 1), vd = val(i, j + 1);
      const idx = (va >= level ? 8 : 0) | (vb >= level ? 4 : 0) | (vc >= level ? 2 : 0) | (vd >= level ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const segs = (idx === 5 || idx === 10) && (va + vb + vc + vd) / 4 < level ? TABLE_SPLIT[idx] : TABLE_CONNECTED[idx];
      // Edge ids: horizontal edge from sample (i, j) to (i + 1, j) is even,
      // vertical edge from (i, j) to (i, j + 1) is odd.
      const ids = [(j * W + i) * 2, ((j * W + i + 1) * 2) | 1, ((j + 1) * W + i) * 2, ((j * W + i) * 2) | 1];
      for (const [e1, e2] of segs) next.set(ids[e1], ids[e2]);
    }
  }

  const point = (id: number): Pt => {
    const k = id >> 1;
    const i = k % W;
    const j = (k - i) / W;
    if ((id & 1) === 0) {
      const v0 = val(i, j), v1 = val(i + 1, j);
      const t = v1 === v0 ? 0.5 : (level - v0) / (v1 - v0);
      return [i - 0.5 + t, j - 0.5];
    }
    const v0 = val(i, j), v1 = val(i, j + 1);
    const t = v1 === v0 ? 0.5 : (level - v0) / (v1 - v0);
    return [i - 0.5, j - 0.5 + t];
  };

  const loops: Loop[] = [];
  for (const start of next.keys()) {
    if (!next.has(start)) continue;
    const loop: Loop = [];
    let id = start;
    for (let guard = 0; guard < 1e8; guard++) {
      const to = next.get(id);
      if (to === undefined) break;
      next.delete(id);
      loop.push(point(id));
      id = to;
      if (id === start) break;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Perpendicular distance from p to the segment a-b. */
function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function douglasPeucker(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let max = -1, at = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segDist(pts[i], pts[s], pts[e]);
      if (d > max) {
        max = d;
        at = i;
      }
    }
    if (max > tol && at > 0) {
      keep[at] = 1;
      stack.push([s, at], [at, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Douglas-Peucker for a closed loop: splits at the point farthest from the
 * first one so both chains are simplified with fixed ends. Keeps the loop's
 * orientation. Returns fewer than 3 points when the loop collapses.
 */
export function simplifyLoop(loop: Loop, tolerance: number): Loop {
  if (loop.length <= 3 || tolerance <= 0) return loop.slice();
  let far = 0, best = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = douglasPeucker(loop.slice(0, far + 1), tolerance);
  const b = douglasPeucker([...loop.slice(far), loop[0]], tolerance);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

/** Chaikin corner cutting on a closed loop: rounder curves, slightly smaller shapes. */
export function smoothLoop(loop: Loop, iterations = 1): Loop {
  let pts = loop;
  for (let k = 0; k < iterations; k++) {
    const out: Loop = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      out.push([0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]], [0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]]);
    }
    pts = out;
  }
  return pts;
}

/**
 * Groups loops into filled regions. Loops with positive area (as produced by
 * `traceField`) are outer boundaries; each negative loop becomes a hole of the
 * smallest outer boundary that contains it. Pass `byOrientation = false` to
 * classify by nesting depth instead (even depth = outer), for loops of unknown
 * orientation such as SVG or STL slice outlines. Regions are sorted largest
 * first and every outer is returned with positive area, every hole negative.
 */
export function regionsFromLoops(loops: Loop[], byOrientation = true): Region[] {
  const items = loops
    .filter((l) => l.length >= 3)
    .map((loop) => ({ loop, area: signedArea(loop), abs: Math.abs(signedArea(loop)), depth: 0 }))
    .filter((it) => it.abs > 1e-12);
  if (!byOrientation) {
    // Nesting depth: how many other loops contain this one.
    for (const it of items) {
      for (const other of items) {
        if (other === it || other.abs <= it.abs) continue;
        if (pointInLoop(it.loop[0], other.loop)) it.depth++;
      }
    }
  }
  const isOuter = (it: (typeof items)[number]) => (byOrientation ? it.area > 0 : it.depth % 2 === 0);
  const outers = items.filter(isOuter).sort((a, b) => a.abs - b.abs);
  const regions = new Map<(typeof items)[number], Region>();
  for (const o of outers) regions.set(o, { outer: o.area > 0 ? o.loop : o.loop.slice().reverse(), holes: [] });
  for (const h of items) {
    if (isOuter(h)) continue;
    const parent = outers.find((o) => o.abs > h.abs && pointInLoop(h.loop[0], o.loop));
    if (parent) regions.get(parent)!.holes.push(h.area < 0 ? h.loop : h.loop.slice().reverse());
  }
  return [...regions.entries()].sort((a, b) => b[0].abs - a[0].abs).map(([, r]) => r);
}

/** Otsu's threshold for values in 0..1 (256 bins). */
export function otsuThreshold(values: ArrayLike<number>): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[Math.max(0, Math.min(255, Math.round(values[i] * 255)))]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return (threshold + 0.5) / 255;
}

/**
 * Removes specks: islands of 1s smaller than `minPixels`, and holes (0 areas
 * not touching the border) smaller than `minPixels`. 4-connected. Returns a new mask.
 */
export function despeckle(mask: Uint8Array, w: number, h: number, minPixels: number): Uint8Array {
  const out = Uint8Array.from(mask);
  if (minPixels <= 1) return out;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const members: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start]) continue;
    const value = out[start];
    let top = 0, touchesBorder = false;
    members.length = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const p = stack[--top];
      members.push(p);
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesBorder = true;
      const visit = (q: number) => {
        if (!seen[q] && out[q] === value) {
          seen[q] = 1;
          stack[top++] = q;
        }
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }
    const small = members.length < minPixels;
    if (small && (value === 1 || !touchesBorder)) for (const p of members) out[p] = value ? 0 : 1;
  }
  return out;
}

/**
 * Euclidean distance (in pixels) from every pixel to the nearest pixel where
 * `mask` is 1 (0 on the mask itself). Felzenszwalb and Huttenlocher's exact
 * linear-time transform. `traceField(radius - distance, w, h, 0)` gives a
 * smooth outline offset outward by `radius` pixels (an outline base, a border).
 */
export function distanceField(mask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e20;
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = mask[i] ? 0 : INF;
  const pass = (len: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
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
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    pass(h);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    pass(w);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
  }
  return out;
}

/**
 * SVG path data for loops ("M x y L ... Z" per loop). `map` converts each point
 * (scale to millimetres, flip y); `precision` is the number of decimals. Pair
 * with fill-rule="evenodd" or keep outer and hole orientations opposite.
 */
export function loopsToPathData(loops: Loop[], map: (p: Pt) => Pt = (p) => p, precision = 3): string {
  const fmt = (n: number) => {
    const s = n.toFixed(precision);
    return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
  };
  return loops
    .filter((l) => l.length >= 3)
    .map((loop) => {
      const pts = loop.map(map);
      return `M${fmt(pts[0][0])} ${fmt(pts[0][1])}${pts
        .slice(1)
        .map((p) => `L${fmt(p[0])} ${fmt(p[1])}`)
        .join("")}Z`;
    })
    .join("");
}

/** Bounding box of loops: [minX, minY, maxX, maxY], or null when empty. */
export function loopsBounds(loops: Loop[]): [number, number, number, number] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const loop of loops) {
    for (const [x, y] of loop) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return minX === Infinity ? null : [minX, minY, maxX, maxY];
}
