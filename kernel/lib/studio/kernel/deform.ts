// GENERATED from Depthue Studio (src/lib/studio/kernel/deform.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Deformers and textures: twist, taper, bend, surface texture and pattern cut.
 *
 * The warps are smooth maps of space applied to the vertices of a solid that
 * was first refined to the requested edge length (Manifold.refineToLength),
 * so a box bends as a surface and not as twelve triangles. Twist and taper
 * are bijections of space, and bend is one while its radius exceeds half the
 * thickness, so the only way a result can fold over itself is the mesh being
 * too coarse for the deformation. That is checked triangle by triangle
 * against the warp's Jacobian before anything is rebuilt; a fold keeps the
 * input and says why. The texture displaces vertices along their normals and
 * runs the same fold check against the original triangle normals.
 *
 * Nothing here throws for the UI. Every entry point returns a DeformOutcome
 * that evaluate.ts turns into the next shape, a KernelError or an abort, and
 * every intermediate Manifold is handed to the caller's Scope.
 */
import type { Box, ExecutionContext, Vec2, Vec3 } from "manifold-3d/manifold";
import type { ManifoldModule, ManifoldSolid } from "./manifold";
import type { OpParams } from "./ops";

type Deletable = { delete(): void };
/** The part of evaluate.ts's Scope the deformers need: ownership of intermediates. */
export type Owner = { keep<T extends Deletable>(value: T): T };

export type DeformHooks = {
  /** Makes the refine step cancellable. */
  ctx?: ExecutionContext;
  signal?: AbortSignal;
  progress?: (name: string, fraction?: number) => void;
};

/** `solid: null` means the input is kept as it was; the warnings say why. */
export type DeformOutcome = { ok: true; solid: ManifoldSolid | null; warnings: string[] } | { ok: false; message: string; cancelled?: boolean };

type Failure = Extract<DeformOutcome, { ok: false }>;

/** Triangles after refinement, the same ceiling as the array op. */
export const DEFORM_MAX_TRIANGLES = 2_000_000;
/** Holes a pattern cut makes before it stops. */
export const PATTERN_CUT_MAX_HOLES = 2500;
/** A vertex whose faces disagree with its normal by more than this stays put under a texture, so edges stay crisp. */
const SHARP_DEG = 30;
const COS_SHARP = Math.cos((SHARP_DEG * Math.PI) / 180);
/** Normals steeper than 45 degrees up count as the top. */
const COS_45 = Math.SQRT1_2;
/** Triangles per unit area of a mesh of equilateral triangles with edge 1. */
const TRIANGLES_PER_AREA = 2.31;
/** One refinement step along a twist or bend never turns more than this, so chords stay close to the curve (a 10 degree step sags 0.4 percent of the radius). */
const STEP_DEG = 10;
/** A triangle whose normal turned past this far from the predicted one is inside out; a smaller disagreement is a crease in a sliver. */
const INVERTED_COS = 0.5;
const SQRT3 = Math.sqrt(3);

type Axis = "x" | "y" | "z";
type Perm = [number, number, number];

const count = (n: number) => n.toLocaleString("en-US");
const fmt = (n: number) => Number(n.toFixed(2)).toString();
const axisIndex = (axis: Axis) => (axis === "x" ? 0 : axis === "y" ? 1 : 2);
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const fract = (t: number) => t - Math.floor(t);
/** Triangle wave in [0, 1] with period 1, peaks at half integers. */
const tri = (t: number) => 1 - Math.abs(2 * fract(t) - 1);
const unchanged = (warnings: string[]): DeformOutcome => ({ ok: true, solid: null, warnings });
const cancelled = (): Failure => ({ ok: false, message: "Cancelled.", cancelled: true });
/** Let a queued cancel through between synchronous steps. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------- refinement

/** Triangles a refineToLength to `edgeMm` is likely to produce: flat faces fill in at the edge length, fine regions split down to it. */
export function estimateRefinedTriangles(triangles: number, areaMm2: number, edgeMm: number) {
  const typical = Math.sqrt((areaMm2 / Math.max(1, triangles)) * TRIANGLES_PER_AREA);
  const splits = Math.max(1, Math.ceil(typical / edgeMm));
  return Math.max(triangles * splits * splits, triangles + (TRIANGLES_PER_AREA * areaMm2) / (edgeMm * edgeMm));
}

/**
 * The resolution to refine at: the requested one, or a coarser one, with a
 * warning, that keeps the estimated result under the cap. A shape already
 * over the cap is refused with the same advice the array op gives.
 */
