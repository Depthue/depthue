// GENERATED from Depthue Studio (src/lib/studio/kernel/analyze.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Printability report for one evaluated object at its world placement:
 * build plate fit, overhangs, footprint, thin walls, mass and plain-language
 * issues.
 */
import type { Bed } from "../document";
import { boundsOfPositions, determinant3, sizeOf, transformPositions, type Mat4 } from "../transform";
import type { ManifoldSolid } from "./manifold";
import type { EvaluatedNode, Placement, PrintReport } from "./types";
import { THIN_WALL_MM } from "./limits";

export { THIN_WALL_MM };

const OVERHANG_COS = Math.cos((45 * Math.PI) / 180);
const FOOTPRINT_MM = 0.2;
const WALL_SAMPLES = 400;

/** Small deterministic generator so the report is stable between runs. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Narrowest wall found by casting rays inward from sampled surface points.
 * Rays run along the axis closest to the surface normal, because Manifold
 * answers axis-aligned rays in microseconds while long oblique rays through a
 * dense mesh cost a millisecond each. The axis distance is scaled by the
 * normal's component along that axis, which is exact for a thin wall.
 * Returns the 10th percentile of the measurements, or null when there were
 * too few samples to trust.
 */
function thinWall(solid: ManifoldSolid, matrix: Mat4, positions: Float32Array, indices: Uint32Array, flip: boolean, size: [number, number, number]): number | null {
  const triangles = indices.length / 3;
  if (!triangles) return null;
  const cumulative = new Float64Array(triangles);
  const normals = new Float32Array(triangles * 3);
  let total = 0;
  for (let t = 0; t < triangles; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + (flip ? 2 : 1)] * 3, c = indices[t * 3 + (flip ? 1 : 2)] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    total += len / 2;
    cumulative[t] = total;
    if (len) {
      normals[t * 3] = nx / len;
      normals[t * 3 + 1] = ny / len;
      normals[t * 3 + 2] = nz / len;
    }
  }
  if (!(total > 0)) return null;
  const world = solid.transform(matrix as unknown as Parameters<ManifoldSolid["transform"]>[0]);
  world.numVert(); // applies the lazy transform once instead of on every ray
  const random = rng(0x9e3779b9);
  const distances: number[] = [];
  const diagonal = Math.hypot(...size) || 1;
  const eps = Math.max(1e-4, diagonal * 1e-4);
  try {
    for (let s = 0; s < WALL_SAMPLES; s++) {
      const r = random() * total;
      let lo = 0, hi = triangles - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      const t = lo;
      const n = [normals[t * 3], normals[t * 3 + 1], normals[t * 3 + 2]];
      if (!n[0] && !n[1] && !n[2]) continue;
      let u = random(), v = random();
      if (u + v > 1) {
        u = 1 - u;
        v = 1 - v;
      }
      const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
      const w = 1 - u - v;
      const p = [
        positions[a] * w + positions[b] * u + positions[c] * v,
        positions[a + 1] * w + positions[b + 1] * u + positions[c + 1] * v,
        positions[a + 2] * w + positions[b + 2] * u + positions[c + 2] * v,
      ];
      const axis = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
      const along = Math.abs(n[axis]);
      if (along < 1e-6) continue;
      const direction = -Math.sign(n[axis]);
      const start: [number, number, number] = [p[0] - n[0] * eps, p[1] - n[1] * eps, p[2] - n[2] * eps];
      const end: [number, number, number] = [start[0], start[1], start[2]];
      const length = size[axis] + 2 * eps;
      end[axis] += direction * length;
      const hits = world.rayCast(start, end);
      if (!hits.length) continue;
      const d = hits[0].distance * length * along + eps;
      if (d > eps * 2) distances.push(d);
    }
  } finally {
    world.delete();
  }
  if (distances.length < 30) return null;
  distances.sort((x, y) => x - y);
  return distances[Math.floor(distances.length * 0.1)];
}

/**
 * `minWallMm` is the machine's wall limit (machine-list.ts minWallFor): twice the nozzle on a filament
 * printer whose maker states it, else the 0.8 mm Studio always used.
 */
