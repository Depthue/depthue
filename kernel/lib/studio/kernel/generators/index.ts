// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/index.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Generators in the kernel: the registry entry's params become one closed
 * solid. Each generator is a file in this folder exporting a build function;
 * this module validates the params, hands the builder a context (the Manifold
 * module, a scope for intermediates, the loaded assets, warnings, progress
 * and abort hooks) and checks the result is a closed solid with volume.
 *
 * Builders throw a plain KernelError for settings that cannot build and push
 * a warning when a combination merely degrades (a wall thinner than a nozzle,
 * an engraving capped so it does not cut through).
 */
import type { Vec2 } from "manifold-3d/manifold";
import type { GeneratorSource } from "../../document";
import { GENERATORS, generatorById, generatorParamMeta, isGeneratorId, parseGeneratorParams, type GeneratorId, type GeneratorParamsOf } from "../../generators";
import { describeIssue } from "../ops";
import { abortError, checkAbort, KernelError, Scope, statusMessage, yieldToEvents, type LoadedAsset } from "../evaluate";
import type { ManifoldModule, ManifoldSolid } from "../manifold";
import { buildVase } from "./vase";
import { buildGear } from "./gear";
import { buildKeychain } from "./keychain";
import { buildQr } from "./qr";
import { buildBox } from "./box";
import { buildSign } from "./sign";
import { buildGridfinity } from "./gridfinity";
import { buildOrnament } from "./ornament";

export type GeneratorHooks = {
  progress?: (name: string, fraction?: number) => void;
  signal?: AbortSignal;
};

/** What a builder gets. `params` are validated against the registry schema. */
export type GeneratorContext<T extends GeneratorId = GeneratorId> = {
  m: ManifoldModule;
  params: GeneratorParamsOf<T>;
  /** Owns every intermediate; the builder returns the one solid it wants kept. */
  scope: Scope;
  assets: ReadonlyMap<string, LoadedAsset>;
  warnings: string[];
  progress: (name: string, fraction?: number) => void;
  signal?: AbortSignal;
  /** Throws an AbortError when the evaluation was cancelled. */
  checkAbort: () => void;
  /** Lets a queued cancel through between synchronous steps. */
  yield: () => Promise<void>;
};

type Builder<T extends GeneratorId> = (ctx: GeneratorContext<T>) => Promise<ManifoldSolid> | ManifoldSolid;

const BUILDERS: { [K in GeneratorId]: Builder<K> } = {
  vase: buildVase,
  gear: buildGear,
  keychain: buildKeychain,
  ornament: buildOrnament,
  qr: buildQr,
  box: buildBox,
  sign: buildSign,
  gridfinity: buildGridfinity,
};

export type GeneratorResult = { solid: ManifoldSolid; warnings: string[] };

/**
 * Builds a generator node's solid. The returned solid is owned by the caller
 * (the kernel's source cache); everything else the builder made is freed.
 */
export async function buildGenerator(m: ManifoldModule, source: GeneratorSource, assets: ReadonlyMap<string, LoadedAsset>, hooks: GeneratorHooks = {}): Promise<GeneratorResult> {
  const definition = generatorById(source.generator);
  if (!definition || !isGeneratorId(source.generator)) throw new KernelError(`This version has no "${source.generator}" generator.`);
  const id = source.generator;
  let params: GeneratorParamsOf<typeof id>;
  try {
    params = parseGeneratorParams(id, source.params);
  } catch (error) {
    // Name the field and the fix; "invalid settings" stays for anyone matching on it.
    throw new KernelError(`The ${definition.label} has invalid settings. ${describeIssue(definition.label, error, (key) => generatorParamMeta(id, key)).replace(`${definition.label}: `, "")}`);
  }
  const scope = new Scope();
  const warnings: string[] = [];
  try {
    checkAbort(hooks.signal);
    const ctx: GeneratorContext<typeof id> = {
      m,
      params,
      scope,
      assets,
      warnings,
      progress: (name, fraction) => hooks.progress?.(name, fraction),
      signal: hooks.signal,
      checkAbort: () => checkAbort(hooks.signal),
      yield: yieldToEvents,
    };
    const builder = BUILDERS[id] as Builder<typeof id>;
    const solid = await builder(ctx);
    if (hooks.signal?.aborted) {
      solid.delete();
      throw abortError();
    }
    const status = solid.status();
    if (status !== "NoError") {
      solid.delete();
      throw new KernelError(`The ${definition.label} is not a closed solid. ${statusMessage(status)}`);
    }
    if (solid.isEmpty() || !(solid.volume() > 0)) {
      solid.delete();
      throw new KernelError(`The ${definition.label} has no volume. Check its dimensions.`);
    }
    // The builder may have registered the result with the scope; the caller owns it now.
    scope.release(solid);
    return { solid, warnings };
  } finally {
    scope.dispose();
  }
}