export function pickResolution(solid: ManifoldSolid, requestedMm: number, label: string, warnings: string[], cap = DEFORM_MAX_TRIANGLES): { ok: true; resolutionMm: number } | Failure {
  const triangles = solid.numTri();
  if (triangles > cap) return { ok: false, message: `${label} works on shapes under ${count(cap)} triangles. This one has ${count(triangles)}. Add a Simplify operation before it.` };
  const area = solid.surfaceArea();
  if (estimateRefinedTriangles(triangles, area, requestedMm) <= cap) return { ok: true, resolutionMm: requestedMm };
  // Both terms of the estimate shrink as the edge grows, so start from each term's own answer and step up until the estimate fits.
  const typical = Math.sqrt((area / Math.max(1, triangles)) * TRIANGLES_PER_AREA);
  let res = Math.max(Math.sqrt((TRIANGLES_PER_AREA * area) / Math.max(1, cap - triangles)), typical / Math.max(1, Math.floor(Math.sqrt(cap / Math.max(1, triangles)))), requestedMm);
  while (estimateRefinedTriangles(triangles, area, res) > cap) res *= 1.02;
  res = Math.ceil(res * 100) / 100;
  warnings.push(`${label}: resolution coarsened to ${res} mm so the result stays under ${count(cap)} triangles.`);
  return { ok: true, resolutionMm: res };
}

/** Splits every edge longer than the resolution; flat faces get interior vertices so they can bend. Owned by the caller's scope. */
async function refine(solid: ManifoldSolid, resolutionMm: number, owner: Owner, hooks: DeformHooks): Promise<{ ok: true; refined: ManifoldSolid } | Failure> {
  hooks.progress?.("refining", 0.1);
  const source = hooks.ctx ? owner.keep(solid.withContext(hooks.ctx)) : solid;
  const refined = owner.keep(source.refineToLength(resolutionMm));
  if (refined.status() === "Cancelled") return cancelled();
  await tick();
  if (hooks.signal?.aborted) return cancelled();
  return { ok: true, refined };
}

/** Vertex positions (xyz, stride 3) and triangles of a solid. */
function meshOf(solid: ManifoldSolid): { positions: Float32Array; indices: Uint32Array } {
  const mesh = solid.getMesh();
  const stride = mesh.numProp;
  if (stride === 3) return { positions: mesh.vertProperties, indices: mesh.triVerts };
  const vertices = mesh.numVert;
  const positions = new Float32Array(vertices * 3);
  for (let v = 0; v < vertices; v++) {
    positions[v * 3] = mesh.vertProperties[v * stride];
    positions[v * 3 + 1] = mesh.vertProperties[v * stride + 1];
    positions[v * 3 + 2] = mesh.vertProperties[v * stride + 2];
  }
  return { positions, indices: mesh.triVerts };
}

// ---------------------------------------------------------------- fold check

/**
 * Triangles whose normal after the move points against the normal expected
 * from the original triangle. With a `jacobian` (row-major 3 x 3 at a point)
 * the expectation is the original normal pushed through the warp at the
 * triangle's centroid, which is exact for a linear map and only disagrees
 * when a triangle is large compared to the warp's curvature. Without one the
 * expectation is the original normal. A normal turned more than about 60
 * degrees past perpendicular means the triangle is inside out and the surface
 * passes through itself (`inverted`); a smaller disagreement is a sliver
 * stretched almost flat by shear, which leaves a crease (`creased`).
 */
function foldedTriangles(before: Float32Array, after: Float32Array, indices: Uint32Array, jacobian?: (p: Vec3, out: Float64Array) => void): { inverted: number; creased: number } {
  const J = new Float64Array(9);
  const centroid: Vec3 = [0, 0, 0];
  let inverted = 0, creased = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    let e1x = before[b] - before[a], e1y = before[b + 1] - before[a + 1], e1z = before[b + 2] - before[a + 2];
    let e2x = before[c] - before[a], e2y = before[c + 1] - before[a + 1], e2z = before[c + 2] - before[a + 2];
    if (jacobian) {
      centroid[0] = (before[a] + before[b] + before[c]) / 3;
      centroid[1] = (before[a + 1] + before[b + 1] + before[c + 1]) / 3;
      centroid[2] = (before[a + 2] + before[b + 2] + before[c + 2]) / 3;
      jacobian(centroid, J);
      const f1x = J[0] * e1x + J[1] * e1y + J[2] * e1z, f1y = J[3] * e1x + J[4] * e1y + J[5] * e1z, f1z = J[6] * e1x + J[7] * e1y + J[8] * e1z;
      const f2x = J[0] * e2x + J[1] * e2y + J[2] * e2z, f2y = J[3] * e2x + J[4] * e2y + J[5] * e2z, f2z = J[6] * e2x + J[7] * e2y + J[8] * e2z;
      e1x = f1x;
      e1y = f1y;
      e1z = f1z;
      e2x = f2x;
      e2y = f2y;
      e2z = f2z;
    }
    const px = e1y * e2z - e1z * e2y, py = e1z * e2x - e1x * e2z, pz = e1x * e2y - e1y * e2x;
    const g1x = after[b] - after[a], g1y = after[b + 1] - after[a + 1], g1z = after[b + 2] - after[a + 2];
    const g2x = after[c] - after[a], g2y = after[c + 1] - after[a + 1], g2z = after[c + 2] - after[a + 2];
    const qx = g1y * g2z - g1z * g2y, qy = g1z * g2x - g1x * g2z, qz = g1x * g2y - g1y * g2x;
    const dot = px * qx + py * qy + pz * qz;
    if (dot >= 0) continue;
    const lengths = (px * px + py * py + pz * pz) * (qx * qx + qy * qy + qz * qz);
    // A triangle squashed to nothing is neither.
    if (dot * dot <= 1e-12 * lengths) continue;
    if (dot / Math.sqrt(lengths) < -INVERTED_COS) inverted++;
    else creased++;
  }
  return { inverted, creased };
}

