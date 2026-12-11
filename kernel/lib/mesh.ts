// GENERATED from Depthue Studio (src/lib/mesh.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Geometry helpers shared by the browser tools. Pure functions, no DOM, so
 * they run the same on the main thread or in a worker.
 *
 * Coordinates are millimetres, Z up, which is what every slicer expects from
 * an STL.
 */

export type Triangles = Float32Array; // 9 floats per triangle: v1 v2 v3

/** Binary STL from a flat triangle list. Normals are computed per face. */
export function trianglesToStl(tris: Triangles, header = "Depthue binary STL"): ArrayBuffer {
  const count = Math.floor(tris.length / 9);
  const buffer = new ArrayBuffer(84 + count * 50);
  const view = new DataView(buffer);
  const bytes = new TextEncoder().encode(header.slice(0, 79));
  new Uint8Array(buffer, 0, 80).set(bytes);
  view.setUint32(80, count, true);
  let o = 84;
  for (let t = 0; t < count; t++) {
    const i = t * 9;
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    view.setFloat32(o, nx, true); view.setFloat32(o + 4, ny, true); view.setFloat32(o + 8, nz, true);
    for (let k = 0; k < 9; k++) view.setFloat32(o + 12 + k * 4, tris[i + k], true);
    view.setUint16(o + 48, 0, true);
    o += 50;
  }
  return buffer;
}

export type HeightfieldOptions = {
  /** Grid resolution of `heights` (row-major, row 0 = top of the image). */
  cols: number;
  rows: number;
  widthMm: number;
  heightMm: number;
  /** Solid thickness under the lowest point of the surface. */
  baseMm: number;
  /** Extra height added at a value of 1. */
  reliefMm: number;
};

/**
 * A watertight solid from a height grid (values 0..1): the top surface, four
 * side walls and a bottom closed as a fan from its centre. Every edge is shared
 * by exactly two triangles, so slicers accept it without repair.
 */
export function heightfieldToTriangles(heights: Float32Array, o: HeightfieldOptions): Triangles {
  const { cols, rows } = o;
  const sx = o.widthMm / (cols - 1);
  const sy = o.heightMm / (rows - 1);
  const X = (c: number) => c * sx;
  const Y = (r: number) => (rows - 1 - r) * sy; // image top = +Y
  const Z = (r: number, c: number) => o.baseMm + heights[r * cols + c] * o.reliefMm;

  const boundary = 2 * (cols - 1) + 2 * (rows - 1);
  const total = 2 * (cols - 1) * (rows - 1) + 2 * boundary + boundary;
  const out = new Float32Array(total * 9);
  let p = 0;
  const tri = (a: number[], b: number[], c: number[]) => {
    out[p++] = a[0]; out[p++] = a[1]; out[p++] = a[2];
    out[p++] = b[0]; out[p++] = b[1]; out[p++] = b[2];
    out[p++] = c[0]; out[p++] = c[1]; out[p++] = c[2];
  };

  // Top surface, counter-clockwise seen from +Z.
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = [X(c), Y(r), Z(r, c)];
      const b = [X(c + 1), Y(r), Z(r, c + 1)];
      const d = [X(c), Y(r + 1), Z(r + 1, c)];
      const e = [X(c + 1), Y(r + 1), Z(r + 1, c + 1)];
      tri(a, d, b);
      tri(b, d, e);
    }
  }

  // Boundary walk, clockwise seen from +Z (top edge left→right, right edge
  // top→bottom, bottom edge right→left, left edge bottom→top).
  const ring: Array<[number, number]> = [];
  for (let c = 0; c < cols - 1; c++) ring.push([0, c]);
  for (let r = 0; r < rows - 1; r++) ring.push([r, cols - 1]);
  for (let c = cols - 1; c > 0; c--) ring.push([rows - 1, c]);
  for (let r = rows - 1; r > 0; r--) ring.push([r, 0]);

  // Side walls: outward normals for a clockwise ring.
  for (let i = 0; i < ring.length; i++) {
    const [r1, c1] = ring[i];
    const [r2, c2] = ring[(i + 1) % ring.length];
    const t1 = [X(c1), Y(r1), Z(r1, c1)];
    const t2 = [X(c2), Y(r2), Z(r2, c2)];
    const b1 = [X(c1), Y(r1), 0];
    const b2 = [X(c2), Y(r2), 0];
    tri(t1, t2, b1);
    tri(t2, b2, b1);
  }

  // Bottom: fan from the centre, facing -Z.
  const centre = [o.widthMm / 2, o.heightMm / 2, 0];
  for (let i = 0; i < ring.length; i++) {
    const [r1, c1] = ring[i];
    const [r2, c2] = ring[(i + 1) % ring.length];
    tri([X(c1), Y(r1), 0], [X(c2), Y(r2), 0], centre);
  }

  return p === out.length ? out : out.subarray(0, p);
}

