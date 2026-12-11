// GENERATED from Depthue Studio (src/lib/studio/geometry.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
import { blur, resample, meshStats, cylinderToTriangles, weld } from "@/lib/mesh";
import type { Recipe } from "./model";
export type ReliefMesh = { positions: Float32Array; indices: Uint32Array };
export const clamp = (n: number) => Math.min(1, Math.max(0, n));
export function sample(
  field: Float32Array,
  width: number,
  height: number,
  u: number,
  v: number,
) {
  if (u < 0 || v < 0 || u > 1 || v > 1) return 0;
  const x = u * (width - 1),
    y = v * (height - 1),
    ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy,
    nx = Math.min(width - 1, ix + 1),
    ny = Math.min(height - 1, iy + 1);
  return (
    (field[iy * width + ix] * (1 - fx) + field[iy * width + nx] * fx) *
      (1 - fy) +
    (field[ny * width + ix] * (1 - fx) + field[ny * width + nx] * fx) * fy
  );
}
/**
 * How large the depth field is on the piece, in units of the piece's own
 * width and height, at subject size 1. The field is a picture with its own
 * proportions (width by height samples; every field made today is the
 * photo's centred square). It covers the piece the way a photo covers a
 * frame: it spans the piece edge to edge on one side and overflows equally
 * on the other, so a circle in the photo stays a circle on a 100 by 75 mm
 * plaque. Before 2026-12-10 the field was stretched to the piece instead.
 */
export function fieldCover(width: number, height: number, recipe: Pick<Recipe, "shape" | "widthMm" | "heightMm">) {
  const piece = recipe.shape === "coin" ? 1 : recipe.widthMm / recipe.heightMm;
  const field = width / height;
  return field >= piece ? { w: field / piece, h: 1 } : { w: 1, h: piece / field };
}
/**
 * The centred square of a picture, in its own pixels: the part every depth
 * field is made from (on this device, in the cloud and from brightness).
 */
export function centredSquare(width: number, height: number) {
  const side = Math.min(width, height);
  return { x: (width - side) / 2, y: (height - side) / 2, side };
}
/**
 * The depth field as it lands on the piece, `size` by `size` samples over the
 * piece's width and height (buildRelief maps them to millimetres). Framing,
 * the depth curve, the background cut and the rim are applied here.
 */
export function prepareField(
  raw: Float32Array,
  width: number,
  height: number,
  recipe: Recipe,
  size: number,
) {
  const smooth = recipe.smoothing
    ? blur(raw, width, height, recipe.smoothing)
    : raw;
  const out = new Float32Array(size * size);
  const soft = recipe.edgeSoftness ?? 0;
  const cover = fieldCover(width, height, recipe);
  const spanU = recipe.subjectScale * cover.w,
    spanV = recipe.subjectScale * cover.h;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1),
        v = y / (size - 1);
      const su = (u - 0.5 - recipe.offsetX) / spanU + 0.5;
      const sv = (v - 0.5 - recipe.offsetY) / spanV + 0.5;
      const inside = su >= 0 && su <= 1 && sv >= 0 && sv <= 1;
      let value = sample(smooth, width, height, su, sv);
      if (recipe.invert && inside) value = 1 - value;
      // Blend the photo's square border down to the flat background, so a
      // scaled subject leaves no straight cliff across the relief.
      if (soft > 0 && inside) {
        const t = Math.min(su, 1 - su, sv, 1 - sv) / soft;
        if (t < 1) value *= t * t * (3 - 2 * t);
      }
      value = Math.pow(
        clamp((value - 0.5) * recipe.contrast + 0.5),
        recipe.gamma,
      );
      value = clamp((value - recipe.background) / (1 - recipe.background));
      const edgeDistance =
        recipe.shape === "coin"
          ? ((1 - Math.hypot((u - 0.5) * 2, (v - 0.5) * 2)) * recipe.widthMm) /
            2
          : Math.min(
              u * recipe.widthMm,
              (1 - u) * recipe.widthMm,
              v * recipe.heightMm,
              (1 - v) * recipe.heightMm,
            );
      if (edgeDistance < 0) value = 0;
      else if (recipe.rimMm && edgeDistance <= recipe.rimMm)
        value = Math.max(value, recipe.rimHeight);
      out[y * size + x] = value;
    }
  return out;
}
/**
 * A plaque bent around its vertical axis, standing upright: x runs along an
 * arc of `curveDeg`, the picture's height becomes Z and the relief faces
 * outward, like a lithophane in a holder. Both faces are full grids (a fan
 * bottom would cut through a bent slab), joined by walls on all four edges.
 * At 360 degrees the seam closes into a tube from `cylinderToTriangles`.
 */