// ---------------------------------------------------------------- warps

/**
 * A smooth map of space in canonical coordinates (u, v, w). `map` moves a
 * point in place; `jacobian` fills the row-major 3 x 3 derivative at a point.
 */
type Warp = {
  map(p: number[] | Float64Array): void;
  jacobian(p: Vec3, out: Float64Array): void;
};

/** A warp with the longest refinement step that keeps one step's turn under STEP_DEG. */
type BuiltWarp = { warp: Warp; stepMm?: number };

/** Twist about w: each slice turns by an angle growing linearly from zero at the base. The map has determinant 1, so it never folds in the continuum. */
function twistWarp(box: Box, angleDeg: number): Warp {
  const cu = (box.min[0] + box.max[0]) / 2, cv = (box.min[1] + box.max[1]) / 2;
  const w0 = box.min[2];
  const k = (angleDeg * Math.PI) / 180 / (box.max[2] - box.min[2]);
  return {
    map(p) {
      const u = p[0] - cu, v = p[1] - cv, a = k * (p[2] - w0);
      const c = Math.cos(a), s = Math.sin(a);
      p[0] = cu + c * u - s * v;
      p[1] = cv + s * u + c * v;
    },
    jacobian(p, J) {
      const u = p[0] - cu, v = p[1] - cv, a = k * (p[2] - w0);
      const c = Math.cos(a), s = Math.sin(a);
      J[0] = c;
      J[1] = -s;
      J[2] = -k * (s * u + c * v);
      J[3] = s;
      J[4] = c;
      J[5] = k * (c * u - s * v);
      J[6] = 0;
      J[7] = 0;
      J[8] = 1;
    },
  };
}

/** Taper across w: scale u and v about the centre from 1 at the base to the factor at the far end. Determinant is the scale squared, always positive. */
function taperWarp(box: Box, factorTop: number): Warp {
  const cu = (box.min[0] + box.max[0]) / 2, cv = (box.min[1] + box.max[1]) / 2;
  const w0 = box.min[2];
  const g = (factorTop - 1) / (box.max[2] - box.min[2]);
  return {
    map(p) {
      const s = 1 + g * (p[2] - w0);
      p[0] = cu + s * (p[0] - cu);
      p[1] = cv + s * (p[1] - cv);
    },
    jacobian(p, J) {
      const s = 1 + g * (p[2] - w0);
      J[0] = s;
      J[1] = 0;
      J[2] = g * (p[0] - cu);
      J[3] = 0;
      J[4] = s;
      J[5] = g * (p[1] - cv);
      J[6] = 0;
      J[7] = 0;
      J[8] = 1;
    },
  };
}

/**
 * Bend about v: the length u wraps onto an arc of radius R = length / angle
 * around a centre offset along w, so the mid-thickness line keeps its length
 * and the ends move toward +w for a positive angle. Determinant is rho / R
 * with rho the distance from the bend centre, positive while R exceeds half
 * the thickness.
 */
function bendWarp(box: Box, angleDeg: number): Warp {
  const theta = (angleDeg * Math.PI) / 180;
  const sigma = Math.sign(theta);
  const R = (box.max[0] - box.min[0]) / Math.abs(theta);
  const cu = (box.min[0] + box.max[0]) / 2, cw = (box.min[2] + box.max[2]) / 2;
  return {
    map(p) {
      const phi = (p[0] - cu) / R, rho = R - sigma * (p[2] - cw);
      p[0] = cu + rho * Math.sin(phi);
      p[2] = cw + sigma * (R - rho * Math.cos(phi));
    },
    jacobian(p, J) {
      const phi = (p[0] - cu) / R, rho = R - sigma * (p[2] - cw);
      const c = Math.cos(phi), s = Math.sin(phi);
      J[0] = (rho * c) / R;
      J[1] = 0;
      J[2] = -sigma * s;
      J[3] = 0;
      J[4] = 1;
      J[5] = 0;
      J[6] = (sigma * rho * s) / R;
      J[7] = 0;
      J[8] = c;
    },
  };
}

