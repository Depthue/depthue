// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/warp.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * A smooth warp of a solid for the generators (vase ribs and twist): refine
 * the mesh to an edge length, check every triangle against the warp's
 * Jacobian so a fold is caught before anything is rebuilt, then move the
 * vertices with warpBatch. Same idea as kernel/deform.ts, with the Jacobian
 * taken by central differences so any map works, not only the ones with a
 * hand-written derivative.
 */
import type { Vec3 } from "manifold-3d/manifold";
import type { ManifoldSolid } from "../manifold";
import type { Scope } from "../evaluate";

/** Triangles after refinement, the same ceiling as the deformers. */
export const WARP_MAX_TRIANGLES = 2_000_000;
const TRIANGLES_PER_AREA = 2.31;
const count = (n: number) => n.toLocaleString("en-US");

export type WarpMap = (p: Float64Array) => void;

export type WarpOutcome = { solid: ManifoldSolid; warnings: string[] } | { solid: null; warnings: string[] };

/** Triangles a refine to `edgeMm` is likely to produce. */
function estimateTriangles(triangles: number, areaMm2: number, edgeMm: number) {
  const typical = Math.sqrt((areaMm2 / Math.max(1, triangles)) * TRIANGLES_PER_AREA);
  const splits = Math.max(1, Math.ceil(typical / edgeMm));
  return Math.max(triangles * splits * splits, triangles + (TRIANGLES_PER_AREA * areaMm2) / (edgeMm * edgeMm));
}

/**
 * Triangles whose normal after the move points against the original normal
 * pushed through the warp's Jacobian at the centroid (central differences,
 * step h): a surface folded over itself.
 */
function foldedTriangles(before: Float32Array, after: Float32Array, indices: Uint32Array, map: WarpMap, h: number): number {
  const J = new Float64Array(9);
  const p = new Float64Array(3), q = new Float64Array(3);
  let folded = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const cx = (before[a] + before[b] + before[c]) / 3, cy = (before[a + 1] + before[b + 1] + before[c + 1]) / 3, cz = (before[a + 2] + before[b + 2] + before[c + 2]) / 3;
    for (let j = 0; j < 3; j++) {
      p[0] = cx;
      p[1] = cy;
      p[2] = cz;
      p[j] += h;
      map(p);
      q[0] = cx;
      q[1] = cy;
      q[2] = cz;
      q[j] -= h;
      map(q);
      J[j] = (p[0] - q[0]) / (2 * h);
      J[3 + j] = (p[1] - q[1]) / (2 * h);
      J[6 + j] = (p[2] - q[2]) / (2 * h);
    }
    const e1x = before[b] - before[a], e1y = before[b + 1] - before[a + 1], e1z = before[b + 2] - before[a + 2];
    const e2x = before[c] - before[a], e2y = before[c + 1] - before[a + 1], e2z = before[c + 2] - before[a + 2];
    const f1x = J[0] * e1x + J[1] * e1y + J[2] * e1z, f1y = J[3] * e1x + J[4] * e1y + J[5] * e1z, f1z = J[6] * e1x + J[7] * e1y + J[8] * e1z;
    const f2x = J[0] * e2x + J[1] * e2y + J[2] * e2z, f2y = J[3] * e2x + J[4] * e2y + J[5] * e2z, f2z = J[6] * e2x + J[7] * e2y + J[8] * e2z;
    const px = f1y * f2z - f1z * f2y, py = f1z * f2x - f1x * f2z, pz = f1x * f2y - f1y * f2x;
    const g1x = after[b] - after[a], g1y = after[b + 1] - after[a + 1], g1z = after[b + 2] - after[a + 2];
    const g2x = after[c] - after[a], g2y = after[c + 1] - after[a + 1], g2z = after[c + 2] - after[a + 2];
    const qx = g1y * g2z - g1z * g2y, qy = g1z * g2x - g1x * g2z, qz = g1x * g2y - g1y * g2x;
    const dot = px * qx + py * qy + pz * qz;
    if (dot < 0 && dot * dot > 1e-12 * (px * px + py * py + pz * pz) * (qx * qx + qy * qy + qz * qz)) folded++;
  }
  return folded;
}

/**
 * Refines `solid` to `edgeMm` (coarsened with a warning when the estimate
 * passes the triangle cap), checks for folds and applies the map. A fold or a
 * non-closed result returns `solid: null` with the reason, so the caller can
 * keep the unwarped shape. Intermediates go to the scope; the result is the
 * caller's.
 */
export async function warpSolid(scope: Scope, solid: ManifoldSolid, edgeMm: number, map: WarpMap, label: string, hint: string, yieldNow?: () => Promise<void>): Promise<WarpOutcome> {
  const warnings: string[] = [];
  const triangles = solid.numTri();
  const area = solid.surfaceArea();
  let edge = edgeMm;
  if (estimateTriangles(triangles, area, edge) > WARP_MAX_TRIANGLES) {
    while (estimateTriangles(triangles, area, edge) > WARP_MAX_TRIANGLES) edge *= 1.05;
    edge = Math.ceil(edge * 100) / 100;
    warnings.push(`${label}: resolution coarsened to ${edge} mm so the result stays under ${count(WARP_MAX_TRIANGLES)} triangles.`);
  }
  const refined = scope.keep(solid.refineToLength(edge));
  await yieldNow?.();
  const mesh = refined.getMesh();
  const stride = mesh.numProp;
  const vertices = mesh.numVert;
  const before = new Float32Array(vertices * 3), after = new Float32Array(vertices * 3);
  const p = new Float64Array(3);
  for (let v = 0; v < vertices; v++) {
    const o = v * stride, w = v * 3;
    before[w] = mesh.vertProperties[o];
    before[w + 1] = mesh.vertProperties[o + 1];
    before[w + 2] = mesh.vertProperties[o + 2];
    p[0] = before[w];
    p[1] = before[w + 1];
    p[2] = before[w + 2];
    map(p);
    after[w] = p[0];
    after[w + 1] = p[1];
    after[w + 2] = p[2];
  }
  const box = refined.boundingBox();
  const h = Math.max(1e-3, 1e-4 * Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]));
  const folded = foldedTriangles(before, after, mesh.triVerts, map, h);
  if (folded) {
    return { solid: null, warnings: [...warnings, `${label} would fold the shape into itself (${count(folded)} triangles turned inside out), so it was left unchanged. ${hint}`] };
  }
  await yieldNow?.();
  const result = refined.warpBatch((verts, n) => {
    for (let v = 0; v < n; v++) {
      const o = v * 3;
      p[0] = verts[o];
      p[1] = verts[o + 1];
      p[2] = verts[o + 2];
      map(p);
      verts[o] = p[0];
      verts[o + 1] = p[1];
      verts[o + 2] = p[2];
    }
  });
  if (result.status() !== "NoError" || !(result.volume() > 0)) {
    result.delete();
    return { solid: null, warnings: [...warnings, `${label} produced a shape that is not a closed solid, so it was left unchanged. ${hint}`] };
  }
  return { solid: result, warnings };
}

export type { Vec3 };