export function buildCurvedRelief(
  field: Float32Array,
  width: number,
  height: number,
  recipe: Recipe,
): ReliefMesh {
  if (
    field.length !== width * height ||
    field.some((v) => !Number.isFinite(v) || v < 0 || v > 1)
  )
    throw new Error("Invalid depth field.");
  const n = recipe.resolution;
  const sampled = resample(field, width, height, n, n);
  if (recipe.curveDeg >= 360) {
    const tris = cylinderToTriangles(sampled, {
      cols: n,
      rows: n,
      circumferenceMm: recipe.widthMm,
      heightMm: recipe.heightMm,
      baseMm: recipe.baseMm,
      reliefMm: recipe.reliefMm,
    });
    return weld(tris, 1e-6);
  }
  const arc = (recipe.curveDeg * Math.PI) / 180;
  const radius = recipe.widthMm / arc;
  // Vertex layout: top grid (n*n), then bottom grid (n*n), both row-major with
  // row 0 at the top of the picture. Grid coordinate x runs along the arc.
  const p = new Float32Array(2 * n * n * 3);
  const place = (index: number, u: number, v: number, thickness: number) => {
    const theta = (u - 0.5) * arc;
    const r = radius + thickness;
    p[index * 3] = r * Math.sin(theta);
    p[index * 3 + 1] = r * Math.cos(theta) - radius;
    p[index * 3 + 2] = (1 - v) * recipe.heightMm;
  };
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = x / (n - 1), v = y / (n - 1);
      place(y * n + x, u, v, recipe.baseMm + sampled[y * n + x] * recipe.reliefMm);
      place(n * n + y * n + x, u, v, 0);
    }
  const indices = new Uint32Array((2 * 2 * (n - 1) ** 2 + 4 * 2 * (n - 1)) * 3);
  let t = 0;
  const tri = (a: number, b: number, c: number) => {
    indices[t++] = a;
    indices[t++] = b;
    indices[t++] = c;
  };
  const top = (x: number, y: number) => y * n + x;
  const bottom = (x: number, y: number) => n * n + y * n + x;
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      // Outer face: normals away from the axis (toward -y at the centre column).
      tri(top(x, y), top(x + 1, y), top(x, y + 1));
      tri(top(x + 1, y), top(x + 1, y + 1), top(x, y + 1));
      // Inner face, wound the other way.
      tri(bottom(x, y), bottom(x, y + 1), bottom(x + 1, y));
      tri(bottom(x + 1, y), bottom(x, y + 1), bottom(x + 1, y + 1));
    }
  // Walls: top edge (y = 0), bottom edge (y = n-1), left (x = 0), right (x = n-1).
  for (let x = 0; x < n - 1; x++) {
    tri(top(x, 0), bottom(x, 0), top(x + 1, 0));
    tri(top(x + 1, 0), bottom(x, 0), bottom(x + 1, 0));
    tri(top(x, n - 1), top(x + 1, n - 1), bottom(x, n - 1));
    tri(top(x + 1, n - 1), bottom(x + 1, n - 1), bottom(x, n - 1));
  }
  for (let y = 0; y < n - 1; y++) {
    tri(top(0, y), top(0, y + 1), bottom(0, y));
    tri(top(0, y + 1), bottom(0, y + 1), bottom(0, y));
    tri(top(n - 1, y), bottom(n - 1, y), top(n - 1, y + 1));
    tri(top(n - 1, y + 1), bottom(n - 1, y), bottom(n - 1, y + 1));
  }
  const mesh = { positions: p, indices };
  // The arc mapping can flip the winding; keep the volume positive.
  if (signedVolume(mesh) < 0)
    for (let i = 0; i < indices.length; i += 3) {
      const b = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = b;
    }
  return mesh;
}