/**
 * Refines, checks the warp for folds on the refined mesh and applies it with
 * warpBatch. `perm` lists which world axis each canonical coordinate reads;
 * the same permutation is applied to both sides of the fold check, so its
 * handedness does not matter. `build` returns the warp for the canonical
 * bounds, or a sentence to warn with (empty for a silent no-op). The
 * resolution is lowered when a step would turn more than STEP_DEG, and
 * raised with a warning when the triangle budget asks for it.
 */
async function warpSolid(owner: Owner, solid: ManifoldSolid, label: string, perm: Perm, resolutionMm: number, build: (box: Box) => BuiltWarp | string, hint: string, hooks: DeformHooks): Promise<DeformOutcome> {
  const warnings: string[] = [];
  const world = solid.boundingBox();
  const box: Box = { min: [world.min[perm[0]], world.min[perm[1]], world.min[perm[2]]], max: [world.max[perm[0]], world.max[perm[1]], world.max[perm[2]]] };
  const built = build(box);
  if (typeof built === "string") return unchanged(built ? [built] : []);
  const { warp, stepMm } = built;
  const wanted = stepMm !== undefined ? Math.min(resolutionMm, Math.max(0.05, Math.floor(stepMm * 100) / 100)) : resolutionMm;
  const notes: string[] = [];
  const picked = pickResolution(solid, wanted, label, notes);
  if (!picked.ok) return picked;
  const res = picked.resolutionMm;
  if (res < resolutionMm) {
    const turns = stepMm !== undefined ? (res / stepMm) * STEP_DEG : 0;
    warnings.push(
      turns <= STEP_DEG + 1e-9
        ? `${label}: resolution refined to ${res} mm so each step turns at most ${STEP_DEG} degrees.`
        : `${label}: resolution refined to ${res} mm, the finest the triangle budget allows; each step turns about ${Math.round(turns)} degrees.`,
    );
  } else warnings.push(...notes);
  const step = await refine(solid, res, owner, hooks);
  if (!step.ok) return step;
  hooks.progress?.("checking", 0.5);
  const { positions, indices } = meshOf(step.refined);
  const vertices = positions.length / 3;
  const before = new Float32Array(vertices * 3), after = new Float32Array(vertices * 3);
  const p = [0, 0, 0];
  for (let v = 0; v < vertices; v++) {
    const o = v * 3;
    for (let i = 0; i < 3; i++) before[o + i] = positions[o + perm[i]];
    p[0] = before[o];
    p[1] = before[o + 1];
    p[2] = before[o + 2];
    warp.map(p);
    after[o] = p[0];
    after[o + 1] = p[1];
    after[o + 2] = p[2];
  }
  const folds = foldedTriangles(before, after, indices, warp.jacobian);
  if (folds.inverted) {
    return unchanged([...warnings, `${label} would fold the shape into itself at these settings (${count(folds.inverted)} triangles turned inside out), so the shape was left unchanged. ${hint}`]);
  }
  if (folds.creased) warnings.push(`${label}: ${count(folds.creased)} triangles were stretched almost flat by the deformation and may leave small creases. ${hint}`);
  await tick();
  if (hooks.signal?.aborted) return cancelled();
  hooks.progress?.("warping", 0.7);
  const result = step.refined.warpBatch((verts, n) => {
    for (let v = 0; v < n; v++) {
      const o = v * 3;
      p[0] = verts[o + perm[0]];
      p[1] = verts[o + perm[1]];
      p[2] = verts[o + perm[2]];
      warp.map(p);
      verts[o + perm[0]] = p[0];
      verts[o + perm[1]] = p[1];
      verts[o + perm[2]] = p[2];
    }
  });
  if (result.status() !== "NoError" || !(result.volume() > 0)) {
    result.delete();
    return unchanged([...warnings, `${label} produced a shape that is not a closed solid, so the shape was left unchanged. ${hint}`]);
  }
  return { ok: true, solid: result, warnings };
}

/** Canonical (u, v, w) with w the given axis, keeping handedness. */
const aroundAxis = (axis: Axis): Perm => {
  const w = axisIndex(axis);
  return w === 2 ? [0, 1, 2] : w === 0 ? [1, 2, 0] : [2, 0, 1];
};

export function twist(owner: Owner, solid: ManifoldSolid, p: OpParams<"twist">, hooks: DeformHooks): Promise<DeformOutcome> {
  return warpSolid(
    owner,
    solid,
    "Twist",
    aroundAxis(p.axis),
    p.resolutionMm,
    (box) => {
      if (p.angleDeg === 0) return "";
      const height = box.max[2] - box.min[2];
      if (height < 1e-6) return `Twist: the shape has no length along ${p.axis.toUpperCase()}, so nothing changed.`;
      // Degrees per mm of height decide how far apart the rings may be.
      return { warp: twistWarp(box, p.angleDeg), stepMm: (STEP_DEG * height) / Math.abs(p.angleDeg) };
    },
    "Use a smaller angle or a finer resolution.",
    hooks,
  );
}

