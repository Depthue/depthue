// GENERATED from Depthue Studio (src/lib/mesh-repair.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Mesh repair behind /tools/stl-repair/. Pure functions on typed arrays: no
 * DOM and no three.js, so the same code runs in a Web Worker and in Node tests.
 *
 * repairMesh runs these steps in order and reports each one:
 *
 *   1. Read      binary or ASCII STL, or OBJ (parseStl, parseObj). 3MF needs
 *                DOMParser, so the page reads it and passes triangles in.
 *   2. Weld      corners closer than the tolerance become one shared vertex.
 *   3. Clean     drop triangles with two corners on one vertex, flip away
 *                zero-area slivers, drop duplicate triangles.
 *   4. Manifold  drop loose flaps that put three faces on one edge, when it is
 *                unambiguous which faces are the extra ones. The rest is reported.
 *   5. Orient    one breadth-first walk per shell flips faces so that every
 *                edge shared by two faces runs once in each direction.
 *   6. Holes     open edges are chained into loops; each loop is closed by ear
 *                clipping on its best-fit plane, or by a fan around its centroid
 *                when that projection folds the loop over itself.
 *   7. Outward   closed shells point outward; a shell nested inside an odd
 *                number of others points inward, because it is a hollow.
 *   8. Pieces    optionally drop small floating shells.
 *
 * The page then checks the result again from scratch with analyzeMesh and with
 * edgeReport from mesh.ts. Self-intersections are not detected and overlapping
 * shells only where a sample point proves it: fixing either needs a boolean
 * union, which is a different job.
 */

/** Default weld tolerance, mm. Far below anything a printer can resolve. */
export const DEFAULT_TOLERANCE = 0.0001;

export type ParsedMesh = {
  /** Triangle soup, 9 floats per triangle, in the file's own units (mm for print files). */
  triangles: Float32Array;
  format: "binary STL" | "ASCII STL" | "OBJ" | "3MF";
  warnings: string[];
  /** OBJ only: vertices no face uses. STL cannot store them, so they are dropped. */
  unusedVertices: number;
};

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function looksAscii(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(1024, bytes.length)));
  return /^\s*solid/i.test(head) && /facet|endsolid/i.test(head);
}

function readBinaryStl(view: DataView, count: number, warnings: string[]): Float32Array {
  const out = new Float32Array(count * 9);
  let o = 0;
  let bad = 0;
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50 + 12;
    let ok = true;
    for (let k = 0; k < 9; k++) {
      const v = view.getFloat32(base + k * 4, true);
      if (!Number.isFinite(v)) ok = false;
      out[o + k] = v;
    }
    if (ok) o += 9;
    else bad++;
  }
  if (bad) warnings.push(`Skipped ${bad.toLocaleString("en-US")} triangles with invalid coordinates.`);
  return o === out.length ? out : out.slice(0, o);
}

/** Binary or ASCII STL. Binary is recognised by its size, so headers that start with "solid" still read correctly. */
export function parseStl(buffer: ArrayBuffer): ParsedMesh {
  const bytes = new Uint8Array(buffer);
  const warnings: string[] = [];
  if (bytes.length < 15) throw new Error("This file is empty or too short to be an STL.");
  const ascii = looksAscii(bytes);
  if (bytes.length >= 84) {
    const view = new DataView(buffer);
    const count = view.getUint32(80, true);
    const expected = 84 + count * 50;
    if (expected === bytes.length || (!ascii && count > 0 && expected < bytes.length)) {
      if (expected < bytes.length) warnings.push("Extra bytes after the last triangle were ignored.");
      return { triangles: readBinaryStl(view, count, warnings), format: "binary STL", warnings, unusedVertices: 0 };
    }
    if (!ascii) {
      const fit = Math.floor((bytes.length - 84) / 50);
      if (fit > 0) {
        warnings.push(`The file is cut short: read ${fit.toLocaleString("en-US")} of ${count.toLocaleString("en-US")} triangles.`);
        return { triangles: readBinaryStl(view, fit, warnings), format: "binary STL", warnings, unusedVertices: 0 };
      }
      throw new Error("This does not look like an STL file.");
    }
  }
  const text = new TextDecoder().decode(bytes);
  let out = new Float32Array(9 * 4096);
  let o = 0; // floats written for complete, valid triangles
  let pending = 0; // corners read for the current triangle
  let ok = true;
  let bad = 0;
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (o + 9 > out.length) {
      const grown = new Float32Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    for (let k = 1; k <= 3; k++) {
      const v = Number(m[k]);
      if (!Number.isFinite(v)) ok = false;
      out[o + pending * 3 + k - 1] = v;
    }
    if (++pending === 3) {
      if (ok) o += 9;
      else bad++;
      pending = 0;
      ok = true;
    }
  }
  if (pending) warnings.push("The last facet was incomplete and was skipped.");
  if (bad) warnings.push(`Skipped ${bad.toLocaleString("en-US")} facets with invalid coordinates.`);
  if (!o) throw new Error("No triangles were found in this STL.");
  return { triangles: out.slice(0, o), format: "ASCII STL", warnings, unusedVertices: 0 };
}

/** Wavefront OBJ: `v` and `f` lines. Polygons become fans, negative indices count from the end. */
export function parseObj(source: ArrayBuffer | string): ParsedMesh {
  const text = typeof source === "string" ? source : new TextDecoder().decode(source);
  const warnings: string[] = [];
  let verts = new Float64Array(3 * 4096);
  let vcount = 0;
  let tris = new Float32Array(9 * 4096);
  let tcount = 0;
  let badFaces = 0;
  const corners: number[] = [];
  let used = new Uint8Array(4096);
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).trim();
    start = end + 1;
    if (line.length < 2) continue;
    const c0 = line.charCodeAt(0);
    const c1 = line.charCodeAt(1);
    if (c0 === 118 /* v */ && (c1 === 32 || c1 === 9)) {
      const parts = line.slice(2).trim().split(/\s+/);
      if (vcount * 3 + 3 > verts.length) {
        const grown = new Float64Array(verts.length * 2);
        grown.set(verts);
        verts = grown;
        const u = new Uint8Array(used.length * 2);
        u.set(used);
        used = u;
      }
      verts[vcount * 3] = Number(parts[0]);
      verts[vcount * 3 + 1] = Number(parts[1]);
      verts[vcount * 3 + 2] = Number(parts[2]);
      vcount++;
    } else if (c0 === 102 /* f */ && (c1 === 32 || c1 === 9)) {
      corners.length = 0;
      let ok = true;
      for (const token of line.slice(2).trim().split(/\s+/)) {
        const n = Number.parseInt(token, 10);
        const i = n < 0 ? vcount + n : n - 1;
        if (!Number.isFinite(n) || n === 0 || i < 0 || i >= vcount) ok = false;
        corners.push(i);
      }
      if (!ok || corners.length < 3) {
        badFaces++;
        continue;
      }
      for (let k = 1; k + 1 < corners.length; k++) {
        if (tcount * 9 + 9 > tris.length) {
          const grown = new Float32Array(tris.length * 2);
          grown.set(tris);
          tris = grown;
        }
        const ids = [corners[0], corners[k], corners[k + 1]];
        for (let j = 0; j < 3; j++) {
          const v = ids[j];
          used[v] = 1;
          tris[tcount * 9 + j * 3] = verts[v * 3];
          tris[tcount * 9 + j * 3 + 1] = verts[v * 3 + 1];
          tris[tcount * 9 + j * 3 + 2] = verts[v * 3 + 2];
        }
        tcount++;
      }
    }
  }
  if (badFaces) warnings.push(`Skipped ${badFaces.toLocaleString("en-US")} faces that point at missing vertices.`);
  if (!tcount) throw new Error("No faces were found in this OBJ.");
  let unusedVertices = 0;
  for (let v = 0; v < vcount; v++) if (!used[v]) unusedVertices++;
  const out = tris.slice(0, tcount * 9);
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) throw new Error("This OBJ has vertices with invalid coordinates.");
  }
  return { triangles: out, format: "OBJ", warnings, unusedVertices };
}

// ---------------------------------------------------------------------------
// Working mesh
// ---------------------------------------------------------------------------

type Work = {
  /** xyz per vertex (capacity may exceed vcount * 3). */
  pos: Float64Array;
  vcount: number;
  /** Three vertex ids per face. */
  idx: Uint32Array;
  /** Input triangle each face came from, -1 for faces added to fill holes. */
  origin: Int32Array;
  /** 1 when a face's winding is reversed relative to the input. */
  flip: Uint8Array;
  /** Distinct input positions the tolerance merged into a neighbour. */
  near: number;
};

const next = (h: number) => (h % 3 === 2 ? h - 2 : h + 1);
const prev = (h: number) => (h % 3 === 0 ? h + 2 : h - 1);
/** Key for an undirected edge. Vertex ids stay far below 2^26. */
const edgeKey = (u: number, v: number) => (u < v ? u * 67108864 + v : v * 67108864 + u);

function mix(a: number, b: number, c: number) {
  let h = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ b ^ (b >>> 13), 0xc2b2ae35);
  h = Math.imul(h ^ c ^ (c >>> 16), 0x27d4eb2f);
  return (h ^ (h >>> 15)) >>> 0;
}

/**
 * Weld a soup into shared vertices. Two passes: identical coordinates first
 * (a hash on the float bits, which is what almost every STL needs), then a
 * tolerance pass over the unique points: a point joins the nearest existing
 * vertex within `tol`, otherwise it becomes a vertex. A grid of 2 × tol cells
 * means only 8 cells are searched per point. Vertices end up more than `tol`
 * apart, so a finer check (edgeReport's 0.00001 mm grid) sees the same mesh.
 */