export function analyzePlacement(evaluated: EvaluatedNode, placement: Placement, bed: Bed, densityGcm3: number, solid: ManifoldSolid | null, minWallMm = THIN_WALL_MM): PrintReport {
  const matrix = placement.matrix;
  const positions = transformPositions(matrix, evaluated.mesh.positions);
  const indices = evaluated.mesh.indices;
  const flip = determinant3(matrix) < 0;
  const bounds = boundsOfPositions(positions);
  const sizeMm = sizeOf(bounds);
  const minZ = bounds.min[2];

  let totalArea = 0, overhangArea = 0, footprint = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + (flip ? 2 : 1)] * 3, c = indices[t + (flip ? 1 : 2)] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!len) continue;
    const area = len / 2;
    totalArea += area;
    const onBed = positions[a + 2] <= minZ + FOOTPRINT_MM && positions[b + 2] <= minZ + FOOTPRINT_MM && positions[c + 2] <= minZ + FOOTPRINT_MM;
    if (onBed) footprint += area;
    else if (nz / len < -OVERHANG_COS) overhangArea += area;
  }

  // The build plate is centred on the origin, Z up from 0. Fit uses the part's
  // world bounds, so a part pushed off the edge fails even when it is small.
  const bedNotes: string[] = [];
  const TOL = 1e-3;
  const halfW = bed.widthMm / 2, halfD = bed.depthMm / 2;
  const axes: Array<{ axis: string; lo: number; hi: number; min: number; max: number; size: number; span: number; noun: string }> = [
    { axis: "X", lo: -halfW, hi: halfW, min: bounds.min[0], max: bounds.max[0], size: sizeMm[0], span: bed.widthMm, noun: "wide" },
    { axis: "Y", lo: -halfD, hi: halfD, min: bounds.min[1], max: bounds.max[1], size: sizeMm[1], span: bed.depthMm, noun: "deep" },
  ];
  for (const a of axes) {
    if (a.size > a.span + TOL) bedNotes.push(`${a.size.toFixed(1)} mm ${a.noun}, the build plate is ${a.span} mm on ${a.axis}.`);
    else if (a.min < a.lo - TOL || a.max > a.hi + TOL) {
      const over = Math.max(a.lo - a.min, a.max - a.hi);
      bedNotes.push(`Hangs ${over.toFixed(1)} mm off the build plate on ${a.axis}. Use Centre on plate or move it.`);
    }
  }
  if (sizeMm[2] > bed.heightMm + TOL) bedNotes.push(`${sizeMm[2].toFixed(1)} mm tall, the printer allows ${bed.heightMm} mm on Z.`);
  else if (bounds.max[2] > bed.heightMm + TOL) bedNotes.push(`Reaches ${bounds.max[2].toFixed(1)} mm, above the ${bed.heightMm} mm height limit on Z. Use Drop to plate.`);
  if (bounds.min[2] < -0.01) bedNotes.push(`Sits ${(-bounds.min[2]).toFixed(1)} mm below the build plate on Z. Use Drop to plate.`);
  const fitsBed = bedNotes.length === 0;

  const scale = Math.abs(determinant3(matrix));
  const volumeMm3 = evaluated.report.volumeMm3 * scale;
  const massG = (volumeMm3 / 1000) * densityGcm3;
  const thinWallMm = solid && evaluated.report.manifold ? thinWall(solid, matrix, positions, indices, flip, sizeMm) : null;
  const overhangFraction = totalArea > 0 ? overhangArea / totalArea : 0;

  const issues: PrintReport["issues"] = [];
  // No triangles: nothing would print, whatever the other checks say about an empty shape.
  if (!evaluated.report.triangles) issues.push({ level: "error", title: "No triangles", detail: "This object has no triangles, so there is nothing to print. Delete it, or import the file again." });
  else if (!evaluated.report.manifold) {
    issues.push({
      level: "error",
      title: "Not a closed solid",
      detail: `The mesh has ${evaluated.report.holes ? `${evaluated.report.holes} ${evaluated.report.holes === 1 ? "hole" : "holes"}, ` : ""}${evaluated.report.openEdges} open edges and ${evaluated.report.nonManifoldEdges} edges shared by more than two faces. Slicers may reject it or fill it wrong. Add a Repair operation.`,
    });
  }
  if (!fitsBed) issues.push({ level: "error", title: "Does not fit the build plate", detail: bedNotes.join(" ") });
  if (overhangFraction > 0.3) {
    issues.push({
      level: "warn",
      title: "Large overhangs",
      detail: `${Math.round(overhangFraction * 100)}% of the surface faces down steeper than 45 degrees. Rotate the part or add supports.`,
    });
  }
  if (thinWallMm !== null && thinWallMm < minWallMm) {
    issues.push({
      level: "warn",
      title: "Thin walls",
      detail: `The thinnest walls measure about ${thinWallMm.toFixed(2)} mm. ${minWallMm === THIN_WALL_MM ? "Most printers need" : "This machine needs"} at least ${minWallMm} mm. Use the Thicken operation or scale the part up.`,
    });
  }
  if (evaluated.report.shells > 1) {
    issues.push({
      level: "warn",
      title: "Several pieces",
      detail: `The shape is ${evaluated.report.shells} separate pieces. Loose pieces may print apart or fail. Add a Base plate or a Boolean union to join them, or Keep largest shell to drop debris.`,
    });
  }
  if (!issues.length) issues.push({ level: "ok", title: "Ready to print", detail: "Closed solid, fits the build plate, no thin walls or large overhangs found." });

  return {
    nodeId: evaluated.nodeId,
    bounds,
    sizeMm,
    fitsBed,
    bedNotes,
    overhangFraction,
    overhangAreaMm2: overhangArea,
    footprintMm2: footprint,
    thinWallMm,
    massG,
    densityGcm3,
    volumeMm3,
    manifold: evaluated.report.manifold,
    shells: evaluated.report.shells,
    minWallMm,
    issues,
  };
}