export function taper(owner: Owner, solid: ManifoldSolid, p: OpParams<"taper">, hooks: DeformHooks): Promise<DeformOutcome> {
  return warpSolid(
    owner,
    solid,
    "Taper",
    aroundAxis(p.axis),
    p.resolutionMm,
    (box) => {
      if (p.factorTop === 1) return "";
      if (box.max[2] - box.min[2] < 1e-6) return `Taper: the shape has no length along ${p.axis.toUpperCase()}, so nothing changed.`;
      // Straight lines stay straight under a taper, so the resolution only shapes curved faces.
      return { warp: taperWarp(box, p.factorTop) };
    },
    "Use a factor closer to 1 or a finer resolution.",
    hooks,
  );
}

export function bend(owner: Owner, solid: ManifoldSolid, p: OpParams<"bend">, hooks: DeformHooks): Promise<DeformOutcome> {
  // Canonical u is the length, v the bending axis (unchanged), w the thickness the ends move along.
  const v = axisIndex(p.axis);
  const perm: Perm = v === 1 ? [0, 1, 2] : v === 0 ? [1, 0, 2] : [0, 2, 1];
  return warpSolid(
    owner,
    solid,
    "Bend",
    perm,
    p.resolutionMm,
    (box) => {
      if (p.angleDeg === 0) return "";
      const length = box.max[0] - box.min[0], thickness = box.max[2] - box.min[2];
      if (length < 1e-6) return "Bend: the shape has no length to bend along, so nothing changed.";
      const radius = length / Math.abs((p.angleDeg * Math.PI) / 180);
      if (radius <= thickness / 2) {
        return `Bend: ${p.angleDeg} degrees over ${fmt(length)} mm gives a bend radius of ${fmt(radius)} mm, smaller than half the shape's thickness (${fmt(thickness / 2)} mm), so the inside would fold over itself. The shape was left unchanged; use a smaller angle.`;
      }
      // Arc length per STEP_DEG on the neutral line.
      return { warp: bendWarp(box, p.angleDeg), stepMm: (radius * STEP_DEG * Math.PI) / 180 };
    },
    "Use a smaller angle or a finer resolution.",
    hooks,
  );
}

// ---------------------------------------------------------------- textures

/** Deterministic hash of a lattice point to [0, 1). */
function hash3(x: number, y: number, z: number) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Smooth value noise on the unit lattice, in [0, 1]. */
function valueNoise(x: number, y: number, z: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  const tx = fade(x - x0), ty = fade(y - y0), tz = fade(z - z0);
  const c00 = lerp(hash3(x0, y0, z0), hash3(x0 + 1, y0, z0), tx);
  const c10 = lerp(hash3(x0, y0 + 1, z0), hash3(x0 + 1, y0 + 1, z0), tx);
  const c01 = lerp(hash3(x0, y0, z0 + 1), hash3(x0 + 1, y0, z0 + 1), tx);
  const c11 = lerp(hash3(x0, y0 + 1, z0 + 1), hash3(x0 + 1, y0 + 1, z0 + 1), tx);
  return lerp(lerp(c00, c10, ty), lerp(c01, c11, ty), tz);
}

/** Three octaves of value noise with cells of `scale` mm, stretched to use the whole range. */
function noise(x: number, y: number, z: number, scale: number) {
  const f = 1 / scale;
  const n = (valueNoise(x * f, y * f, z * f) + 0.5 * valueNoise(x * f * 2 + 17.3, y * f * 2 + 9.1, z * f * 2 + 4.7) + 0.25 * valueNoise(x * f * 4 + 31.7, y * f * 4 + 23.9, z * f * 4 + 12.3)) / 1.75;
  return clamp01((n - 0.5) * 1.8 + 0.5);
}

type TilePattern = Exclude<OpParams<"surface-texture">["pattern"], "noise">;