function weldSoup(tris: Float32Array, tol: number): Work {
  const faces = Math.floor(tris.length / 9);
  const corners = faces * 3;
  const bits = new Uint32Array(tris.buffer, tris.byteOffset, corners * 3);
  let size = 1024;
  while (size < corners) size <<= 1;
  const mask = size - 1;
  let table: Int32Array | null = new Int32Array(size).fill(-1);
  const first = new Uint32Array(corners);
  const cornerToUnique = new Uint32Array(corners);
  let unique = 0;
  for (let c = 0; c < corners; c++) {
    const o = c * 3;
    let bx = bits[o], by = bits[o + 1], bz = bits[o + 2];
    if (bx === 0x80000000) bx = 0; // -0 and +0 are the same point
    if (by === 0x80000000) by = 0;
    if (bz === 0x80000000) bz = 0;
    let h = mix(bx, by, bz) & mask;
    for (;;) {
      const s = table[h];
      if (s === -1) {
        table[h] = unique;
        first[unique] = c;
        cornerToUnique[c] = unique++;
        break;
      }
      const q = first[s] * 3;
      if (tris[q] === tris[o] && tris[q + 1] === tris[o + 1] && tris[q + 2] === tris[o + 2]) {
        cornerToUnique[c] = s;
        break;
      }
      h = (h + 1) & mask;
    }
  }
  table = null;

  const cell = 2 * tol;
  const inv = 1 / cell;
  const tol2 = tol * tol;
  let csize = 1024;
  while (csize < unique * 2) csize <<= 1;
  const cmask = csize - 1;
  const ckeys = new Float64Array(csize * 3);
  const chead = new Int32Array(csize).fill(-1);
  const cused = new Uint8Array(csize);
  const nextRep = new Int32Array(unique);
  const rep = new Float64Array(unique * 3);
  const uniqueToRep = new Uint32Array(unique);
  let V = 0;
  const slotOf = (cx: number, cy: number, cz: number, insert: boolean): number => {
    let h = mix(cx | 0, cy | 0, cz | 0) & cmask;
    for (;;) {
      if (!cused[h]) {
        if (!insert) return -1;
        cused[h] = 1;
        ckeys[h * 3] = cx;
        ckeys[h * 3 + 1] = cy;
        ckeys[h * 3 + 2] = cz;
        return h;
      }
      if (ckeys[h * 3] === cx && ckeys[h * 3 + 1] === cy && ckeys[h * 3 + 2] === cz) return h;
      h = (h + 1) & cmask;
    }
  };
  for (let u = 0; u < unique; u++) {
    const q = first[u] * 3;
    const x = tris[q], y = tris[q + 1], z = tris[q + 2];
    const x0 = Math.floor((x - tol) * inv), x1 = Math.floor((x + tol) * inv);
    const y0 = Math.floor((y - tol) * inv), y1 = Math.floor((y + tol) * inv);
    const z0 = Math.floor((z - tol) * inv), z1 = Math.floor((z + tol) * inv);
    let best = -1;
    let bestD = tol2;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cz = z0; cz <= z1; cz++) {
          const slot = slotOf(cx, cy, cz, false);
          if (slot < 0) continue;
          for (let r = chead[slot]; r !== -1; r = nextRep[r]) {
            const dx = rep[r * 3] - x, dy = rep[r * 3 + 1] - y, dz = rep[r * 3 + 2] - z;
            const d = dx * dx + dy * dy + dz * dz;
            if (d <= bestD) {
              bestD = d;
              best = r;
            }
          }
        }
      }
    }
    if (best >= 0) {
      uniqueToRep[u] = best;
      continue;
    }
    const r = V++;
    rep[r * 3] = x;
    rep[r * 3 + 1] = y;
    rep[r * 3 + 2] = z;
    const slot = slotOf(Math.floor(x * inv), Math.floor(y * inv), Math.floor(z * inv), true);
    nextRep[r] = chead[slot];
    chead[slot] = r;
    uniqueToRep[u] = r;
  }

  const idx = new Uint32Array(corners);
  for (let c = 0; c < corners; c++) idx[c] = uniqueToRep[cornerToUnique[c]];
  const origin = new Int32Array(faces);
  for (let f = 0; f < faces; f++) origin[f] = f;
  return { pos: rep.slice(0, V * 3), vcount: V, idx, origin, flip: new Uint8Array(faces), near: unique - V };
}

/** Keep the faces flagged in `keep`. Returns how many were dropped. */
function compact(w: Work, keep: Uint8Array): number {
  const F = w.idx.length / 3;
  let n = 0;
  for (let f = 0; f < F; f++) if (keep[f]) n++;
  if (n === F) return 0;
  const idx = new Uint32Array(n * 3);
  const origin = new Int32Array(n);
  const flip = new Uint8Array(n);
  let o = 0;
  for (let f = 0; f < F; f++) {
    if (!keep[f]) continue;
    idx[o * 3] = w.idx[f * 3];
    idx[o * 3 + 1] = w.idx[f * 3 + 1];
    idx[o * 3 + 2] = w.idx[f * 3 + 2];
    origin[o] = w.origin[f];
    flip[o] = w.flip[f];
    o++;
  }
  w.idx = idx;
  w.origin = origin;
  w.flip = flip;
  return F - n;
}

function appendFaces(w: Work, faces: number[]) {
  if (!faces.length) return;
  const F = w.idx.length / 3;
  const add = faces.length / 3;
  const idx = new Uint32Array((F + add) * 3);
  idx.set(w.idx);
  idx.set(faces, F * 3);
  const origin = new Int32Array(F + add).fill(-1);
  origin.set(w.origin);
  const flip = new Uint8Array(F + add);
  flip.set(w.flip);
  w.idx = idx;
  w.origin = origin;
  w.flip = flip;
}

function addVertex(w: Work, x: number, y: number, z: number): number {
  if (w.vcount * 3 + 3 > w.pos.length) {
    const grown = new Float64Array(Math.max(64, Math.ceil(w.pos.length * 1.5)));
    grown.set(w.pos);
    w.pos = grown;
  }
  const v = w.vcount++;
  w.pos[v * 3] = x;
  w.pos[v * 3 + 1] = y;
  w.pos[v * 3 + 2] = z;
  return v;
}

function flipFace(w: Work, f: number) {
  const t = w.idx[f * 3 + 1];
  w.idx[f * 3 + 1] = w.idx[f * 3 + 2];
  w.idx[f * 3 + 2] = t;
  w.flip[f] ^= 1;
}

function toSoup(w: Work): Float32Array {
  const F = w.idx.length / 3;
  const out = new Float32Array(F * 9);
  for (let c = 0; c < F * 3; c++) {
    const v = w.idx[c] * 3;
    out[c * 3] = w.pos[v];
    out[c * 3 + 1] = w.pos[v + 1];
    out[c * 3 + 2] = w.pos[v + 2];
  }
  return out;
}

/** Drop triangles with two corners on the same vertex (zero area by construction). */
function removeRepeated(w: Work): number {
  const F = w.idx.length / 3;
  const keep = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    const a = w.idx[f * 3], b = w.idx[f * 3 + 1], c = w.idx[f * 3 + 2];
    keep[f] = a !== b && b !== c && a !== c ? 1 : 0;
  }
  return compact(w, keep);
}

// ---------------------------------------------------------------------------
// Topology: half-edges sorted by (from, to)
// ---------------------------------------------------------------------------

type Topology = {
  outStart: Uint32Array;
  /** Half-edge ids grouped by origin vertex, ordered by destination. */
  outList: Uint32Array;
  heTo: Uint32Array;
  /** The other half-edge of an edge two faces share, -1 on an open edge, -2 on a non-manifold edge. */
  mate: Int32Array;
  open: number;
  nonManifold: number;
  inconsistent: number;
};

/**
 * Half-edge h of face f = floor(h / 3) runs from idx[h] to idx[next(h)]. Two
 * stable counting sorts (by destination, then by origin) list each vertex's
 * outgoing half-edges together, ordered by destination. Every query is then a
 * binary search, with no hash map, which keeps 2 million triangles fast.
 */
function buildTopology(w: Work): Topology {
  const idx = w.idx;
  const V = w.vcount;
  const H = idx.length;
  const heTo = new Uint32Array(H);
  for (let h = 0; h < H; h += 3) {
    heTo[h] = idx[h + 1];
    heTo[h + 1] = idx[h + 2];
    heTo[h + 2] = idx[h];
  }
  const count = new Uint32Array(V + 1);
  for (let h = 0; h < H; h++) count[heTo[h] + 1]++;
  for (let v = 0; v < V; v++) count[v + 1] += count[v];
  const byTo = new Uint32Array(H);
  for (let h = 0; h < H; h++) byTo[count[heTo[h]]++] = h;
  const outStart = new Uint32Array(V + 1);
  for (let h = 0; h < H; h++) outStart[idx[h] + 1]++;
  for (let v = 0; v < V; v++) outStart[v + 1] += outStart[v];
  const fill = outStart.slice(0, V);
  const outList = new Uint32Array(H);
  for (let i = 0; i < H; i++) {
    const h = byTo[i];
    outList[fill[idx[h]]++] = h;
  }

  const mate = new Int32Array(H);
  let open = 0, nonManifold = 0, inconsistent = 0;
  for (let u = 0; u < V; u++) {
    const e = outStart[u + 1];
    let i = outStart[u];
    while (i < e) {
      const v = heTo[outList[i]];
      let j = i + 1;
      while (j < e && heTo[outList[j]] === v) j++;
      const same = j - i;
      let lo = outStart[v], hi = outStart[v + 1];
      const end = hi;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (heTo[outList[mid]] < u) lo = mid + 1;
        else hi = mid;
      }
      let oe = lo;
      while (oe < end && heTo[outList[oe]] === u) oe++;
      const opp = oe - lo;
      const total = same + opp;
      for (let k = i; k < j; k++) {
        const h = outList[k];
        if (total === 1) mate[h] = -1;
        else if (total === 2) mate[h] = opp === 1 ? outList[lo] : outList[k === i ? i + 1 : i];
        else mate[h] = -2;
      }
      if (u < v || opp === 0) {
        if (total === 1) open++;
        else if (total > 2) nonManifold++;
        else if (same === 2) inconsistent++;
      }
      i = j;
    }
  }
  return { outStart, outList, heTo, mate, open, nonManifold, inconsistent };
}