/** Resample a grayscale field to a new grid with bilinear filtering. */
export function resample(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const fy = (y / Math.max(1, dh - 1)) * (sh - 1);
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = (x / Math.max(1, dw - 1)) * (sw - 1);
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = src[y0 * sw + x0], b = src[y0 * sw + x1], c = src[y1 * sw + x0], d = src[y1 * sw + x1];
      out[y * dw + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}

/** Separable box blur, repeated for an approximate Gaussian. */
export function blur(src: Float32Array, w: number, h: number, radius: number, passes = 2): Float32Array {
  if (radius < 1) return src;
  const a = Float32Array.from(src);
  const b = new Float32Array(src.length);
  const r = Math.round(radius);
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < h; y++) {
      let acc = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) acc += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc / (2 * r + 1);
        acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc / (2 * r + 1);
        acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

/** Signed volume (mm³) and surface area (mm²) of a closed triangle soup. */
export function meshStats(positions: ArrayLike<number>, index?: ArrayLike<number> | null) {
  let volume = 0;
  let area = 0;
  const count = index ? index.length / 3 : positions.length / 9;
  const v = (i: number) => (index ? index[i] * 3 : i * 3);
  for (let t = 0; t < count; t++) {
    const a = v(t * 3), b = v(t * 3 + 1), c = v(t * 3 + 2);
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  return { volume: Math.abs(volume), area, triangles: count };
}

/**
 * Shared vertices for a triangle soup: positions that match after rounding to
 * `eps` millimetres become one vertex. Returns the unique positions and one
 * index triple per triangle. An open-addressing hash keeps it fast on meshes
 * with millions of triangles.
 */
export function weld(tris: Triangles, eps = 1e-5): { positions: Float32Array; indices: Uint32Array } {
  const count = Math.floor(tris.length / 3);
  const inv = 1 / eps;
  let size = 1;
  while (size < count * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const keys = new Float64Array(count * 3);
  const positions = new Float32Array(count * 3);
  const indices = new Uint32Array(count);
  let unique = 0;
  for (let i = 0; i < count; i++) {
    const kx = Math.round(tris[i * 3] * inv);
    const ky = Math.round(tris[i * 3 + 1] * inv);
    const kz = Math.round(tris[i * 3 + 2] * inv);
    let h = (Math.imul(kx | 0, 73856093) ^ Math.imul(ky | 0, 19349663) ^ Math.imul(kz | 0, 83492791)) & (size - 1);
    for (;;) {
      const slot = table[h];
      if (slot === -1) {
        table[h] = unique;
        keys[unique * 3] = kx;
        keys[unique * 3 + 1] = ky;
        keys[unique * 3 + 2] = kz;
        positions[unique * 3] = tris[i * 3];
        positions[unique * 3 + 1] = tris[i * 3 + 1];
        positions[unique * 3 + 2] = tris[i * 3 + 2];
        indices[i] = unique++;
        break;
      }
      if (keys[slot * 3] === kx && keys[slot * 3 + 1] === ky && keys[slot * 3 + 2] === kz) {
        indices[i] = slot;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  return { positions: positions.slice(0, unique * 3), indices };
}

export type EdgeReport = {
  triangles: number;
  vertices: number;
  /** Triangles with two corners on the same welded vertex (zero area by construction). */
  degenerate: number;
  /** Edges used by one triangle: the outline of a hole. */
  boundaryEdges: number;
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number;
  /** Edges shared by two triangles that run the same direction: one of them is flipped. */
  inconsistentEdges: number;
  /** Every edge is shared by exactly two triangles in opposite directions. */
  watertight: boolean;
};

/**
 * The watertightness check every exported mesh goes through: weld, then count
 * how each undirected edge is used. A closed, consistently oriented solid has
 * every edge used exactly twice, once in each direction.
 */
export function edgeReport(tris: Triangles, eps = 1e-5): EdgeReport {
  const { positions, indices } = weld(tris, eps);
  const vertices = positions.length / 3;
  const triangles = indices.length / 3;
  const edges = new Map<number, number>(); // key -> forward + backward * 65536
  let degenerate = 0;
  for (let t = 0; t < triangles; t++) {
    const v = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) {
      degenerate++;
      continue;
    }
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      const forward = a < b;
      const key = forward ? a * vertices + b : b * vertices + a;
      edges.set(key, (edges.get(key) ?? 0) + (forward ? 1 : 65536));
    }
  }
  let boundaryEdges = 0, nonManifoldEdges = 0, inconsistentEdges = 0;
  for (const packed of edges.values()) {
    const f = packed & 0xffff, b = packed >>> 16;
    const n = f + b;
    if (n === 1) boundaryEdges++;
    else if (n > 2) nonManifoldEdges++;
    else if (f !== 1) inconsistentEdges++;
  }
  return {
    triangles,
    vertices,
    degenerate,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentEdges,
    watertight: boundaryEdges === 0 && nonManifoldEdges === 0 && inconsistentEdges === 0,
  };
}

export type CylinderOptions = {
  /** Grid resolution of `heights` (row-major, row 0 = top of the image). Columns wrap around. */
  cols: number;
  rows: number;
  /** Outer circumference the image wraps around, in mm. */
  circumferenceMm: number;
  heightMm: number;
  /** Wall thickness at a value of 0. */
  baseMm: number;
  /** Extra wall thickness at a value of 1. */
  reliefMm: number;
};

/**
 * A closed 360° tube from a height grid (values 0..1): the image wraps once
 * around a smooth inner bore and stands upright, the relief on the outside so a
 * light slides inside. The seam closes on itself, the inner wall is one band of
 * quads, and rings close the top and bottom, so every edge is shared by exactly
 * two triangles. Columns map left to right as seen from outside.
 */
export function cylinderToTriangles(heights: Float32Array, o: CylinderOptions): Triangles {
  const { cols, rows } = o;
  const inner = o.circumferenceMm / (2 * Math.PI);
  const dz = o.heightMm / (rows - 1);
  const cos = new Float64Array(cols), sin = new Float64Array(cols);
  for (let c = 0; c < cols; c++) {
    const theta = (2 * Math.PI * c) / cols;
    cos[c] = Math.cos(theta);
    sin[c] = Math.sin(theta);
  }
  const outer = (r: number, c: number) => {
    const rad = inner + o.baseMm + heights[r * cols + c] * o.reliefMm;
    return [rad * cos[c], rad * sin[c], (rows - 1 - r) * dz];
  };
  const bore = (c: number, z: number) => [inner * cos[c], inner * sin[c], z];
  const top = (rows - 1) * dz;
  const out = new Float32Array((2 * cols * (rows - 1) + 2 * cols * 3) * 9);
  let p = 0;
  const tri = (a: number[], b: number[], c: number[]) => {
    out[p++] = a[0]; out[p++] = a[1]; out[p++] = a[2];
    out[p++] = b[0]; out[p++] = b[1]; out[p++] = b[2];
    out[p++] = c[0]; out[p++] = c[1]; out[p++] = c[2];
  };
  for (let c = 0; c < cols; c++) {
    const n = (c + 1) % cols;
    // Outer relief, facing away from the axis.
    for (let r = 0; r < rows - 1; r++) {
      tri(outer(r + 1, c), outer(r + 1, n), outer(r, n));
      tri(outer(r + 1, c), outer(r, n), outer(r, c));
    }
    // Smooth bore, facing the axis.
    tri(bore(c, 0), bore(n, top), bore(n, 0));
    tri(bore(c, 0), bore(c, top), bore(n, top));
    // Top ring, facing up; bottom ring, facing down.
    tri(bore(c, top), outer(0, c), outer(0, n));
    tri(bore(c, top), outer(0, n), bore(n, top));
    tri(bore(c, 0), outer(rows - 1, n), outer(rows - 1, c));
    tri(bore(c, 0), bore(n, 0), outer(rows - 1, n));
  }
  return out;
}