/** Height of a tileable pattern at (u, v): 1 at the original surface, 0 at the bottom of the texture. Cells are `s` mm. */
function tile(pattern: TilePattern, u: number, v: number, s: number): number {
  switch (pattern) {
    case "knurl": {
      // Two sets of V grooves at 45 degrees, pitch s, leave diamond pyramids.
      const a = (u + v) / (s * Math.SQRT2), b = (u - v) / (s * Math.SQRT2);
      return Math.min(tri(a), tri(b));
    }
    case "hex": {
      // Pointy-top hexagons with across-flats s, separated by V grooves.
      const r = s / SQRT3;
      const q = ((SQRT3 / 3) * u - v / 3) / r, rr = ((2 / 3) * v) / r;
      let rx = Math.round(q), rz = Math.round(rr);
      const ry = Math.round(-q - rr);
      const dx = Math.abs(rx - q), dy = Math.abs(ry + q + rr), dz = Math.abs(rz - rr);
      if (dx > dy && dx > dz) rx = -ry - rz;
      else if (dy <= dz) rz = -rx - ry;
      const du = u - r * SQRT3 * (rx + rz / 2), dv = v - r * 1.5 * rz;
      const d = Math.max(Math.abs(du), Math.abs(0.5 * du + (SQRT3 / 2) * dv), Math.abs(-0.5 * du + (SQRT3 / 2) * dv)) / (s / 2);
      return clamp01((1 - d) / 0.18);
    }
    case "bricks": {
      // Running bond: bricks s long and s / 2 high, every other row shifted by half a brick, mortar a tenth of s.
      const h = s / 2, g = 0.1 * s;
      const row = Math.floor(v / h);
      const shifted = u + (row & 1 ? s / 2 : 0);
      const fu = shifted - Math.floor(shifted / s) * s, fv = v - row * h;
      const e = Math.min(fu, s - fu, fv, h - fv);
      return clamp01((e - g / 2) / (g / 2));
    }
    case "stripes":
      // Ridges along v, one per cell.
      return 0.5 + 0.5 * Math.cos((2 * Math.PI * u) / s);
    case "dots": {
      // Round dimples on a square grid.
      const r = 0.35 * s;
      const du = u - Math.round(u / s) * s, dv = v - Math.round(v / s) * s;
      const d = Math.hypot(du, dv);
      return d >= r ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * d) / r);
    }
  }
}

/**
 * Texture height at a vertex. Noise is sampled in 3D. The tiled patterns are
 * projected from the three axis planes and blended by the normal (triplanar),
 * so a box face gets the pattern exactly and a curved surface a smooth mix.
 */
function textureValue(pattern: OpParams<"surface-texture">["pattern"], x: number, y: number, z: number, nx: number, ny: number, nz: number, scale: number) {
  if (pattern === "noise") return noise(x, y, z, scale);
  const wx = nx * nx * nx * nx, wy = ny * ny * ny * ny, wz = nz * nz * nz * nz;
  const sum = wx + wy + wz || 1;
  let value = 0;
  if (wx > 1e-6) value += wx * tile(pattern, y, z, scale);
  if (wy > 1e-6) value += wy * tile(pattern, x, z, scale);
  if (wz > 1e-6) value += wz * tile(pattern, x, y, scale);
  return value / sum;
}

/**
 * Cuts a pattern into the surface: refine, area-weighted vertex normals,
 * displace inward along them by depth times the pattern's depth, rebuild.
 * Vertices on sharp edges stay put so edges stay crisp, and the shape never
 * grows. A displacement that folds the surface keeps the input.
 */