let runStart = 0;
/** Number of half-edges u→v; their positions in outList start at `runStart`. */
function runLength(t: Topology, u: number, v: number): number {
  const end = t.outStart[u + 1];
  let lo = t.outStart[u], hi = end;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t.heTo[t.outList[mid]] < v) lo = mid + 1;
    else hi = mid;
  }
  runStart = lo;
  let k = lo;
  while (k < end && t.heTo[t.outList[k]] === v) k++;
  return k - lo;
}

function hasEdge(t: Topology, u: number, v: number): boolean {
  if (u >= t.outStart.length - 1 || v >= t.outStart.length - 1) return false;
  return runLength(t, u, v) > 0 || runLength(t, v, u) > 0;
}

/** Faces connected through edges shared by exactly two faces. */
function components(w: Work, t: Topology) {
  const F = w.idx.length / 3;
  const compOf = new Int32Array(F).fill(-1);
  const order = new Int32Array(F);
  const starts: number[] = [];
  let tail = 0;
  for (let seed = 0; seed < F; seed++) {
    if (compOf[seed] >= 0) continue;
    const c = starts.length;
    starts.push(tail);
    compOf[seed] = c;
    order[tail++] = seed;
    for (let head = starts[c]; head < tail; head++) {
      const f = order[head];
      for (let k = 0; k < 3; k++) {
        const m = t.mate[f * 3 + k];
        if (m < 0) continue;
        const g = (m / 3) | 0;
        if (compOf[g] < 0) {
          compOf[g] = c;
          order[tail++] = g;
        }
      }
    }
  }
  starts.push(F);
  return { compOf, order, start: Int32Array.from(starts), count: starts.length - 1 };
}

// ---------------------------------------------------------------------------
// Step 3: slivers and duplicates
// ---------------------------------------------------------------------------

/**
 * A sliver is a triangle whose third corner lies within `tol` of its longest
 * edge: zero area for any practical purpose. Returns the longest edge (0, 1, 2
 * for a→b, b→c, c→a) or -1.
 */
function sliverEdge(w: Work, f: number, tol: number): number {
  const p = w.pos;
  const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, c = w.idx[f * 3 + 2] * 3;
  const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
  const bcx = p[c] - p[b], bcy = p[c + 1] - p[b + 1], bcz = p[c + 2] - p[b + 2];
  const cax = p[a] - p[c], cay = p[a + 1] - p[c + 1], caz = p[a + 2] - p[c + 2];
  const l0 = abx * abx + aby * aby + abz * abz;
  const l1 = bcx * bcx + bcy * bcy + bcz * bcz;
  const l2 = cax * cax + cay * cay + caz * caz;
  const nx = aby * -caz - abz * -cay, ny = abz * -cax - abx * -caz, nz = abx * -cay - aby * -cax;
  const area2 = Math.sqrt(nx * nx + ny * ny + nz * nz);
  const longest = l0 >= l1 && l0 >= l2 ? 0 : l1 >= l2 ? 1 : 2;
  const L = Math.sqrt(longest === 0 ? l0 : longest === 1 ? l1 : l2);
  if (!(L > 0)) return longest;
  return area2 / L < tol ? longest : -1;
}

function countSlivers(w: Work, tol: number): number {
  const F = w.idx.length / 3;
  let n = 0;
  for (let f = 0; f < F; f++) if (sliverEdge(w, f, tol) >= 0) n++;
  return n;
}

/**
 * Slivers inside a surface are removed by flipping their longest edge with the
 * neighbour across it: the corner that lies on that edge becomes a proper
 * vertex of two new triangles and the surface keeps its shape. A sliver whose
 * longest edge is open, or that sits loose on an edge with an open side, is
 * simply dropped. Anything else is left in place and reported.
 */
function fixSlivers(w: Work, tol: number) {
  let flipped = 0, removed = 0, left = 0;
  for (let round = 0; round < 4; round++) {
    const F = w.idx.length / 3;
    const slivers: number[] = [];
    for (let f = 0; f < F; f++) if (sliverEdge(w, f, tol) >= 0) slivers.push(f);
    left = slivers.length;
    if (!slivers.length) break;
    const t = buildTopology(w);
    const locked = new Uint8Array(F);
    const keep = new Uint8Array(F).fill(1);
    const added = new Set<number>();
    let progress = 0;
    left = 0;
    for (const f of slivers) {
      const k = sliverEdge(w, f, tol);
      if (k < 0) continue;
      if (locked[f]) {
        left++;
        continue;
      }
      const h = f * 3 + k;
      const a = w.idx[h], b = w.idx[next(h)], c = w.idx[prev(h)];
      const m = t.mate[h];
      if (m >= 0 && w.idx[m] === b) {
        const g = (m / 3) | 0;
        const d = w.idx[prev(m)];
        if (locked[g] || d === c || hasEdge(t, c, d) || added.has(edgeKey(c, d))) {
          left++;
          continue;
        }
        // Quad b→c→a→d: replace diagonal a-b with c-d, keeping the winding.
        w.idx[f * 3] = c;
        w.idx[f * 3 + 1] = a;
        w.idx[f * 3 + 2] = d;
        w.idx[g * 3] = d;
        w.idx[g * 3 + 1] = b;
        w.idx[g * 3 + 2] = c;
        locked[f] = locked[g] = 1;
        added.add(edgeKey(c, d));
        flipped++;
        progress++;
      } else if (m === -1 || (m === -2 && (t.mate[next(h)] === -1 || t.mate[prev(h)] === -1))) {
        keep[f] = 0;
        locked[f] = 1;
        removed++;
        progress++;
      } else left++;
    }
    compact(w, keep);
    if (!progress) break;
  }
  return { flipped, removed, left };
}

/**
 * Triangles on the same three vertices. Copies with the same winding are
 * dropped. A pair with opposite windings is either a flipped copy (drop one)
 * or the wall between two parts that touch face to face (drop both, which
 * merges the parts): whichever leaves the three edges closer to two faces each.
 */
function removeDuplicates(w: Work, t: Topology, apply: boolean) {
  const F = w.idx.length / 3;
  const keep = new Uint8Array(F).fill(1);
  let copies = 0, walls = 0;
  const same: number[] = [];
  const opp: number[] = [];
  const group: number[] = [];
  /** Half-edges u→v on faces still kept, outside the current group. */
  const count = (u: number, v: number) => {
    const n = runLength(t, u, v);
    const s = runStart;
    let c = 0;
    for (let i = s; i < s + n; i++) {
      const g = (t.outList[i] / 3) | 0;
      if (keep[g] && !group.includes(g)) c++;
    }
    return c;
  };
  for (let f = 0; f < F; f++) {
    const a = w.idx[f * 3], b = w.idx[f * 3 + 1], c = w.idx[f * 3 + 2];
    same.length = 0;
    opp.length = 0;
    let leader = true;
    let n = runLength(t, a, b);
    let s = runStart;
    for (let i = s; i < s + n && leader; i++) {
      const k = t.outList[i];
      const g = (k / 3) | 0;
      if (g === f || w.idx[prev(k)] !== c) continue;
      if (g < f) leader = false;
      else same.push(g);
    }
    if (!leader) continue;
    n = runLength(t, b, a);
    s = runStart;
    for (let i = s; i < s + n && leader; i++) {
      const k = t.outList[i];
      const g = (k / 3) | 0;
      if (w.idx[prev(k)] !== c) continue;
      if (g < f) leader = false;
      else opp.push(g);
    }
    if (!leader || (!same.length && !opp.length)) continue;
    for (const g of same) keep[g] = 0;
    copies += same.length;
    if (!opp.length) continue;
    for (let i = 1; i < opp.length; i++) keep[opp[i]] = 0;
    copies += opp.length - 1;
    group.length = 0;
    group.push(f, ...same, ...opp);
    // Neighbours that agree with f's winding run its edges backwards.
    const agree = [count(b, a), count(c, b), count(a, c)];
    const disagree = [count(a, b), count(b, c), count(c, a)];
    let both = 0, one = 0;
    for (let k = 0; k < 3; k++) {
      const others = agree[k] + disagree[k];
      both += Math.abs(others - 2);
      one += Math.abs(others - 1);
    }
    if (both < one) {
      keep[f] = 0;
      keep[opp[0]] = 0;
      walls++;
    } else {
      if (disagree[0] + disagree[1] + disagree[2] > agree[0] + agree[1] + agree[2]) keep[f] = 0;
      else keep[opp[0]] = 0;
      copies++;
    }
    group.length = 0;
  }
  if (apply) compact(w, keep);
  return { copies, walls };
}

/**
 * Loose flaps: a patch of faces that is open (it has edges of its own that
 * nothing else uses) and hangs on edges where exactly three faces meet. Taking
 * it away leaves those edges with two faces each. Only patches smaller than
 * the surfaces they hang on are removed, so the model itself is never the one
 * that goes.
 */
