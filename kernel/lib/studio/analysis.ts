// GENERATED from Depthue Studio (src/lib/studio/analysis.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Pure math for the viewport analysis tools: overhang classification, slice
 * outlines, the measure tool, layer arithmetic and the orthographic camera.
 *
 * Nothing here touches the DOM, Three.js or the kernel, so the same code runs
 * in the viewport, in the kernel worker and in the Node tests. Document space
 * throughout: millimetres, Z up.
 */
import { sliceAt, type Loop, type SliceMesh } from "@/lib/slice";
import type { Vec3 } from "./transform";

// ---------------------------------------------------------------- overhangs

/** Overhang angle (below horizontal) that needs support. Slicers default to 45. */
export const OVERHANG_DEFAULT_DEG = 45;
export const OVERHANG_MIN_DEG = 20;
export const OVERHANG_MAX_DEG = 80;
/** Faces this close under the threshold are shown amber as a warning. */
export const OVERHANG_BAND_DEG = 15;
/** Faces resting on the plate (world Z within this of 0) are never overhangs. */
export const BED_CONTACT_MM = 0.05;
/** Red for faces that need support, amber for faces close to the limit. */
export const OVERHANG_COLORS = { over: "#e5484d", warn: "#F9B21E" } as const;

export type OverhangClass = "none" | "warn" | "over";

/**
 * How far a face tilts below horizontal, in degrees: 0 for a vertical wall or
 * anything facing up, 90 for a face pointing straight down. Takes the face
 * normal in document space (any length).
 */
export function overhangAngleDeg(nx: number, ny: number, nz: number): number {
  const len = Math.hypot(nx, ny, nz);
  if (!len) return 0;
  const down = Math.min(1, Math.max(0, -nz / len));
  return (Math.asin(down) * 180) / Math.PI;
}

/** Red beyond the threshold, amber in the band under it, nothing otherwise. */
export function classifyOverhang(angleDeg: number, thresholdDeg: number, bandDeg = OVERHANG_BAND_DEG): OverhangClass {
  if (angleDeg > thresholdDeg) return "over";
  if (angleDeg > Math.max(thresholdDeg - bandDeg, 0.5)) return "warn";
  return "none";
}

export function classifyNormal(nx: number, ny: number, nz: number, thresholdDeg: number, bandDeg = OVERHANG_BAND_DEG): OverhangClass {
  return classifyOverhang(overhangAngleDeg(nx, ny, nz), thresholdDeg, bandDeg);
}

/**
 * The shader compares sin(angle), which is just the downward component of the
 * unit face normal, so the thresholds go in as sines. The warning band never
 * reaches a flat vertical wall (half a degree floor).
 */
export function overhangShaderThresholds(thresholdDeg: number, bandDeg = OVERHANG_BAND_DEG) {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const over = Math.min(OVERHANG_MAX_DEG, Math.max(OVERHANG_MIN_DEG, thresholdDeg));
  return { sinOver: Math.sin(rad(over)), sinWarn: Math.sin(rad(Math.max(over - bandDeg, 0.5))) };
}

/** Face normals of an indexed mesh, one xyz per triangle, unnormalised (length is twice the area). */
export function faceNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const out = new Float32Array(indices.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    out[t] = uy * vz - uz * vy;
    out[t + 1] = uz * vx - ux * vz;
    out[t + 2] = ux * vy - uy * vx;
  }
  return out;
}

// ---------------------------------------------------------------- slices

/** Cross-section of the scene at one height: closed loops and open chains as flat x, y pairs in world mm. */
export type SliceOutline = { zMm: number; loops: number[][]; open: number[][] };

const flatten = (loop: Loop): number[] => {
  const out = new Array<number>(loop.length * 2);
  for (let i = 0; i < loop.length; i++) {
    out[i * 2] = loop[i][0];
    out[i * 2 + 1] = loop[i][1];
  }
  return out;
};

/**
 * The outline where the plane z = zMm cuts a prepared world-space mesh. Outer
 * boundaries and holes both come back as loops; chains that could not be
 * closed (the mesh has gaps there) come back separately so the viewport can
 * show them in the error colour instead of pretending.
 */
export function sliceOutline(mesh: SliceMesh, zMm: number, tolerance = 0.01): SliceOutline {
  if (!Number.isFinite(zMm)) throw new Error("The slice height must be a number.");
  if (zMm <= mesh.box.min[2] || zMm > mesh.box.max[2]) return { zMm, loops: [], open: [] };
  const result = sliceAt(mesh, "z", zMm, { tolerance });
  const loops: number[][] = [];
  for (const region of result.regions) {
    loops.push(flatten(region.outer));
    for (const hole of region.holes) loops.push(flatten(hole));
  }
  return { zMm, loops, open: result.open.map(flatten) };
}

/**
 * Line segment endpoints (x, y, z triples, two per segment) for a set of
 * flat loops at one height. Closed loops wrap around; open chains do not.
 */
export function sliceSegments(loops: number[][], zMm: number, closed: boolean): Float32Array {
  let segments = 0;
  for (const loop of loops) {
    const points = loop.length >> 1;
    if (points < 2) continue;
    segments += closed ? points : points - 1;
  }
  const out = new Float32Array(segments * 6);
  let o = 0;
  for (const loop of loops) {
    const points = loop.length >> 1;
    if (points < 2) continue;
    const last = closed ? points : points - 1;
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % points;
      out[o++] = loop[i * 2];
      out[o++] = loop[i * 2 + 1];
      out[o++] = zMm;
      out[o++] = loop[j * 2];
      out[o++] = loop[j * 2 + 1];
      out[o++] = zMm;
    }
  }
  return out;
}