export async function surfaceTexture(m: ManifoldModule, owner: Owner, solid: ManifoldSolid, p: OpParams<"surface-texture">, hooks: DeformHooks): Promise<DeformOutcome> {
  const label = "Surface texture";
  const warnings: string[] = [];
  const box = solid.boundingBox();
  const thinnest = Math.min(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  if (p.depthMm * (p.faces === "all" ? 2 : 1) >= thinnest) {
    warnings.push(`${label}: a ${p.depthMm} mm texture is deep for a shape only ${fmt(thinnest)} mm thin, so opposite faces may meet. Lower the depth.`);
  }
  if (p.resolutionMm > p.scaleMm / 2) {
    warnings.push(`${label}: a ${p.resolutionMm} mm resolution is coarse for ${p.scaleMm} mm cells, so the pattern will look rough. Use a finer resolution.`);
  }
  const picked = pickResolution(solid, p.resolutionMm, label, warnings);
  if (!picked.ok) return picked;
  const step = await refine(solid, picked.resolutionMm, owner, hooks);
  if (!step.ok) return step;
  hooks.progress?.("measuring normals", 0.4);
  const { positions, indices } = meshOf(step.refined);
  const vertices = positions.length / 3;
  const normals = new Float32Array(vertices * 3);
  const faceNormals = new Float32Array(indices.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    faceNormals[t] = nx;
    faceNormals[t + 1] = ny;
    faceNormals[t + 2] = nz;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 0) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    }
  }
  // A vertex is sharp when one of its faces leans more than SHARP_DEG away from its normal.
  const sharp = new Uint8Array(vertices);
  for (let t = 0; t < indices.length; t += 3) {
    const len = Math.hypot(faceNormals[t], faceNormals[t + 1], faceNormals[t + 2]);
    if (!(len > 0)) continue;
    const fx = faceNormals[t] / len, fy = faceNormals[t + 1] / len, fz = faceNormals[t + 2] / len;
    for (let i = 0; i < 3; i++) {
      const v = indices[t + i], o = v * 3;
      if (fx * normals[o] + fy * normals[o + 1] + fz * normals[o + 2] < COS_SHARP) sharp[v] = 1;
    }
  }
  await tick();
  if (hooks.signal?.aborted) return cancelled();
  hooks.progress?.("displacing", 0.6);
  const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2, cz = (box.min[2] + box.max[2]) / 2;
  const after = positions.slice();
  let moved = 0;
  for (let v = 0; v < vertices; v++) {
    if (sharp[v]) continue;
    const o = v * 3;
    const nx = normals[o], ny = normals[o + 1], nz = normals[o + 2];
    if (nx * nx + ny * ny + nz * nz < 0.5) continue;
    if (p.faces === "top" ? nz <= COS_45 : p.faces === "sides" ? Math.abs(nz) > COS_45 : false) continue;
    const value = textureValue(p.pattern, positions[o] - cx, positions[o + 1] - cy, positions[o + 2] - cz, nx, ny, nz, p.scaleMm);
    const d = -p.depthMm * (1 - value);
    if (d === 0) continue;
    after[o] += d * nx;
    after[o + 1] += d * ny;
    after[o + 2] += d * nz;
    moved++;
  }
  if (!moved) {
    const where = p.faces === "top" ? "no face points up more than 45 degrees" : p.faces === "sides" ? "no face points sideways within 45 degrees" : "every vertex sits on a sharp edge at this resolution";
    return unchanged([...warnings, `${label}: ${where}, so nothing changed.${p.faces === "all" ? " Lower the resolution." : ""}`]);
  }
  const folds = foldedTriangles(positions, after, indices);
  if (folds.inverted) {
    return unchanged([...warnings, `${label}: the displacement folds the surface over itself (${count(folds.inverted)} triangles turned inside out), so the shape was left unchanged. Lower the depth or raise the cell size.`]);
  }
  if (folds.creased) warnings.push(`${label}: ${count(folds.creased)} triangles were stretched almost flat by the displacement and may leave small creases. Lower the depth or use a finer resolution.`);
  await tick();
  if (hooks.signal?.aborted) return cancelled();
  hooks.progress?.("rebuilding", 0.8);
  const result = new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: after, triVerts: indices }));
  const status = result.status();
  if (status !== "NoError" || !(result.volume() > 0)) {
    result.delete();
    return unchanged([...warnings, `${label}: the textured mesh is not a closed solid (${status}), so the shape was left unchanged. Lower the depth or the resolution.`]);
  }
  return { ok: true, solid: result, warnings };
}

// ---------------------------------------------------------------- pattern cut

type CutPattern = OpParams<"pattern-cut">["pattern"];

/** Segments for a hole circle of the given radius: chords of about 0.75 mm, at least 24, at most 128. */
const holeSegments = (radius: number) => Math.max(24, Math.min(128, 4 * Math.ceil((2 * Math.PI * radius) / 0.75 / 4)));

/** The footprint of one hole, counter-clockwise about the origin, in the (a, b) plane of the cut. */
function holeOutline(pattern: CutPattern, size: number): Vec2[] {
  switch (pattern) {
    case "circles": {
      const r = size / 2, n = holeSegments(r);
      return Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as Vec2);
    }
    case "hex": {
      // Pointy along b, flats facing the neighbours in the row.
      const r = size / SQRT3;
      return Array.from({ length: 6 }, (_, i) => [r * Math.cos(((30 + 60 * i) * Math.PI) / 180), r * Math.sin(((30 + 60 * i) * Math.PI) / 180)] as Vec2);
    }
    case "squares": {
      const h = size / 2;
      return [
        [-h, -h],
        [h, -h],
        [h, h],
        [-h, h],
      ];
    }
    case "slots": {
      // A rounded slot `size` long along a and a third as wide.
      const w = size / 3, r = w / 2, half = (size - w) / 2;
      const n = Math.max(8, holeSegments(r) / 2);
      const points: Vec2[] = [];
      for (let i = 0; i <= n; i++) {
        const angle = -Math.PI / 2 + (Math.PI * i) / n;
        points.push([half + r * Math.cos(angle), r * Math.sin(angle)]);
      }
      for (let i = 0; i <= n; i++) {
        const angle = Math.PI / 2 + (Math.PI * i) / n;
        points.push([-half + r * Math.cos(angle), r * Math.sin(angle)]);
      }
      return points;
    }
  }
}

/** Hole extents along a and b. */
function holeExtent(pattern: CutPattern, size: number): [number, number] {
  if (pattern === "slots") return [size, size / 3];
  if (pattern === "hex") return [size, (2 * size) / SQRT3];
  return [size, size];
}

/**
 * Hole centres relative to the centre of the available area: a square grid,
 * or for hexagons a honeycomb with alternate rows shifted by half a pitch
 * (one hole shorter) so every wall is the same thickness. The total is known
 * before the list is built, so a grid over the limit costs nothing.
 */