function removeFlaps(w: Work, t: Topology) {
  const F = w.idx.length / 3;
  const { compOf, order, start, count } = components(w, t);
  const size = new Int32Array(count);
  const isOpen = new Uint8Array(count);
  const hasNm = new Uint8Array(count);
  for (let f = 0; f < F; f++) {
    const c = compOf[f];
    size[c]++;
    for (let k = 0; k < 3; k++) {
      const m = t.mate[f * 3 + k];
      if (m === -1) isOpen[c] = 1;
      else if (m === -2) hasNm[c] = 1;
    }
  }
  const candidates: number[] = [];
  for (let c = 0; c < count; c++) if (isOpen[c] && hasNm[c]) candidates.push(c);
  candidates.sort((x, y) => size[x] - size[y]);
  const keep = new Uint8Array(F).fill(1);
  let pieces = 0, faces = 0;
  for (const c of candidates) {
    let ok = true;
    for (let i = start[c]; i < start[c + 1] && ok; i++) {
      const f = order[i];
      for (let k = 0; k < 3 && ok; k++) {
        const h = f * 3 + k;
        if (t.mate[h] !== -2) continue;
        const u = w.idx[h], v = w.idx[next(h)];
        let others = 0;
        for (const [x, y] of [[u, v], [v, u]]) {
          const n = runLength(t, x, y);
          const s = runStart;
          for (let j = s; j < s + n; j++) {
            const g = (t.outList[j] / 3) | 0;
            if (!keep[g] || compOf[g] === c) continue;
            others++;
            if (size[compOf[g]] <= size[c]) ok = false;
          }
        }
        if (others !== 2) ok = false;
      }
    }
    if (!ok) continue;
    for (let i = start[c]; i < start[c + 1]; i++) keep[order[i]] = 0;
    pieces++;
    faces += size[c];
  }
  compact(w, keep);
  return { pieces, faces };
}

/**
 * T-junctions: a vertex that sits on another face's open edge, the seam left
 * when two patches were tessellated differently (common in CAD exports). The
 * face that owns the long edge is split into a fan at every vertex on that
 * edge, so both sides of the seam share vertices and it closes without
 * moving anything. One edge per face per round; a few rounds cover the rest.
 */
function stitchTJunctions(w: Work, tol: number) {
  let vertices = 0, faces = 0;
  for (let round = 0; round < 4; round++) {
    const t = buildTopology(w);
    if (!t.open) break;
    const H = w.idx.length;
    const p = w.pos;
    const open: number[] = [];
    let total = 0;
    for (let h = 0; h < H; h++) {
      if (t.mate[h] !== -1) continue;
      open.push(h);
      const a = w.idx[h] * 3, b = w.idx[next(h)] * 3;
      total += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    }
    const cell = Math.max(10 * tol, total / open.length);
    const inv = 1 / cell;
    const cellKey = (x: number, y: number, z: number) => mix(x | 0, y | 0, z | 0);
    const grid = new Map<number, number[]>();
    const seen = new Int32Array(w.vcount).fill(-1);
    for (const h of open) {
      for (const v of [w.idx[h], w.idx[next(h)]]) {
        if (seen[v] === -2) continue;
        seen[v] = -2;
        const k = cellKey(Math.floor(p[v * 3] * inv), Math.floor(p[v * 3 + 1] * inv), Math.floor(p[v * 3 + 2] * inv));
        const list = grid.get(k);
        if (list) list.push(v);
        else grid.set(k, [v]);
      }
    }
    seen.fill(-1);
    const splits = new Map<number, Array<[number, number]>>(); // half-edge -> [s, vertex]
    const best = new Map<number, [number, number, number]>(); // vertex -> [distance, half-edge, s]
    const tol2 = tol * tol;
    for (const h of open) {
      const u = w.idx[h], v = w.idx[next(h)];
      const ux = p[u * 3], uy = p[u * 3 + 1], uz = p[u * 3 + 2];
      const dx = p[v * 3] - ux, dy = p[v * 3 + 1] - uy, dz = p[v * 3 + 2] - uz;
      const len2 = dx * dx + dy * dy + dz * dz;
      if (!(len2 > 4 * tol2)) continue;
      const steps = Math.ceil(Math.sqrt(len2) / cell);
      for (let s = 0; s <= steps; s++) {
        const f = s / steps;
        const cx = Math.floor((ux + dx * f) * inv), cy = Math.floor((uy + dy * f) * inv), cz = Math.floor((uz + dz * f) * inv);
        for (let ox = -1; ox <= 1; ox++)
          for (let oy = -1; oy <= 1; oy++)
            for (let oz = -1; oz <= 1; oz++) {
              const list = grid.get(cellKey(cx + ox, cy + oy, cz + oz));
              if (!list) continue;
              for (const m of list) {
                if (m === u || m === v || seen[m] === h) continue;
                seen[m] = h;
                const mx = p[m * 3] - ux, my = p[m * 3 + 1] - uy, mz = p[m * 3 + 2] - uz;
                const at = (mx * dx + my * dy + mz * dz) / len2;
                if (at <= 0 || at >= 1) continue;
                const ex = mx - dx * at, ey = my - dy * at, ez = mz - dz * at;
                const d2 = ex * ex + ey * ey + ez * ez;
                if (d2 > tol2 || at * at * len2 <= tol2 || (1 - at) * (1 - at) * len2 <= tol2) continue;
                const prior = best.get(m);
                if (!prior || d2 < prior[0]) best.set(m, [d2, h, at]);
              }
            }
      }
    }
    for (const [m, [, h, at]] of best) {
      const list = splits.get(h);
      if (list) list.push([at, m]);
      else splits.set(h, [[at, m]]);
    }
    if (!splits.size) break;
    const F = w.idx.length / 3;
    const keep = new Uint8Array(F).fill(1);
    const added: number[] = [];
    // Every piece of a split face keeps the face's input origin and winding flag.
    const origins: number[] = [];
    const flips: number[] = [];
    const newEdges = new Set<number>();
    for (const [h, list] of splits) {
      const f = (h / 3) | 0;
      if (!keep[f]) continue;
      list.sort((a, b) => a[0] - b[0]);
      const u = w.idx[h], v = w.idx[next(h)], x = w.idx[prev(h)];
      if (list.some(([, m]) => m === x || hasEdge(t, m, x) || newEdges.has(edgeKey(m, x)))) continue;
      keep[f] = 0;
      const chain = [u, ...list.map((e) => e[1]), v];
      for (let i = 0; i + 1 < chain.length; i++) {
        added.push(chain[i], chain[i + 1], x);
        origins.push(w.origin[f]);
        flips.push(w.flip[f]);
      }
      for (const [, m] of list) newEdges.add(edgeKey(m, x));
      vertices += list.length;
      faces++;
    }
    if (!added.length) break;
    compact(w, keep);
    const base = w.idx.length / 3;
    appendFaces(w, added);
    for (let i = 0; i < origins.length; i++) {
      w.origin[base + i] = origins[i];
      w.flip[base + i] = flips[i];
    }
  }
  return { vertices, faces };
}

// ---------------------------------------------------------------------------
// Step 5: consistent orientation
// ---------------------------------------------------------------------------

/**
 * Breadth-first over edges shared by exactly two faces: a neighbour that runs
 * the shared edge in the same direction as the current face gets flipped. Per
 * shell, the side with fewer faces is the one that flips. Edges that still
 * disagree afterwards mean the surface cannot be oriented (a Möbius-like twist
 * or faces folded through each other); they are counted, not forced.
 */
function orientConsistently(w: Work, t: Topology) {
  const F = w.idx.length / 3;
  const seen = new Uint8Array(F);
  const flipL = new Uint8Array(F);
  const queue = new Int32Array(F);
  let conflicts = 0;
  let flipped = 0;
  let tail = 0;
  for (let seed = 0; seed < F; seed++) {
    if (seen[seed]) continue;
    const head0 = tail;
    seen[seed] = 1;
    queue[tail++] = seed;
    for (let head = head0; head < tail; head++) {
      const f = queue[head];
      for (let k = 0; k < 3; k++) {
        const h = f * 3 + k;
        const m = t.mate[h];
        if (m < 0) continue;
        const g = (m / 3) | 0;
        const want = flipL[f] ^ (w.idx[m] === w.idx[h] ? 1 : 0);
        if (!seen[g]) {
          seen[g] = 1;
          flipL[g] = want;
          queue[tail++] = g;
        } else if (flipL[g] !== want) conflicts++;
      }
    }
    let ones = 0;
    for (let i = head0; i < tail; i++) ones += flipL[queue[i]];
    if (ones * 2 > tail - head0) for (let i = head0; i < tail; i++) flipL[queue[i]] ^= 1;
  }
  for (let f = 0; f < F; f++) {
    if (!flipL[f]) continue;
    flipFace(w, f);
    flipped++;
  }
  return { flipped, conflicts: conflicts / 2 };
}

// ---------------------------------------------------------------------------
// Step 6: holes
// ---------------------------------------------------------------------------

type Loops = { loops: number[][]; firstFace: number[]; openChains: number };

/**
 * Chain open half-edges into loops. From the end vertex of an open half-edge,
 * walk around that vertex through the faces (across shared edges) until the
 * next open half-edge: that is the one the hole continues with, even where two
 * holes touch at a vertex. A loop that visits a vertex twice is split there.
 */
function extractLoops(w: Work, t: Topology): Loops {
  const idx = w.idx;
  const H = idx.length;
  const used = new Uint8Array(H);
  const loops: number[][] = [];
  const firstFace: number[] = [];
  let openChains = 0;
  const nextOpen = (h: number): number => {
    const b = idx[next(h)];
    let e = next(h);
    const limit = t.outStart[b + 1] - t.outStart[b] + 2;
    for (let guard = 0; guard < limit; guard++) {
      const m = t.mate[e];
      if (m === -1) return e;
      if (m === -2 || idx[m] === idx[e]) break;
      e = next(m);
    }
    for (let i = t.outStart[b]; i < t.outStart[b + 1]; i++) {
      const k = t.outList[i];
      if (t.mate[k] === -1 && !used[k]) return k;
    }
    return -1;
  };
  const chain: number[] = [];
  for (let s = 0; s < H; s++) {
    if (t.mate[s] !== -1 || used[s]) continue;
    chain.length = 0;
    chain.push(s);
    used[s] = 1;
    let cur = s;
    let closed = false;
    for (let steps = 0; steps < H; steps++) {
      const nx = nextOpen(cur);
      if (nx === s) {
        closed = true;
        break;
      }
      if (nx < 0 || used[nx]) break;
      used[nx] = 1;
      chain.push(nx);
      cur = nx;
    }
    if (!closed) {
      openChains++;
      continue;
    }
    const stack: number[] = [];
    const at = new Map<number, number>();
    for (const he of chain) {
      const v = idx[he];
      const p = at.get(v);
      if (p !== undefined) {
        const sub = stack.splice(p);
        for (const x of sub) at.delete(x);
        if (sub.length >= 3) {
          loops.push(sub);
          firstFace.push((s / 3) | 0);
        }
      }
      at.set(v, stack.length);
      stack.push(v);
    }
    if (stack.length >= 3) {
      loops.push(stack);
      firstFace.push((s / 3) | 0);
    }
  }
  return { loops, firstFace, openChains };
}

function segmentsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number, eps: number): boolean {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
  const on = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.min(px, qx) - 1e-12 <= rx && rx <= Math.max(px, qx) + 1e-12 && Math.min(py, qy) - 1e-12 <= ry && ry <= Math.max(py, qy) + 1e-12;
  if (Math.abs(d1) <= eps && on(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d2) <= eps && on(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(d3) <= eps && on(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d4) <= eps && on(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/** True when no two non-adjacent edges of the closed polygon touch. Uses a grid above 64 points. */
function isSimple(xs: Float64Array, ys: Float64Array, eps: number): boolean {
  const n = xs.length;
  const test = (i: number, j: number) => {
    if (i === j || (i + 1) % n === j || (j + 1) % n === i) return false;
    const i2 = (i + 1) % n, j2 = (j + 1) % n;
    return segmentsCross(xs[i], ys[i], xs[i2], ys[i2], xs[j], ys[j], xs[j2], ys[j2], eps);
  };
  if (n <= 64) {
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) if (test(i, j)) return false;
    return true;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const g = Math.max(1, Math.min(512, Math.ceil(Math.sqrt(n))));
  const sx = (maxX - minX) / g || 1, sy = (maxY - minY) / g || 1;
  const cellsOf = (i: number) => {
    const i2 = (i + 1) % n;
    const x0 = Math.min(g - 1, Math.max(0, Math.floor((Math.min(xs[i], xs[i2]) - minX) / sx)));
    const x1 = Math.min(g - 1, Math.max(0, Math.floor((Math.max(xs[i], xs[i2]) - minX) / sx)));
    const y0 = Math.min(g - 1, Math.max(0, Math.floor((Math.min(ys[i], ys[i2]) - minY) / sy)));
    const y1 = Math.min(g - 1, Math.max(0, Math.floor((Math.max(ys[i], ys[i2]) - minY) / sy)));
    return [x0, x1, y0, y1];
  };
  const counts = new Uint32Array(g * g + 1);
  for (let i = 0; i < n; i++) {
    const [x0, x1, y0, y1] = cellsOf(i);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) counts[y * g + x + 1]++;
  }
  for (let c = 0; c < g * g; c++) counts[c + 1] += counts[c];
  const fill = counts.slice(0, g * g);
  const items = new Uint32Array(counts[g * g]);
  for (let i = 0; i < n; i++) {
    const [x0, x1, y0, y1] = cellsOf(i);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) items[fill[y * g + x]++] = i;
  }
  for (let c = 0; c < g * g; c++) {
    for (let p = counts[c]; p < counts[c + 1]; p++) {
      for (let q = p + 1; q < counts[c + 1]; q++) if (test(items[p], items[q])) return false;
    }
  }
  return true;
}

type Projection = { xs: Float64Array; ys: Float64Array; eps: number };

/**
 * A loop flattened onto its best-fit plane (the Newell normal), turning
 * counter-clockwise. Null when the loop has no area on that plane.
 */
function projectLoop(ids: number[], pos: Float64Array): Projection | null {
  const n = ids.length;
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < n; i++) {
    const a = ids[i] * 3, b = ids[(i + 1) % n] * 3;
    nx += (pos[a + 1] - pos[b + 1]) * (pos[a + 2] + pos[b + 2]);
    ny += (pos[a + 2] - pos[b + 2]) * (pos[a] + pos[b]);
    nz += (pos[a] - pos[b]) * (pos[a + 1] + pos[b + 1]);
  }
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 0)) return null;
  nx /= len;
  ny /= len;
  nz /= len;
  // U is any unit vector across the normal, W = N × U, so U × W = N and a loop
  // that turns counter-clockwise around N stays counter-clockwise in (U, W).
  let ux = 0, uy = 0, uz = 0;
  if (Math.abs(nx) < 0.9) {
    ux = 1 - nx * nx;
    uy = -nx * ny;
    uz = -nx * nz;
  } else {
    ux = -ny * nx;
    uy = 1 - ny * ny;
    uz = -ny * nz;
  }
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  const o = ids[0] * 3;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = ids[i] * 3;
    const dx = pos[p] - pos[o], dy = pos[p + 1] - pos[o + 1], dz = pos[p + 2] - pos[o + 2];
    xs[i] = dx * ux + dy * uy + dz * uz;
    ys[i] = dx * wx + dy * wy + dz * wz;
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const scale = Math.hypot(maxX - minX, maxY - minY);
  if (!(scale > 0)) return null;
  const eps = 1e-12 * scale * scale;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += xs[i] * ys[j] - xs[j] * ys[i];
  }
  return area > eps ? { xs, ys, eps } : null;
}

/**
 * True when every edge of the projected loop sees the loop's centre on its
 * inner side and the loop goes round that centre exactly once: a fan from
 * the centre then covers the hole without overlaps.
 */
function starShaped({ xs, ys, eps }: Projection): boolean {
  const n = xs.length;
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    cx += xs[i];
    cy += ys[i];
  }
  cx /= n;
  cy /= n;
  let turn = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = xs[i] - cx, ay = ys[i] - cy, bx = xs[j] - cx, by = ys[j] - cy;
    const cross = ax * by - ay * bx;
    if (!(cross > eps)) return false;
    turn += Math.atan2(cross, ax * bx + ay * by);
  }
  return Math.abs(turn - 2 * Math.PI) < 1e-3;
}

/**
 * Ear clipping of a projected loop. `ids` must already be in fill order (the
 * reverse of the open edges). Every loop vertex is used: collinear points are
 * never dropped, or the edges next to them would stay open. Returns null when
 * the projection folds over itself or no ear can be found.
 */
function earClip(ids: number[], proj: Projection, blocked: (u: number, v: number) => boolean): number[] | null {
  const n = ids.length;
  const { xs, ys, eps } = proj;
  if (!isSimple(xs, ys, eps)) return null;
  const pv = new Int32Array(n), nv = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    pv[i] = (i + n - 1) % n;
    nv[i] = (i + 1) % n;
  }
  const turn = (i: number) => {
    const p = pv[i], q = nv[i];
    return (xs[i] - xs[p]) * (ys[q] - ys[i]) - (ys[i] - ys[p]) * (xs[q] - xs[i]);
  };
  // Only a reflex (or flat) vertex can sit inside an ear, and clipping ears
  // only ever makes vertices more convex, so the list of reflex vertices
  // shrinks as we go. A convex hole is then clipped in linear time.
  const reflexList: number[] = [];
  const slot = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (turn(i) > eps) continue;
    slot[i] = reflexList.length;
    reflexList.push(i);
  }
  const dropReflex = (i: number) => {
    const k = slot[i];
    if (k < 0) return;
    const last = reflexList.pop()!;
    if (last !== i) {
      reflexList[k] = last;
      slot[last] = k;
    }
    slot[i] = -1;
  };
  const orient = (a: number, b: number, c: number) => (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);
  const isEar = (i: number, relax: number) => {
    const p = pv[i], q = nv[i];
    const c = turn(i);
    if (relax < 2 ? c <= eps : c < -eps) return false;
    if (relax < 1 && blocked(ids[p], ids[q])) return false;
    for (const j of reflexList) {
      if (j === p || j === i || j === q) continue;
      if (orient(p, i, j) >= -eps && orient(i, q, j) >= -eps && orient(q, p, j) >= -eps) return false;
    }
    return true;
  };
  const out: number[] = [];
  let remaining = n;
  let i = 0;
  let misses = 0;
  let relax = 0;
  while (remaining > 3) {
    if (isEar(i, relax)) {
      const p = pv[i], q = nv[i];
      out.push(ids[p], ids[i], ids[q]);
      nv[p] = q;
      pv[q] = p;
      remaining--;
      dropReflex(i);
      if (turn(p) > eps) dropReflex(p);
      if (turn(q) > eps) dropReflex(q);
      i = p;
      misses = 0;
      relax = 0;
      continue;
    }
    i = nv[i];
    if (++misses > remaining) {
      misses = 0;
      if (++relax > 2) return null;
    }
  }
  out.push(ids[pv[i]], ids[i], ids[nv[i]]);
  return out;
}

type FillStats = {
  found: number;
  filled: number;
  skipped: number;
  flat: number;
  largestFilled: number;
  largestSkipped: number;
  added: number;
  /** Large holes shaped like a star around their centre, closed with a fan from it. */
  centred: number;
  /** Holes whose outline folds over itself on any plane, closed with a fan as a fallback. */
  fans: number;
  openChains: number;
};

/**
 * Close every boundary loop up to `maxEdges` edges. New faces run each open
 * edge backwards, so they continue the orientation of the faces around the
 * hole. A loop that is the only outline of a flat patch is left alone: closing
 * it would only glue a back face onto a sheet that has no volume.
 */
