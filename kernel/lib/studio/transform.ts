// GENERATED from Depthue Studio (src/lib/studio/transform.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Scene math for Depthue Studio.
 *
 * Units are millimetres and the scene is Z-up, the convention of every
 * slicer and CAM tool the exports go to. The viewport rotates to Three's Y-up
 * once, at the root, so nothing else in the app has to think about it.
 *
 * Matrices are 4x4 column-major (the layout Three.js and Manifold both use).
 */
export type Vec3 = [number, number, number];
export type Mat4 = number[]; // 16 values, column-major

export type Transform = {
  /** mm */
  position: Vec3;
  /** Euler XYZ, degrees */
  rotation: Vec3;
  scale: Vec3;
};

export type Bounds = { min: Vec3; max: Vec3 };

export const IDENTITY_TRANSFORM: Transform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
};

export const IDENTITY_MAT4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Column-major product a * b (apply b first, then a). */
export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  return out;
}

/** T * R(z) * R(y) * R(x) * S, the order Three.js uses for XYZ Euler angles. */
export function matrixOf(t: Transform): Mat4 {
  const [sx, sy, sz] = t.scale;
  const [ax, ay, az] = t.rotation.map(rad);
  const cx = Math.cos(ax), sxr = Math.sin(ax);
  const cy = Math.cos(ay), syr = Math.sin(ay);
  const cz = Math.cos(az), szr = Math.sin(az);
  // Rotation matrix for intrinsic XYZ (Three.js "XYZ" order).
  const r00 = cy * cz, r01 = -cy * szr, r02 = syr;
  const r10 = cx * szr + sxr * syr * cz, r11 = cx * cz - sxr * syr * szr, r12 = -sxr * cy;
  const r20 = sxr * szr - cx * syr * cz, r21 = sxr * cz + cx * syr * szr, r22 = cx * cy;
  return [
    r00 * sx, r10 * sx, r20 * sx, 0,
    r01 * sy, r11 * sy, r21 * sy, 0,
    r02 * sz, r12 * sz, r22 * sz, 0,
    t.position[0], t.position[1], t.position[2], 1,
  ];
}

export function applyMat4(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/** Transform a flat xyz array in place or into `out`. */
export function transformPositions(m: Mat4, src: Float32Array, out = new Float32Array(src.length)) {
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

export function determinant3(m: Mat4) {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2])
  );
}

/** General 4x4 inverse (Gauss-Jordan). Returns null for a singular matrix. */
export function invert(m: Mat4): Mat4 | null {
  const a = m.slice();
  const inv = IDENTITY_MAT4.slice();
  for (let c = 0; c < 4; c++) {
    let pivot = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[c * 4 + r]) > Math.abs(a[c * 4 + pivot])) pivot = r;
    if (Math.abs(a[c * 4 + pivot]) < 1e-12) return null;
    if (pivot !== c)
      for (let k = 0; k < 4; k++) {
        [a[k * 4 + c], a[k * 4 + pivot]] = [a[k * 4 + pivot], a[k * 4 + c]];
        [inv[k * 4 + c], inv[k * 4 + pivot]] = [inv[k * 4 + pivot], inv[k * 4 + c]];
      }
    const d = a[c * 4 + c];
    for (let k = 0; k < 4; k++) {
      a[k * 4 + c] /= d;
      inv[k * 4 + c] /= d;
    }
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[c * 4 + r];
      if (!f) continue;
      for (let k = 0; k < 4; k++) {
        a[k * 4 + r] -= f * a[k * 4 + c];
        inv[k * 4 + r] -= f * inv[k * 4 + c];
      }
    }
  }
  return inv;
}

export function boundsOfPositions(p: ArrayLike<number>): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

export function transformBounds(b: Bounds, m: Mat4): Bounds {
  const corners: Vec3[] = [];
  for (const x of [b.min[0], b.max[0]])
    for (const y of [b.min[1], b.max[1]])
      for (const z of [b.min[2], b.max[2]]) corners.push(applyMat4(m, [x, y, z]));
  const flat = new Float32Array(corners.flat());
  return boundsOfPositions(flat);
}

export function unionBounds(list: Bounds[]): Bounds | null {
  if (!list.length) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of list)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  return { min, max };
}

export const sizeOf = (b: Bounds): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
export const centreOf = (b: Bounds): Vec3 => [
  (b.max[0] + b.min[0]) / 2,
  (b.max[1] + b.min[1]) / 2,
  (b.max[2] + b.min[2]) / 2,
];

export const round = (n: number, places = 3) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

export function formatMm(n: number) {
  return `${round(n, Math.abs(n) >= 100 ? 1 : 2)} mm`;
}