function holeGrid(pattern: CutPattern, size: number, spacing: number, spanA: number, spanB: number): { total: number; centres: () => Array<[number, number]> } {
  const [extA, extB] = holeExtent(pattern, size);
  const pitchA = extA + spacing;
  const pitchB = pattern === "hex" ? (pitchA * SQRT3) / 2 : extB + spacing;
  const na = spanA >= extA ? Math.floor((spanA - extA) / pitchA) + 1 : 0;
  const nb = spanB >= extB ? Math.floor((spanB - extB) / pitchB) + 1 : 0;
  const a0 = -((na - 1) * pitchA) / 2, b0 = -((nb - 1) * pitchB) / 2;
  if (pattern !== "hex") {
    return {
      total: na * nb,
      centres: () => {
        const list: Array<[number, number]> = [];
        for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) list.push([a0 + i * pitchA, b0 + j * pitchB]);
        return list;
      },
    };
  }
  const oddRows = Math.floor(nb / 2), evenRows = nb - oddRows;
  return {
    total: evenRows * na + oddRows * Math.max(0, na - 1),
    centres: () => {
      const list: Array<[number, number]> = [];
      for (let j = 0; j < nb; j++) {
        const odd = j & 1;
        for (let i = 0; i < (odd ? na - 1 : na); i++) list.push([a0 + i * pitchA + (odd ? pitchA / 2 : 0), b0 + j * pitchB]);
      }
      return list;
    },
  };
}

function signedArea(polygon: Vec2[]) {
  let area = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) area += polygon[j][0] * polygon[i][1] - polygon[i][0] * polygon[j][1];
  return area / 2;
}

/**
 * Perforates the solid with a grid of holes through `axis`: one cross-section
 * of every hole, extruded past both faces and subtracted once. Holes sit
 * inside the bounds minus the margin; a grid that would exceed the hole limit
 * cuts nothing and says so.
 */
export function patternCut(m: ManifoldModule, owner: Owner, solid: ManifoldSolid, p: OpParams<"pattern-cut">): DeformOutcome {
  const label = "Pattern cut";
  const box = solid.boundingBox();
  const axis = axisIndex(p.axis);
  // The two axes the grid spans: z uses (x, y), x uses (y, z), y uses (x, z).
  const [a, b] = axis === 2 ? [0, 1] : axis === 0 ? [1, 2] : [0, 2];
  const spanA = box.max[a] - box.min[a] - 2 * p.marginMm, spanB = box.max[b] - box.min[b] - 2 * p.marginMm;
  const grid = holeGrid(p.pattern, p.sizeMm, p.spacingMm, spanA, spanB);
  if (grid.total === 0) return unchanged([`${label}: no ${p.sizeMm} mm hole fits inside the shape with a ${p.marginMm} mm margin, so nothing was cut.`]);
  if (grid.total > PATTERN_CUT_MAX_HOLES) {
    return unchanged([`${label} would make ${count(grid.total)} holes; the limit is ${count(PATTERN_CUT_MAX_HOLES)}, so nothing was cut. Raise the hole size or the gap.`]);
  }
  // The prism is built in the XY plane and extruded along Z, then rotated onto the axis the way the hole op does:
  // rotate([0, 90, 0]) sends (u, v, h) to (h, v, -u) and rotate([-90, 0, 0]) sends it to (u, h, -v).
  const toPlane: (pa: number, pb: number) => Vec2 = axis === 2 ? (pa, pb) => [pa, pb] : axis === 0 ? (pa, pb) => [-pb, pa] : (pa, pb) => [pa, -pb];
  const ca = (box.min[a] + box.max[a]) / 2, cb = (box.min[b] + box.max[b]) / 2;
  const outline = holeOutline(p.pattern, p.sizeMm);
  const polygons: Vec2[][] = [];
  for (const [da, db] of grid.centres()) {
    const polygon = outline.map(([x, y]) => toPlane(ca + da + x, cb + db + y));
    if (signedArea(polygon) < 0) polygon.reverse();
    polygons.push(polygon);
  }
  const section = owner.keep(m.CrossSection.compose(polygons));
  const span = box.max[axis] - box.min[axis];
  // Past both faces by 1 mm so no faces are left coplanar.
  let cutter = owner.keep(section.extrude(span + 2));
  if (axis === 0) cutter = owner.keep(cutter.rotate([0, 90, 0]));
  else if (axis === 1) cutter = owner.keep(cutter.rotate([-90, 0, 0]));
  const shift: Vec3 = [0, 0, 0];
  shift[axis] = box.min[axis] - 1;
  cutter = owner.keep(cutter.translate(shift));
  return { ok: true, solid: solid.subtract(cutter), warnings: [] };
}