function fillHoles(w: Work, t: Topology, maxEdges: number): FillStats {
  const { loops, firstFace, openChains } = extractLoops(w, t);
  const stats: FillStats = { found: loops.length, filled: 0, skipped: 0, flat: 0, largestFilled: 0, largestSkipped: 0, added: 0, centred: 0, fans: 0, openChains };
  if (!loops.length) return stats;

  const comp = components(w, t);
  const openCount = new Int32Array(comp.count);
  const areaSum = new Float64Array(comp.count);
  const vec = new Float64Array(comp.count * 3);
  const F = w.idx.length / 3;
  const p = w.pos;
  for (let f = 0; f < F; f++) {
    const c = comp.compOf[f];
    for (let k = 0; k < 3; k++) if (t.mate[f * 3 + k] === -1) openCount[c]++;
    const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, d = w.idx[f * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    areaSum[c] += Math.hypot(cx, cy, cz);
    vec[c * 3] += cx;
    vec[c * 3 + 1] += cy;
    vec[c * 3 + 2] += cz;
  }

  const added = new Set<number>();
  const blocked = (u: number, v: number) => hasEdge(t, u, v) || added.has(edgeKey(u, v));
  const faces: number[] = [];
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const c = comp.compOf[firstFace[li]];
    if (openCount[c] === loop.length && Math.hypot(vec[c * 3], vec[c * 3 + 1], vec[c * 3 + 2]) >= areaSum[c] * (1 - 1e-6)) {
      stats.flat++;
      continue;
    }
    if (loop.length > maxEdges) {
      stats.skipped++;
      stats.largestSkipped = Math.max(stats.largestSkipped, loop.length);
      continue;
    }
    const ids = loop.slice().reverse();
    const fan = () => {
      let cx = 0, cy = 0, cz = 0;
      for (const v of ids) {
        cx += w.pos[v * 3];
        cy += w.pos[v * 3 + 1];
        cz += w.pos[v * 3 + 2];
      }
      const centre = addVertex(w, cx / ids.length, cy / ids.length, cz / ids.length);
      const out: number[] = [];
      for (let i = 0; i < ids.length; i++) out.push(ids[i], ids[(i + 1) % ids.length], centre);
      return out;
    };
    // Small holes: ear clipping, no new vertex. Big holes are usually caps and
    // cut planes, star-shaped around their centre: a fan from the centre gives
    // even triangles where ear clipping a fine curve would leave slivers.
    let tris: number[] | null = null;
    const proj = ids.length > 3 ? projectLoop(ids, w.pos) : null;
    if (ids.length === 3) tris = [ids[0], ids[1], ids[2]];
    else if (proj && ids.length > 24 && starShaped(proj)) {
      tris = fan();
      stats.centred++;
    } else if (proj) tris = earClip(ids, proj, blocked);
    if (!tris) {
      tris = fan();
      stats.fans++;
    }
    for (let i = 0; i < tris.length; i += 3) {
      added.add(edgeKey(tris[i], tris[i + 1]));
      added.add(edgeKey(tris[i + 1], tris[i + 2]));
      added.add(edgeKey(tris[i + 2], tris[i]));
      faces.push(tris[i], tris[i + 1], tris[i + 2]);
    }
    stats.filled++;
    stats.largestFilled = Math.max(stats.largestFilled, loop.length);
    stats.added += tris.length / 3;
  }
  appendFaces(w, faces);
  return stats;
}

// ---------------------------------------------------------------------------
// Step 7: outward, nesting, overlaps
// ---------------------------------------------------------------------------

type Shell = {
  faces: Int32Array;
  closed: boolean;
  flat: boolean;
  /** Open shells: how much of the surface is missing, 0 (closed) to 1 (a flat sheet). */
  openness: number;
  /** Signed volume, mm³: positive when the shell points outward. */
  volume: number;
  min: [number, number, number];
  max: [number, number, number];
  depth: number;
};

type ZGrid = { minX: number; minY: number; cell: number; nx: number; ny: number; start: Uint32Array; items: Uint32Array };

/** Faces of a shell bucketed by their XY footprint, for vertical ray casts. */
function buildZGrid(w: Work, s: Shell): ZGrid {
  const n = s.faces.length;
  const g = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(n))));
  const minX = s.min[0], minY = s.min[1];
  const cell = Math.max((s.max[0] - minX) / g, (s.max[1] - minY) / g) || 1;
  const nx = Math.max(1, Math.min(g, Math.ceil((s.max[0] - minX) / cell) || 1));
  const ny = Math.max(1, Math.min(g, Math.ceil((s.max[1] - minY) / cell) || 1));
  const p = w.pos;
  const range = (f: number) => {
    const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, c = w.idx[f * 3 + 2] * 3;
    const x0 = Math.min(p[a], p[b], p[c]), x1 = Math.max(p[a], p[b], p[c]);
    const y0 = Math.min(p[a + 1], p[b + 1], p[c + 1]), y1 = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    return [
      Math.min(nx - 1, Math.max(0, Math.floor((x0 - minX) / cell))),
      Math.min(nx - 1, Math.max(0, Math.floor((x1 - minX) / cell))),
      Math.min(ny - 1, Math.max(0, Math.floor((y0 - minY) / cell))),
      Math.min(ny - 1, Math.max(0, Math.floor((y1 - minY) / cell))),
    ];
  };
  const start = new Uint32Array(nx * ny + 1);
  for (let i = 0; i < n; i++) {
    const [x0, x1, y0, y1] = range(s.faces[i]);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) start[y * nx + x + 1]++;
  }
  for (let c = 0; c < nx * ny; c++) start[c + 1] += start[c];
  const fill = start.slice(0, nx * ny);
  const items = new Uint32Array(start[nx * ny]);
  for (let i = 0; i < n; i++) {
    const f = s.faces[i];
    const [x0, x1, y0, y1] = range(f);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) items[fill[y * nx + x]++] = f;
  }
  return { minX, minY, cell, nx, ny, start, items };
}

/** Even-odd test: does a ray from (x, y, z) towards +Z cross the shell an odd number of times? */
function insideShell(w: Work, grid: ZGrid, x: number, y: number, z: number): boolean {
  const cx = Math.floor((x - grid.minX) / grid.cell), cy = Math.floor((y - grid.minY) / grid.cell);
  if (cx < 0 || cy < 0 || cx >= grid.nx || cy >= grid.ny) return false;
  const c = cy * grid.nx + cx;
  const p = w.pos;
  let crossings = 0;
  for (let i = grid.start[c]; i < grid.start[c + 1]; i++) {
    const f = grid.items[i];
    const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, d = w.idx[f * 3 + 2] * 3;
    const e0 = (p[b] - p[a]) * (y - p[a + 1]) - (p[b + 1] - p[a + 1]) * (x - p[a]);
    const e1 = (p[d] - p[b]) * (y - p[b + 1]) - (p[d + 1] - p[b + 1]) * (x - p[b]);
    const e2 = (p[a] - p[d]) * (y - p[d + 1]) - (p[a + 1] - p[d + 1]) * (x - p[d]);
    if (!((e0 > 0 && e1 > 0 && e2 > 0) || (e0 < 0 && e1 < 0 && e2 < 0))) continue;
    const sum = e0 + e1 + e2;
    const zHit = (e1 * p[a + 2] + e2 * p[b + 2] + e0 * p[d + 2]) / sum;
    if (zHit > z) crossings++;
  }
  return (crossings & 1) === 1;
}

/**
 * Points on the surface of a shell: spread over its faces, each at a different
 * uneven spot inside its triangle (so symmetric meshes do not line up with
 * edges), nudged by odd fractions so vertical rays miss shared edges.
 */
function samplePoints(w: Work, s: Shell, count: number): number[] {
  const out: number[] = [];
  const n = s.faces.length;
  const diag = Math.hypot(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2]) || 1;
  const p = w.pos;
  for (let i = 0; i < count; i++) {
    const f = s.faces[Math.floor(((i + 0.5) * n) / count) % n];
    const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, c = w.idx[f * 3 + 2] * 3;
    let u = (0.13 + i * 0.6180339887) % 1, v = (0.29 + i * 0.7548776662) % 1;
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const wa = 0.02 + 0.96 * u, wb = 0.02 + 0.96 * v * (1 - u), wc = 1 - wa - wb;
    out.push(
      p[a] * wa + p[b] * wb + p[c] * wc + diag * 1.37e-7,
      p[a + 1] * wa + p[b + 1] * wb + p[c + 1] * wc + diag * 2.71e-7,
      p[a + 2] * wa + p[b + 2] * wb + p[c + 2] * wc,
    );
  }
  return out;
}