/**
 * Prepared (welded) meshes are expensive to build and cheap to slice again,
 * so the worker keeps the last few, keyed by content hash and placement.
 * Bounded by count and by triangles; the newest entry always stays.
 */
export class SliceCache {
  private entries = new Map<string, SliceMesh>();
  constructor(
    private readonly limit = 4,
    private readonly maxTriangles = 3_000_000,
  ) {}

  get size() {
    return this.entries.size;
  }

  get(key: string): SliceMesh | null {
    const mesh = this.entries.get(key);
    if (!mesh) return null;
    this.entries.delete(key);
    this.entries.set(key, mesh);
    return mesh;
  }

  set(key: string, mesh: SliceMesh): SliceMesh {
    this.entries.delete(key);
    this.entries.set(key, mesh);
    let total = 0;
    for (const m of this.entries.values()) total += m.indices.length / 3;
    while (this.entries.size > 1 && (this.entries.size > this.limit || total > this.maxTriangles)) {
      const oldest = this.entries.keys().next().value as string;
      if (oldest === key) break;
      total -= (this.entries.get(oldest)?.indices.length ?? 0) / 3;
      this.entries.delete(oldest);
    }
    return mesh;
  }

  has(key: string) {
    return this.entries.has(key);
  }
}

// ---------------------------------------------------------------- measure

export type Measure = { distance: number; dx: number; dy: number; dz: number };

export function measureBetween(a: Vec3, b: Vec3): Measure {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  return { distance: Math.hypot(dx, dy, dz), dx, dy, dz };
}

const fixed = (n: number, decimals: number) => {
  const s = n.toFixed(decimals);
  return s === `-${(0).toFixed(decimals)}` ? (0).toFixed(decimals) : s;
};

/** "12.34 mm" and "dX 10.00 · dY 2.00 · dZ 5.00" for the label and the panel. */
export function formatMeasure(m: Measure, decimals = 2) {
  return {
    distance: `${fixed(m.distance, decimals)} mm`,
    deltas: `dX ${fixed(m.dx, decimals)} · dY ${fixed(m.dy, decimals)} · dZ ${fixed(m.dz, decimals)}`,
  };
}

/** Snap radius for Shift-click on the measure tool, in CSS pixels. */
export const SNAP_PX = 12;

/**
 * Index of the screen point (flat x, y pairs) nearest to the cursor and
 * within `radius` pixels, or -1 when none is.
 */
export function nearestWithin(points: ArrayLike<number>, x: number, y: number, radius: number): number {
  let best = -1;
  let bestDistance = radius;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const d = Math.hypot(points[i] - x, points[i + 1] - y);
    if (d <= bestDistance) {
      bestDistance = d;
      best = i >> 1;
    }
  }
  return best;
}

// ---------------------------------------------------------------- layers

/** The print settings the estimate section stores on this device. */
export const PRINT_SETTINGS_KEY = "depthue-studio-print-settings";
export const DEFAULT_LAYER_MM = 0.2;

/** Layer height from the stored print settings JSON, or the default when missing or unusable. */
export function readLayerMm(raw: string | null | undefined): number {
  if (!raw) return DEFAULT_LAYER_MM;
  try {
    const parsed = JSON.parse(raw) as { layerMm?: unknown };
    const value = parsed?.layerMm;
    return typeof value === "number" && value >= 0.02 && value <= 5 ? value : DEFAULT_LAYER_MM;
  } catch {
    return DEFAULT_LAYER_MM;
  }
}

/** How many layers a part of this height prints, rounded like the estimate does; 0 for nothing to slice. */
export function layerCount(topMm: number, layerMm: number): number {
  if (!(topMm > 0) || !(layerMm > 0)) return 0;
  return Math.max(1, Math.round(topMm / layerMm));
}

/**
 * Where the cut plane sits when layers 1 to `layer` are shown: the top of that
 * layer, or just above the model for the last layer so nothing is clipped.
 */
export function clipHeight(layer: number, count: number, layerMm: number, topMm: number): number {
  if (count <= 0) return topMm + 0.01;
  const k = Math.min(count, Math.max(1, Math.round(layer)));
  return k >= count ? topMm + 0.01 : k * layerMm;
}

/** The height to slice for a layer's outline: its mid-height, kept inside the model. */
export function sliceHeight(layer: number, layerMm: number, topMm: number): number {
  const mid = (Math.max(1, Math.round(layer)) - 0.5) * layerMm;
  return Math.max(0, Math.min(mid, topMm - 0.01));
}

// ---------------------------------------------------------------- orthographic camera

const tanHalf = (fovDeg: number) => Math.tan((fovDeg * Math.PI) / 360);

/** World height a perspective camera sees at `distance` with a vertical field of view. */
export function perspectiveVisibleHeight(distance: number, fovDeg: number): number {
  return 2 * distance * tanHalf(fovDeg);
}

/** Distance at which a perspective camera sees `height` world units. */
export function distanceForVisibleHeight(height: number, fovDeg: number): number {
  return height / (2 * tanHalf(fovDeg));
}

/** Orthographic zoom that shows `visibleMm` across `viewportPx` pixels (Three's frustum is sized in pixels). */
export function orthoZoomFor(visibleMm: number, viewportPx: number): number {
  return viewportPx / Math.max(1e-6, visibleMm);
}