/** Asset ids a generator source uses, from the registry's assetParams. */
export function generatorAssetIds(source: GeneratorSource): string[] {
  const definition = generatorById(source.generator);
  if (!definition?.assetParams) return [];
  return definition.assetParams.map((key) => source.params[key]).filter((v): v is string => typeof v === "string" && v.length > 0);
}

// ---------------------------------------------------------------- shared 2D helpers

const fmt = (n: number) => Number(n.toFixed(2)).toString();
export { fmt };

/** Segments for a full circle of the given radius: chords of about 0.5 mm, at least 32, at most 256. */
export const circleSegments = (radius: number) => Math.max(32, Math.min(256, 4 * Math.ceil((2 * Math.PI * radius) / 0.5 / 4)));

/** Round segment count for a corner of the given radius. */
export const roundSegments = (radius: number) => Math.max(8, Math.min(64, Math.ceil(radius * 6) * 4));

/**
 * A counter-clockwise rectangle centred on the origin with a radius per
 * corner (bottom right, top right, top left, bottom left), as one polygon.
 */
export function roundedRectCorners(width: number, height: number, radii: [number, number, number, number]): Vec2[] {
  const hw = width / 2, hh = height / 2;
  const limit = Math.min(hw, hh);
  const rs = radii.map((r) => Math.max(0, Math.min(r, limit)));
  const out: Vec2[] = [];
  const corners: Array<[number, number, number]> = [
    [hw, -hh, -Math.PI / 2],
    [hw, hh, 0],
    [-hw, hh, Math.PI / 2],
    [-hw, -hh, Math.PI],
  ];
  corners.forEach(([x, y, start], index) => {
    const r = rs[index];
    if (r <= 1e-6) {
      out.push([x, y]);
      return;
    }
    const cx = x - Math.sign(x) * r, cy = y - Math.sign(y) * r;
    const n = Math.max(4, roundSegments(r) / 4);
    for (let i = 0; i <= n; i++) {
      const a = start + (i / n) * (Math.PI / 2);
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  });
  return out;
}

/** A counter-clockwise rounded rectangle centred on the origin, as one polygon. */
export const roundedRect = (width: number, height: number, radius: number): Vec2[] => roundedRectCorners(width, height, [radius, radius, radius, radius]);

/** A counter-clockwise heart of the given width and height, centred on its bounds. */
export function heart(width: number, height: number): Vec2[] {
  const n = 120;
  const raw: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    raw.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
  }
  const b = polygonBounds([raw]);
  const sx = width / (b.max[0] - b.min[0]), sy = height / (b.max[1] - b.min[1]);
  const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
  // The parametric heart runs clockwise; reverse it so the polygon is counter-clockwise.
  return raw.map(([x, y]) => [(x - cx) * sx, (y - cy) * sy] as Vec2).reverse();
}

/** Polygons to a CrossSection with the non-zero rule, so single outlines of either orientation work. Owned by the caller. */
export function sectionOf(m: ManifoldModule, polygons: Vec2[][], rule: "NonZero" | "Positive" | "EvenOdd" = "NonZero") {
  return new m.CrossSection(polygons, rule);
}

/** A counter-clockwise ellipse centred on the origin. */
export function ellipse(width: number, height: number): Vec2[] {
  const n = circleSegments(Math.max(width, height) / 2);
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [(width / 2) * Math.cos(a), (height / 2) * Math.sin(a)] as Vec2;
  });
}

/** A counter-clockwise circle. */
export function circle(radius: number, cx = 0, cy = 0): Vec2[] {
  const n = circleSegments(radius);
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] as Vec2;
  });
}

/** Bounds of a set of polygons. */
export function polygonBounds(polygons: Vec2[][]): { min: Vec2; max: Vec2 } {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const loop of polygons)
    for (const [x, y] of loop) {
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
    }
  return { min, max };
}

export const translatePolygons = (polygons: Vec2[][], dx: number, dy: number): Vec2[][] => polygons.map((loop) => loop.map(([x, y]) => [x + dx, y + dy] as Vec2));
export const scalePolygons = (polygons: Vec2[][], s: number): Vec2[][] => polygons.map((loop) => loop.map(([x, y]) => [x * s, y * s] as Vec2));

/** The registry entry's label, for messages. */
export const labelOf = (id: GeneratorId) => GENERATORS[id].label;