function shellsOf(w: Work, t: Topology): Shell[] {
  const comp = components(w, t);
  const shells: Shell[] = [];
  const p = w.pos;
  for (let c = 0; c < comp.count; c++) {
    const faces = comp.order.subarray(comp.start[c], comp.start[c + 1]);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let closed = true;
    for (const f of faces) {
      for (let k = 0; k < 3; k++) {
        const v = w.idx[f * 3 + k] * 3;
        for (let d = 0; d < 3; d++) {
          if (p[v + d] < min[d]) min[d] = p[v + d];
          if (p[v + d] > max[d]) max[d] = p[v + d];
        }
        const h = f * 3 + k;
        const m = t.mate[h];
        if (m === -1) closed = false;
        else if (m === -2 && closed) {
          // Closed within this shell when its own faces use the edge as often
          // in one direction as in the other.
          const u = w.idx[h], v2 = w.idx[next(h)];
          let fwd = 0, back = 0;
          let n = runLength(t, u, v2);
          let s = runStart;
          for (let j = s; j < s + n; j++) if (comp.compOf[(t.outList[j] / 3) | 0] === c) fwd++;
          n = runLength(t, v2, u);
          s = runStart;
          for (let j = s; j < s + n; j++) if (comp.compOf[(t.outList[j] / 3) | 0] === c) back++;
          if (fwd !== back) closed = false;
        }
      }
    }
    // Volume is measured from the area-weighted centre of the faces. For a
    // closed shell any origin gives the same answer; for an open one this
    // origin makes a flat patch read as zero and a nearly closed shell read
    // close to the volume it would have with its holes shut.
    let ox = 0, oy = 0, oz = 0, areaSum = 0, vx = 0, vy = 0, vz = 0;
    for (const f of faces) {
      const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, d = w.idx[f * 3 + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const wx = p[d] - p[a], wy = p[d + 1] - p[a + 1], wz = p[d + 2] - p[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const ar = Math.hypot(nx, ny, nz);
      areaSum += ar;
      vx += nx;
      vy += ny;
      vz += nz;
      ox += ((p[a] + p[b] + p[d]) / 3) * ar;
      oy += ((p[a + 1] + p[b + 1] + p[d + 1]) / 3) * ar;
      oz += ((p[a + 2] + p[b + 2] + p[d + 2]) / 3) * ar;
    }
    if (areaSum > 0) {
      ox /= areaSum;
      oy /= areaSum;
      oz /= areaSum;
    } else {
      ox = (min[0] + max[0]) / 2;
      oy = (min[1] + max[1]) / 2;
      oz = (min[2] + max[2]) / 2;
    }
    let volume = 0;
    for (const f of faces) {
      const a = w.idx[f * 3] * 3, b = w.idx[f * 3 + 1] * 3, d = w.idx[f * 3 + 2] * 3;
      const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
      const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
      const cx = p[d] - ox, cy = p[d + 1] - oy, cz = p[d + 2] - oz;
      volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    shells.push({
      faces,
      closed,
      flat: Math.abs(volume) <= 1e-9 * diag * diag * diag,
      openness: closed || !(areaSum > 0) ? 0 : Math.hypot(vx, vy, vz) / areaSum,
      volume,
      min,
      max,
      depth: 0,
    });
  }
  return shells;
}

const boxInside = (a: Shell, b: Shell, eps: number) =>
  b.min[0] <= a.min[0] + eps && b.min[1] <= a.min[1] + eps && b.min[2] <= a.min[2] + eps &&
  b.max[0] >= a.max[0] - eps && b.max[1] >= a.max[1] - eps && b.max[2] >= a.max[2] - eps;

const boxOverlap = (a: Shell, b: Shell) =>
  a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[1] <= b.max[1] && b.min[1] <= a.max[1] && a.min[2] <= b.max[2] && b.min[2] <= a.max[2];

/**
 * Nesting depth of every closed shell (how many others contain it), and pairs
 * of shells that provably overlap: a sample point of one lies inside the
 * other while they are not nested. Bounding boxes pick the candidates, vertical
 * ray casts on a grid decide. Large shell counts skip the check and say so.
 */
function nestShells(w: Work, shells: Shell[]) {
  const solid = shells.filter((s) => s.closed && !s.flat);
  let overlaps = 0;
  let checked = solid.length <= 2000;
  if (solid.length < 2 || !checked) return { overlaps, checked };
  const grids = new Map<Shell, ZGrid>();
  const grid = (s: Shell) => {
    let g = grids.get(s);
    if (!g) {
      g = buildZGrid(w, s);
      grids.set(s, g);
    }
    return g;
  };
  const sorted = solid.slice().sort((a, b) => Math.abs(b.volume) - Math.abs(a.volume));
  let budget = 400;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i];
    const eps = 1e-6 * (Math.hypot(a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]) || 1);
    for (let j = 0; j < i; j++) {
      const b = sorted[j];
      if (!boxOverlap(a, b)) continue;
      if (--budget < 0) {
        checked = false;
        break;
      }
      const pts = samplePoints(w, a, 24);
      let inside = 0;
      for (let k = 0; k < pts.length; k += 3) if (insideShell(w, grid(b), pts[k], pts[k + 1], pts[k + 2])) inside++;
      const total = pts.length / 3;
      if (boxInside(a, b, eps) && inside * 2 > total) {
        if (inside === total) a.depth++;
        else overlaps++;
      } else if (inside > 0) overlaps++;
      else {
        const back = samplePoints(w, b, 24);
        let rev = 0;
        for (let k = 0; k < back.length; k += 3) if (insideShell(w, grid(a), back[k], back[k + 1], back[k + 2])) rev++;
        if (rev > 0) overlaps++;
      }
    }
  }
  return { overlaps, checked };
}

/**
 * Point every closed shell outward, or inward when it sits inside an odd
 * number of other shells (a hollow). Open shells have no inside. One that is
 * mostly closed (its holes add up to less than half its surface) is judged by
 * its signed volume measured from the centre of its faces, which agrees with
 * the majority of its faces; more open shells and flat ones are left alone.
 */
function orientOutward(w: Work, t: Topology) {
  const shells = shellsOf(w, t);
  const nest = nestShells(w, shells);
  let shellsFlipped = 0, facesFlipped = 0;
  for (const s of shells) {
    if (s.flat || (!s.closed && s.openness >= 0.5)) continue;
    const wantPositive = !s.closed || s.depth % 2 === 0;
    if (s.volume > 0 === wantPositive) continue;
    for (const f of s.faces) flipFace(w, f);
    s.volume = -s.volume;
    shellsFlipped++;
    facesFlipped += s.faces.length;
  }
  return { shells, shellsFlipped, facesFlipped, overlaps: nest.overlaps, nestingChecked: nest.checked };
}

/** Shells, not inside another, with less than `percent` of the largest shell's volume. */
function smallShells(shells: Shell[], percent: number) {
  let largest = 0;
  for (const s of shells) largest = Math.max(largest, Math.abs(s.volume));
  return shells.filter((s) => s.depth === 0 && Math.abs(s.volume) < (largest * percent) / 100);
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export type MeshReport = {
  triangles: number;
  vertices: number;
  /** Pieces: groups of faces joined through shared edges. */
  shells: number;
  /** Boundary loops: each one is a hole. */
  holes: number;
  /** Edges used by one triangle. */
  openEdges: number;
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number;
  /** Triangles a repair turns over (inconsistent with their neighbours, or part of an inside-out shell). */
  flippedFaces: number;
  /** Triangles with two corners on one point or no area. */
  degenerate: number;
  /** Extra copies of a triangle (any winding). */
  duplicates: number;
  /** Every edge shared by exactly two triangles in opposite directions. */
  watertight: boolean;
  /** Absolute signed volume of the file as is, mm³. Exact only when watertight and outward. */
  volume: number;
  area: number;
  size: [number, number, number];
  /** Pairs of shells that provably overlap. */
  overlaps: number;
  /** Closed shells inside another shell, kept as hollows. */
  cavities: number;
  /** Shells with no volume (flat sheets). */
  flatShells: number;
  /** Edges where the faces cannot be made to agree. */
  conflicts: number;
  /** When holes look like hairline cracks: the weld tolerance that should close them, mm. */
  crackTolerance: number | null;
};

export type Overlays = {
  /** Line segments, 6 floats each, for open edges. */
  open: Float32Array;
  /** Line segments for non-manifold edges. */
  nonManifold: Float32Array;
  /** Per input triangle: 1 when the repair will turn it over. */
  flipped: Uint8Array;
  /** Centre of each hole, 3 floats each. */
  holes: Float32Array;
};

const OVERLAY_LIMIT = 300_000;

function signedVolume(tris: Float32Array) {
  let volume = 0, area = 0;
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return { volume, area };
}

function bounds(tris: Float32Array): [number, number, number] {
  if (!tris.length) return [0, 0, 0];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = tris[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/**
 * The default tolerance is meant for millimetre models. A model saved in
 * metres is a thousand times smaller, so the default shrinks with the model
 * (a hundred-thousandth of its diagonal) and never merges real detail. A
 * tolerance the user picked is used as given.
 */
function effectiveTolerance(tol: number, size: [number, number, number]): number {
  if (tol !== DEFAULT_TOLERANCE) return tol;
  const diag = Math.hypot(size[0], size[1], size[2]);
  return diag > 0 ? Math.min(tol, Math.max(diag * 1e-5, 1e-9)) : tol;
}

/**
 * Holes that look like hairline cracks: most open-edge vertices have another
 * open-edge vertex (on a different hole, or far along the same one) within
 * 0.05 mm (less on very small models). Returns the tolerance that should weld
 * them shut, or null.
 */
function crackTolerance(w: Work, loops: number[][], tol: number, size: [number, number, number]): number | null {
  const MAX = Math.min(0.05, Math.hypot(size[0], size[1], size[2]) * 2e-3);
  let total = 0;
  for (const l of loops) total += l.length;
  if (total < 3 || total > 2_000_000) return null;
  const vx = new Int32Array(total), loopOf = new Int32Array(total), at = new Int32Array(total);
  let n = 0;
  loops.forEach((l, li) =>
    l.forEach((v, i) => {
      vx[n] = v;
      loopOf[n] = li;
      at[n++] = i;
    }),
  );
  const inv = 1 / MAX;
  const cells = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let i = 0; i < n; i++) {
    const p = vx[i] * 3;
    const k = key(Math.floor(w.pos[p] * inv), Math.floor(w.pos[p + 1] * inv), Math.floor(w.pos[p + 2] * inv));
    const list = cells.get(k);
    if (list) list.push(i);
    else cells.set(k, [i]);
  }
  const gaps: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = vx[i] * 3;
    const x = w.pos[p], y = w.pos[p + 1], z = w.pos[p + 2];
    const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = cells.get(key(cx + dx, cy + dy, cz + dz));
          if (!list) continue;
          for (const j of list) {
            if (vx[j] === vx[i]) continue;
            if (loopOf[j] === loopOf[i]) {
              const len = loops[loopOf[i]].length;
              const d = Math.abs(at[j] - at[i]);
              if (Math.min(d, len - d) <= 2) continue;
            }
            const q = vx[j] * 3;
            const dist = Math.hypot(w.pos[q] - x, w.pos[q + 1] - y, w.pos[q + 2] - z);
            if (dist < best) best = dist;
          }
        }
    if (best <= MAX) gaps.push(best);
  }
  if (gaps.length < Math.max(3, n * 0.6)) return null;
  gaps.sort((a, b) => a - b);
  const p95 = gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.95))];
  const suggested = Math.min(MAX, p95 * 1.5);
  return suggested > tol ? suggested : null;
}