function signedVolume({ positions: p, indices }: ReliefMesh) {
  let v = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Shared-index solid. The square-to-disk map preserves a complete closed grid. */
export function buildRelief(
  field: Float32Array,
  width: number,
  height: number,
  recipe: Recipe,
): ReliefMesh {
  if (
    field.length !== width * height ||
    field.some((v) => !Number.isFinite(v) || v < 0 || v > 1)
  )
    throw new Error("Invalid depth field.");
  if (recipe.shape === "plaque" && (recipe.curveDeg ?? 0) > 0) return buildCurvedRelief(field, width, height, recipe);
  const n = recipe.resolution;
  const ring: number[] = [];
  for (let x = 0; x < n - 1; x++) ring.push(x);
  for (let y = 0; y < n - 1; y++) ring.push(y * n + n - 1);
  for (let x = n - 1; x > 0; x--) ring.push((n - 1) * n + x);
  for (let y = n - 1; y > 0; y--) ring.push(y * n);
  const p = new Float32Array((n * n + ring.length + 1) * 3);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x / (n - 1)) * 2 - 1,
        v = 1 - (y / (n - 1)) * 2;
      const dx = recipe.shape === "coin" ? u * Math.sqrt(1 - (v * v) / 2) : u;
      const dy = recipe.shape === "coin" ? v * Math.sqrt(1 - (u * u) / 2) : v;
      const i = (y * n + x) * 3;
      p[i] = (dx * recipe.widthMm) / 2;
      p[i + 1] =
        (dy * (recipe.shape === "coin" ? recipe.widthMm : recipe.heightMm)) / 2;
      p[i + 2] =
        recipe.baseMm +
        sample(field, width, height, (dx + 1) / 2, (1 - dy) / 2) *
          recipe.reliefMm;
    }
  const bottomStart = n * n,
    centre = bottomStart + ring.length;
  for (let k = 0; k < ring.length; k++) {
    p[(bottomStart + k) * 3] = p[ring[k] * 3];
    p[(bottomStart + k) * 3 + 1] = p[ring[k] * 3 + 1];
  }
  const indices = new Uint32Array((2 * (n - 1) ** 2 + 3 * ring.length) * 3);
  let t = 0;
  const tri = (a: number, b: number, c: number) => {
    indices[t++] = a;
    indices[t++] = b;
    indices[t++] = c;
  };
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      const a = y * n + x;
      tri(a, a + n, a + 1);
      tri(a + 1, a + n, a + n + 1);
    }
  for (let k = 0; k < ring.length; k++) {
    const next = (k + 1) % ring.length;
    tri(ring[k], ring[next], bottomStart + k);
    tri(ring[next], bottomStart + next, bottomStart + k);
    tri(bottomStart + k, bottomStart + next, centre);
  }
  return { positions: p, indices };
}
export function inspectMesh(mesh: ReliefMesh, recipe: Recipe) {
  const edges = new Map<number, { count: number; direction: number }>();
  const { positions, indices } = mesh;
  const vertices = positions.length / 3;
  let degenerate = 0,
    maxSlope = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t],
      b = indices[t + 1],
      c = indices[t + 2];
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = Math.min(u, v) * vertices + Math.max(u, v);
      const edge = edges.get(key) || { count: 0, direction: 0 };
      edge.count++;
      edge.direction += u < v ? 1 : -1;
      edges.set(key, edge);
    }
    const ux = positions[b * 3] - positions[a * 3],
      uy = positions[b * 3 + 1] - positions[a * 3 + 1],
      uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3],
      vy = positions[c * 3 + 1] - positions[a * 3 + 1],
      vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const magnitude = Math.hypot(nx, ny, nz);
    if (magnitude < 1e-9) degenerate++;
    // Surface only, exclude side walls and base.
    if (
      a < recipe.resolution ** 2 &&
      b < recipe.resolution ** 2 &&
      c < recipe.resolution ** 2
    )
      maxSlope = Math.max(
        maxSlope,
        (Math.atan2(Math.hypot(nx, ny), Math.abs(nz)) * 180) / Math.PI,
      );
  }
  let openEdges = 0,
    windingErrors = 0;
  for (const edge of edges.values()) {
    if (edge.count !== 2) openEdges++;
    if (edge.direction !== 0) windingErrors++;
  }
  return {
    ...meshStats(positions, indices),
    watertight: openEdges === 0 && windingErrors === 0 && degenerate === 0,
    openEdges,
    windingErrors,
    degenerate,
    maxSlope,
    baseMm: recipe.baseMm,
    samplePitchMm: recipe.widthMm / (recipe.resolution - 1),
  };
}
export function flattenMesh(mesh: ReliefMesh) {
  const out = new Float32Array(mesh.indices.length * 3);
  for (let i = 0; i < mesh.indices.length; i++) {
    const index = mesh.indices[i] * 3;
    out[i * 3] = mesh.positions[index];
    out[i * 3 + 1] = mesh.positions[index + 1];
    out[i * 3 + 2] = mesh.positions[index + 2];
  }
  return out;
}
export function previewField(
  field: Float32Array,
  width: number,
  height: number,
  size = 96,
) {
  return resample(field, width, height, size, size);
}