export type Analysis = { report: MeshReport; overlays: Overlays };

/**
 * The report a slicer would want: what is wrong with the file as it is. Open
 * and non-manifold edges are counted on the welded input; holes, flipped faces
 * and shells after degenerate and duplicate triangles are set aside, because
 * that is what the repair works on.
 */
export function analyzeMesh(tris: Float32Array, tolerance = DEFAULT_TOLERANCE): Analysis {
  const inputFaces = Math.floor(tris.length / 9);
  const { volume, area } = signedVolume(tris);
  const size = bounds(tris);
  const tol = effectiveTolerance(tolerance, size);
  const w = weldSoup(tris, tol);
  const repeated = removeRepeated(w);

  let t = buildTopology(w);
  const raw = { open: t.open, nonManifold: t.nonManifold, inconsistent: t.inconsistent };
  const segments = (want: (m: number) => boolean, once: boolean) => {
    const out: number[] = [];
    const H = w.idx.length;
    for (let h = 0; h < H && out.length < OVERLAY_LIMIT * 6; h++) {
      if (!want(t.mate[h])) continue;
      const u = w.idx[h], v = w.idx[next(h)];
      if (once) {
        // One segment per undirected edge: report it from its first half-edge.
        const n = runLength(t, u, v);
        const first = t.outList[runStart];
        const m = runLength(t, v, u);
        const firstBack = m ? t.outList[runStart] : Infinity;
        if (Math.min(n ? first : Infinity, firstBack) !== h) continue;
      }
      out.push(w.pos[u * 3], w.pos[u * 3 + 1], w.pos[u * 3 + 2], w.pos[v * 3], w.pos[v * 3 + 1], w.pos[v * 3 + 2]);
    }
    return new Float32Array(out);
  };
  const openSegments = segments((m) => m === -1, false);
  const nmSegments = segments((m) => m === -2, true);

  // Clean a private copy the way the repair will, so the counts below match
  // what the repair is going to do.
  const slivers = countSlivers(w, tol);
  if (slivers) {
    fixSlivers(w, tol);
    t = buildTopology(w);
  }
  const dup = removeDuplicates(w, t, true);
  if (dup.copies || dup.walls) t = buildTopology(w);
  const orient = orientConsistently(w, t);
  if (orient.flipped) t = buildTopology(w);
  const { loops } = extractLoops(w, t);
  const out = orientOutward(w, t);

  const flipped = new Uint8Array(inputFaces);
  let flippedFaces = 0;
  const F = w.idx.length / 3;
  for (let f = 0; f < F; f++) {
    if (!w.flip[f] || w.origin[f] < 0) continue;
    flipped[w.origin[f]] = 1;
    flippedFaces++;
  }
  const holes = new Float32Array(Math.min(loops.length, OVERLAY_LIMIT) * 3);
  for (let i = 0; i * 3 < holes.length; i++) {
    let x = 0, y = 0, z = 0;
    for (const v of loops[i]) {
      x += w.pos[v * 3];
      y += w.pos[v * 3 + 1];
      z += w.pos[v * 3 + 2];
    }
    holes[i * 3] = x / loops[i].length;
    holes[i * 3 + 1] = y / loops[i].length;
    holes[i * 3 + 2] = z / loops[i].length;
  }
  const used = new Uint8Array(w.vcount);
  for (let i = 0; i < w.idx.length; i++) used[w.idx[i]] = 1;
  let vertices = 0;
  for (let v = 0; v < w.vcount; v++) vertices += used[v];

  const report: MeshReport = {
    triangles: inputFaces,
    vertices,
    shells: out.shells.length,
    holes: loops.length,
    openEdges: raw.open,
    nonManifoldEdges: raw.nonManifold,
    flippedFaces,
    degenerate: repeated + slivers,
    duplicates: dup.copies + dup.walls * 2,
    watertight: raw.open === 0 && raw.nonManifold === 0 && raw.inconsistent === 0 && repeated === 0,
    volume: Math.abs(volume),
    area,
    size,
    overlaps: out.overlaps,
    cavities: out.shells.filter((s) => s.closed && !s.flat && s.depth % 2 === 1).length,
    flatShells: out.shells.filter((s) => s.flat).length,
    conflicts: orient.conflicts,
    crackTolerance: loops.length ? crackTolerance(w, loops, tol, size) : null,
  };
  return { report, overlays: { open: openSegments, nonManifold: nmSegments, flipped, holes } };
}

// ---------------------------------------------------------------------------
// Repair
// ---------------------------------------------------------------------------

export type RepairOptions = {
  /** mm: corners closer than this become one vertex. */
  weldTolerance: number;
  /** Fill holes with up to this many edges. Infinity fills every hole. */
  maxHoleEdges: number;
  removeSmallShells: boolean;
  /** A shell is small below this percentage of the largest shell's volume. */
  smallShellPercent: number;
};

export const DEFAULT_OPTIONS: RepairOptions = {
  weldTolerance: DEFAULT_TOLERANCE,
  maxHoleEdges: Infinity,
  removeSmallShells: false,
  smallShellPercent: 1,
};

export type RepairStats = {
  tolerance: number;
  inputTriangles: number;
  outputTriangles: number;
  corners: number;
  vertices: number;
  /** Corners that were close but not identical, joined by the tolerance. */
  nearMerged: number;
  repeated: number;
  slivers: { fixed: number; removed: number; left: number };
  duplicates: { copies: number; walls: number };
  flaps: { pieces: number; faces: number };
  nonManifoldLeft: number;
  /** T-junctions closed: vertices that sat on an open edge, faces split to take them. */
  seams: { vertices: number; faces: number };
  orientation: { flipped: number; conflicts: number };
  holes: FillStats;
  outward: { shellsFlipped: number; facesFlipped: number; cavities: number; openShells: number };
  small: { enabled: boolean; removed: number; triangles: number; found: number };
  /** Input triangles whose final winding is reversed. */
  flippedTotal: number;
  overlaps: number;
  ms: number;
};

export type RepairResult = { triangles: Float32Array; stats: RepairStats };

export function repairMesh(tris: Float32Array, options: Partial<RepairOptions> = {}, progress?: (step: string) => void): RepairResult {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const tol = effectiveTolerance(Math.max(1e-9, o.weldTolerance), bounds(tris));
  const started = Date.now();
  const inputTriangles = Math.floor(tris.length / 9);

  progress?.("Welding vertices");
  const w = weldSoup(tris, tol);
  const vertices = w.vcount;

  progress?.("Removing degenerate triangles");
  const repeated = removeRepeated(w);
  const slivers = fixSlivers(w, tol);

  progress?.("Removing duplicate triangles");
  let t = buildTopology(w);
  const duplicates = removeDuplicates(w, t, true);
  if (duplicates.copies || duplicates.walls) t = buildTopology(w);

  progress?.("Fixing non-manifold edges");
  const flaps = t.nonManifold ? removeFlaps(w, t) : { pieces: 0, faces: 0 };
  if (flaps.faces) t = buildTopology(w);
  const nonManifoldLeft = t.nonManifold;

  progress?.("Closing seams");
  const seams = t.open ? stitchTJunctions(w, tol) : { vertices: 0, faces: 0 };
  if (seams.faces) t = buildTopology(w);

  progress?.("Orienting faces");
  const orientation = orientConsistently(w, t);
  if (orientation.flipped) t = buildTopology(w);

  progress?.("Filling holes");
  const holes = fillHoles(w, t, o.maxHoleEdges);
  if (holes.filled) {
    // A hole with no area (a slit) can only be closed with a sliver: flip it
    // into the face across its long edge, like any other sliver.
    const late = fixSlivers(w, tol);
    slivers.flipped += late.flipped;
    slivers.removed += late.removed;
    slivers.left = late.left;
    t = buildTopology(w);
  }

  progress?.("Pointing shells outward");
  let out = orientOutward(w, t);
  if (out.facesFlipped) t = buildTopology(w);
  let shellsFlipped = out.shellsFlipped;
  let facesFlipped = out.facesFlipped;

  const small = { enabled: o.removeSmallShells, removed: 0, triangles: 0, found: smallShells(out.shells, o.smallShellPercent).length };
  if (o.removeSmallShells && small.found) {
    progress?.("Removing small pieces");
    const F = w.idx.length / 3;
    const keep = new Uint8Array(F).fill(1);
    for (const s of smallShells(out.shells, o.smallShellPercent)) {
      for (const f of s.faces) keep[f] = 0;
      small.removed++;
      small.triangles += s.faces.length;
    }
    compact(w, keep);
    // Removing a piece can join what it separated: orient once more.
    t = buildTopology(w);
    const again = orientConsistently(w, t);
    orientation.flipped += again.flipped;
    if (again.flipped) t = buildTopology(w);
    out = orientOutward(w, t);
    shellsFlipped += out.shellsFlipped;
    facesFlipped += out.facesFlipped;
  }
  const outward = {
    shellsFlipped,
    facesFlipped,
    cavities: out.shells.filter((s) => s.closed && !s.flat && s.depth % 2 === 1).length,
    openShells: out.shells.filter((s) => !s.closed).length,
  };

  progress?.("Writing the repaired mesh");
  let flippedTotal = 0;
  for (let f = 0; f < w.flip.length; f++) if (w.flip[f] && w.origin[f] >= 0) flippedTotal++;
  const result = toSoup(w);
  return {
    triangles: result,
    stats: {
      tolerance: tol,
      inputTriangles,
      outputTriangles: result.length / 9,
      corners: inputTriangles * 3,
      vertices,
      nearMerged: w.near,
      repeated,
      slivers: { fixed: slivers.flipped, removed: slivers.removed, left: slivers.left },
      duplicates,
      flaps,
      nonManifoldLeft,
      seams,
      orientation,
      holes,
      outward,
      small,
      flippedTotal,
      overlaps: out.overlaps,
      ms: Date.now() - started,
    },
  };
}
