// GENERATED from Depthue Studio (src/lib/studio/document.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Depthue Studio document model (schema 2).
 *
 * A document is a scene: an ordered list of nodes, each with a source (where
 * its geometry comes from), a non-destructive stack of operations, a
 * transform in millimetres and an appearance. Binary data (photos, depth
 * fields, imported meshes, masks) lives in assets, referenced by id, so the
 * document itself stays a small JSON value that is cheap to snapshot for
 * undo, to diff, to save as a revision and to hand to the copilot.
 *
 * Schema 1 was one relief per project (`LocalProject` in model.ts). Those
 * projects migrate to a document with a single relief node, see
 * `documentFromV1`. Nothing in schema 1 is lost: the recipe, the depth, the
 * photo and the cloud identifiers all carry over.
 */
import { z } from "zod";
import { DEFAULT_FONT } from "./fonts";
import { generatorAssetParams } from "./generators";
import { recipeSchema, DEFAULT_RECIPE, FIELD_SIZE, type LocalProject, type Recipe } from "./model";
import { IDENTITY_TRANSFORM, type Vec3 } from "./transform";

export const DOCUMENT_FORMAT = "depthue-studio-v2" as const;
export const DOCUMENT_SCHEMA = 2 as const;

// ---------------------------------------------------------------- assets

export const ASSET_KINDS = [
  /** A photo or artwork: PNG, JPEG or WebP. */
  "image",
  /** Row-major little-endian Float32 depth field, normalised 0..1, white raised. */
  "depth",
  /** A mesh file as uploaded: STL, OBJ, 3MF, GLB, PLY. */
  "mesh",
  /** A binary mask, one byte per pixel, 255 inside, used by extrude profiles. */
  "mask",
  /** An SVG document. */
  "svg",
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const assetMetaSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(ASSET_KINDS),
  name: z.string().max(200),
  mime: z.string().max(100),
  bytes: z.number().int().min(0),
  /** Pixel or sample dimensions where they apply (images, depth, masks). */
  width: z.number().int().min(1).optional(),
  height: z.number().int().min(1).optional(),
  /** The same bytes in private cloud storage, once uploaded. */
  cloudId: z.string().optional(),
  /** Where it came from, for the activity trail and for re-running jobs. */
  provenance: z
    .object({
      kind: z.enum(["upload", "cloud-depth", "image-to-3d", "background-removal", "edit", "sample", "migration", "terrain", "upscale", "adjust"]),
      jobId: z.string().optional(),
      provider: z.string().optional(),
      fromAssetId: z.string().optional(),
      /** The description a Text to 3D model was made from, so it can be read and generated again. */
      prompt: z.string().max(2000).optional(),
    })
    .optional(),
});
export type AssetMeta = z.infer<typeof assetMetaSchema>;

// ---------------------------------------------------------------- sources

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const mm = (min: number, max: number) => z.number().min(min).max(max);

export const transformSchema = z.object({
  position: vec3,
  rotation: vec3,
  scale: z.tuple([mm(0.001, 1000), mm(0.001, 1000), mm(0.001, 1000)]),
});

/** Filament painting settings: a photo as stacked colour layers (see painting.ts). */
export const paintingSchema = z.object({
  firstLayerMm: z.number().min(0.05).max(0.6),
  layerMm: z.number().min(0.04).max(0.4),
  baseLayers: z.number().int().min(1).max(60),
  maxLayers: z.number().int().min(2).max(250),
  gamma: z.number().min(0.3).max(3),
  filaments: z
    .array(
      z.object({
        name: z.string().max(40),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        td: z.number().min(0.1).max(20),
        start: z.number().int().min(1).max(250),
      }),
    )
    .min(1)
    .max(16),
});

export const reliefSourceSchema = z.object({
  kind: z.literal("relief"),
  recipe: recipeSchema,
  /** Set when the relief is a filament painting: depth comes from the photo's brightness through the stack. */
  painting: paintingSchema.optional(),
  /** Raw editable depth. Absent until a photo has been turned into depth. */
  depthAssetId: z.string().optional(),
  /** The photo the depth was made from. */
  sourceAssetId: z.string().optional(),
  width: z.number().int().min(16).max(4096),
  height: z.number().int().min(16).max(4096),
  /** The photo changed after the depth was made. */
  depthStale: z.boolean().optional(),
  /** Start one cloud depth job as soon as the editor opens, once. */
  autoDepth: z.boolean().optional(),
  /** Identifiers of the last cloud depth request, so a retry reuses its reservation. */
  cloudRequestKey: z.string().optional(),
  cloudRequestSource: z.string().optional(),
});

export const meshSourceSchema = z.object({
  kind: z.literal("mesh"),
  assetId: z.string(),
  /** Format of the asset bytes, from its file name. */
  format: z.enum(["stl", "obj", "3mf", "glb", "gltf", "ply"]),
  /** Unit the file was authored in. Converted to mm on import. */
  unit: z.enum(["mm", "cm", "m", "in"]).default("mm"),
  /** Up axis of the file. Converted to Z-up on import. */
  up: z.enum(["z", "y"]).default("z"),
  /** Which part of a multi-part file this node shows, by index. Absent: all parts merged. */
  part: z.number().int().min(0).optional(),
  /** Repair the mesh on import when it is not a closed solid. */
  repair: z.boolean().default(true),
});

export const primitiveSourceSchema = z.object({
  kind: z.literal("primitive"),
  shape: z.enum(["box", "cylinder", "sphere", "cone", "plate"]),
  params: z.object({
    widthMm: mm(0.1, 1000).default(20),
    depthMm: mm(0.1, 1000).default(20),
    heightMm: mm(0.1, 1000).default(20),
    radiusMm: mm(0.05, 500).default(10),
    radiusTopMm: mm(0, 500).default(0),
    /** Corner radius for a plate. */
    cornerMm: mm(0, 500).default(0),
    segments: z.number().int().min(3).max(512).default(96),
  }),
});

export const textProfileSchema = z.object({
  kind: z.literal("text"),
  text: z.string().min(1).max(120),
  /** Bundled licensed font identifier (see fonts.ts). Unknown ids fall back to the default face. */
  font: z.string().max(40).default(DEFAULT_FONT),
  /** Cap height in mm. */
  sizeMm: mm(1, 500).default(10),
  letterSpacing: z.number().min(-0.2).max(1).default(0),
  align: z.enum(["left", "center", "right"]).default("center"),
});

export const maskProfileSchema = z.object({
  kind: z.literal("mask"),
  /** A mask asset: one byte per pixel, 255 inside the shape. */
  assetId: z.string(),
  /** Pixel size in mm when the mask was rasterised. */
  mmPerPx: z.number().min(0.0001).max(100),
  /** Douglas-Peucker tolerance in pixels when tracing the outline. */
  simplifyPx: z.number().min(0).max(10).default(0.6),
  /** Smoothing passes on the traced outline. */
  smoothing: z.number().int().min(0).max(4).default(1),
});

export const extrudeSourceSchema = z.object({
  kind: z.literal("extrude"),
  profile: z.discriminatedUnion("kind", [textProfileSchema, maskProfileSchema]),
  heightMm: mm(0.1, 500).default(3),
  /** A plate under the shape so loose parts (dots on i, counters) stay attached. */
  base: z
    .object({
      shape: z.enum(["none", "rect", "rounded", "outline"]).default("none"),
      thicknessMm: mm(0.1, 100).default(2),
      marginMm: mm(0, 100).default(2),
      cornerMm: mm(0, 100).default(2),
    })
    .default({ shape: "none", thicknessMm: 2, marginMm: 2, cornerMm: 2 }),
  /** Cut the shape into the base instead of raising it. */
  engrave: z.boolean().default(false),
});

/**
 * Parametric code: a JavaScript function body run inside the kernel worker
 * with the Manifold API (`Manifold`, `CrossSection`) and the `params` object,
 * returning one Manifold. Like ManifoldCAD or OpenJSCAD, but inside a scene.
 */
export const scriptSourceSchema = z.object({
  kind: z.literal("script"),
  code: z.string().max(40_000),
  /** Named numbers exposed as sliders and to the copilot. */
  params: z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/), z.number()).default({}),
});

/**
 * A ready-made parametric part from the generator registry (generators.ts):
 * the registry entry's id and its params. Params are validated against the
 * entry's schema in the kernel; the document only guarantees the shape here
 * so a document from a newer version still opens.
 */
export const generatorSourceSchema = z.object({
  kind: z.literal("generator"),
  generator: z.string().min(1).max(40),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
});

export const nodeSourceSchema = z.discriminatedUnion("kind", [
  reliefSourceSchema,
  meshSourceSchema,
  primitiveSourceSchema,
  extrudeSourceSchema,
  scriptSourceSchema,
  generatorSourceSchema,
]);
export type NodeSource = z.infer<typeof nodeSourceSchema>;
export type GeneratorSource = z.infer<typeof generatorSourceSchema>;
export type ReliefSource = z.infer<typeof reliefSourceSchema>;
export type MeshSource = z.infer<typeof meshSourceSchema>;
export type PrimitiveSource = z.infer<typeof primitiveSourceSchema>;
export type ExtrudeSource = z.infer<typeof extrudeSourceSchema>;
export type ScriptSource = z.infer<typeof scriptSourceSchema>;

export const SCRIPT_EXAMPLE = `// params: width, height, depth, hole
const { width = 40, height = 20, depth = 6, hole = 4 } = params;
const body = Manifold.cube([width, height, depth]).translate([-width / 2, -height / 2, 0]);
const peg = Manifold.cylinder(depth + 2, hole / 2, hole / 2, 48).translate([width / 2 - hole, 0, -1]);
return body.subtract(peg);`;
export type NodeKind = NodeSource["kind"];

// ---------------------------------------------------------------- operations

/**
 * An operation in a node's stack. `params` is validated against the op's
 * schema in kernel/ops.ts; the document only guarantees the shape here so
 * old documents with unknown ops still parse (they are skipped with a
 * warning instead of failing to open).
 */
export const nodeOpSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1).max(40),
  enabled: z.boolean().default(true),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type NodeOp = z.infer<typeof nodeOpSchema>;

// ---------------------------------------------------------------- appearance

export const FINISHES = ["bronze", "silver", "clay", "resin", "pla", "wood", "glass"] as const;
export type Finish = (typeof FINISHES)[number];

export const appearanceSchema = z.object({
  /** Display colour. Printing colour for multi-colour 3MF export. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  finish: z.enum(FINISHES),
  opacity: z.number().min(0.05).max(1).default(1),
});
export type Appearance = z.infer<typeof appearanceSchema>;

export const FINISH_PRESETS: Record<Finish, { color: string; metalness: number; roughness: number; label: string }> = {
  bronze: { color: "#b89463", metalness: 0.75, roughness: 0.43, label: "Bronze" },
  silver: { color: "#c4c8ce", metalness: 0.8, roughness: 0.36, label: "Silver" },
  clay: { color: "#bfae9b", metalness: 0, roughness: 0.86, label: "Clay" },
  resin: { color: "#a3acb6", metalness: 0.1, roughness: 0.42, label: "Resin" },
  pla: { color: "#e9c79c", metalness: 0, roughness: 0.62, label: "PLA" },
  wood: { color: "#c9a06a", metalness: 0, roughness: 0.9, label: "Wood" },
  glass: { color: "#dbe7ee", metalness: 0.05, roughness: 0.1, label: "Glass" },
};

// ---------------------------------------------------------------- nodes

export const sceneNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  transform: transformSchema,
  source: nodeSourceSchema,
  ops: z.array(nodeOpSchema).default([]),
  appearance: appearanceSchema,
});
export type SceneNode = z.infer<typeof sceneNodeSchema>;

// ---------------------------------------------------------------- document

export const BED_PRESETS = [
  { id: "custom", name: "Custom", widthMm: 220, depthMm: 220, heightMm: 250 },
  { id: "bambu-a1-mini", name: "Bambu Lab A1 mini", widthMm: 180, depthMm: 180, heightMm: 180 },
  { id: "bambu-x1", name: "Bambu Lab X1 / P1 / A1", widthMm: 256, depthMm: 256, heightMm: 256 },
  { id: "prusa-mk4", name: "Prusa MK4 / MK4S", widthMm: 250, depthMm: 210, heightMm: 220 },
  { id: "prusa-mk3s", name: "Prusa MK3S", widthMm: 250, depthMm: 210, heightMm: 210 },
  { id: "prusa-core-one", name: "Prusa Core One", widthMm: 250, depthMm: 220, heightMm: 270 },
  { id: "prusa-xl", name: "Prusa XL", widthMm: 360, depthMm: 360, heightMm: 360 },
  { id: "bambu-h2d", name: "Bambu Lab H2D", widthMm: 350, depthMm: 320, heightMm: 325 },
  { id: "ender-3", name: "Creality Ender 3", widthMm: 220, depthMm: 220, heightMm: 250 },
  { id: "prusa-mini", name: "Prusa MINI", widthMm: 180, depthMm: 180, heightMm: 180 },
  { id: "resin-8k", name: "Resin 8K (Saturn 3 / Mars 4 class)", widthMm: 218, depthMm: 123, heightMm: 260 },
  { id: "laser-400", name: "Laser bed 400 x 400", widthMm: 400, depthMm: 400, heightMm: 50 },
  { id: "cnc-300", name: "CNC 300 x 180", widthMm: 300, depthMm: 180, heightMm: 45 },
] as const;

export const bedSchema = z.object({
  preset: z.string().default("custom"),
  widthMm: mm(10, 5000).default(220),
  depthMm: mm(10, 5000).default(220),
  heightMm: mm(1, 5000).default(250),
});
export type Bed = z.infer<typeof bedSchema>;

export const documentSchema = z.object({
  format: z.literal(DOCUMENT_FORMAT),
  schema: z.literal(DOCUMENT_SCHEMA),
  id: z.string().min(1),
  title: z.string().min(1).max(120),
  customer: z.string().max(120).default(""),
  notes: z.string().max(4000).default(""),
  units: z.literal("mm").default("mm"),
  nodes: z.array(sceneNodeSchema),
  assets: z.record(z.string(), assetMetaSchema),
  bed: bedSchema,
  /** Which workflow the document was started from; the editor opens its panels. */
  workflow: z.enum(["relief", "model", "print", "engrave"]).default("model"),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StudioDocument = z.infer<typeof documentSchema>;

/**
 * The document plus what the browser keeps about its relationship with the
 * cloud. Not part of the file format: a backup or a revision never carries it.
 */
export type DocumentStats = {
  /** World size of everything visible, in mm. */
  sizeMm: [number, number, number] | null;
  triangles: number;
  objects: number;
  /** Every visible object is a closed solid. */
  closed: boolean;
  /** Bytes of the files this document references. */
  bytes: number;
};

export type LocalDocument = StudioDocument & {
  cloudId?: string;
  cloudVersion?: number;
  dirty?: boolean;
  /** A PNG asset with the last viewport screenshot, for the project card. */
  thumbnailAssetId?: string;
  /** What the kernel last measured, saved with the thumbnail for the workspace home. */
  stats?: DocumentStats;
  /** Schema 1 project this document was migrated from, kept so it is migrated once. */
  migratedFrom?: string;
};

// ---------------------------------------------------------------- factories

export const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);

export function defaultAppearance(finish: Finish = "pla"): Appearance {
  return { color: FINISH_PRESETS[finish].color, finish, opacity: 1 };
}

export function createNode(
  name: string,
  source: NodeSource,
  options: Partial<Pick<SceneNode, "transform" | "appearance" | "ops" | "visible" | "locked">> = {},
): SceneNode {
  return {
    id: newId(),
    name,
    visible: options.visible ?? true,
    locked: options.locked ?? false,
    transform: options.transform ?? { ...IDENTITY_TRANSFORM, position: [...IDENTITY_TRANSFORM.position] as Vec3, rotation: [0, 0, 0], scale: [1, 1, 1] },
    source,
    ops: options.ops ?? [],
    appearance: options.appearance ?? defaultAppearance(source.kind === "relief" ? "bronze" : "pla"),
  };
}

export function createDocument(title: string, options: Partial<Pick<StudioDocument, "customer" | "notes" | "workflow" | "bed">> = {}): LocalDocument {
  const now = new Date().toISOString();
  const preset = BED_PRESETS[2];
  return {
    format: DOCUMENT_FORMAT,
    schema: DOCUMENT_SCHEMA,
    id: newId(),
    title: title.trim() || "Untitled",
    customer: options.customer ?? "",
    notes: options.notes ?? "",
    units: "mm",
    nodes: [],
    assets: {},
    bed: options.bed ?? { preset: preset.id, widthMm: preset.widthMm, depthMm: preset.depthMm, heightMm: preset.heightMm },
    workflow: options.workflow ?? "model",
    createdAt: now,
    updatedAt: now,
    dirty: true,
  };
}

export function reliefNode(recipe: Recipe = DEFAULT_RECIPE, name = "Relief"): SceneNode {
  return createNode(
    name,
    { kind: "relief", recipe: { ...recipe }, width: FIELD_SIZE, height: FIELD_SIZE },
    { appearance: defaultAppearance(recipe.material) },
  );
}

// ---------------------------------------------------------------- helpers

export const nodeById = (doc: StudioDocument, id: string) => doc.nodes.find((n) => n.id === id);

/** Asset ids a document references, for garbage collection and uploads. */
export function referencedAssets(doc: StudioDocument & { thumbnailAssetId?: string }): Set<string> {
  const ids = new Set<string>();
  if (doc.thumbnailAssetId) ids.add(doc.thumbnailAssetId);
  for (const node of doc.nodes) {
    const s = node.source;
    if (s.kind === "relief") {
      if (s.depthAssetId) ids.add(s.depthAssetId);
      if (s.sourceAssetId) ids.add(s.sourceAssetId);
    } else if (s.kind === "mesh") ids.add(s.assetId);
    else if (s.kind === "extrude" && s.profile.kind === "mask") ids.add(s.profile.assetId);
    else if (s.kind === "generator")
      for (const key of generatorAssetParams(s.generator)) {
        const value = s.params[key];
        if (typeof value === "string" && value) ids.add(value);
      }
  }
  return ids;
}

/** Nodes that an op on `node` depends on (boolean tools), in document order. */
export function nodeDependencies(doc: StudioDocument, node: SceneNode): SceneNode[] {
  const out: SceneNode[] = [];
  for (const op of node.ops) {
    if (!op.enabled) continue;
    const other = typeof op.params.withNodeId === "string" ? nodeById(doc, op.params.withNodeId) : undefined;
    if (other && other.id !== node.id && !out.includes(other)) out.push(other);
  }
  return out;
}

/** Nodes consumed as a boolean tool by another node, hidden from the plate by default. */
export function consumedNodeIds(doc: StudioDocument): Set<string> {
  const ids = new Set<string>();
  for (const node of doc.nodes)
    for (const op of node.ops)
      if (op.enabled && op.type === "boolean" && typeof op.params.withNodeId === "string") ids.add(op.params.withNodeId);
  return ids;
}

/** Parse and validate a document, dropping unknown ops with a note. */
export function parseDocument(value: unknown): { document: StudioDocument; warnings: string[] } {
  const document = documentSchema.parse(value);
  return { document, warnings: [] };
}

// ---------------------------------------------------------------- migration

/**
 * Schema 1 project to schema 2 document. The depth field and the photo are
 * returned as assets to store; the caller writes them before the document.
 */
export function documentFromV1(project: LocalProject): {
  document: LocalDocument;
  blobs: Array<{ meta: AssetMeta; blob: Blob }>;
} {
  const blobs: Array<{ meta: AssetMeta; blob: Blob }> = [];
  const assets: Record<string, AssetMeta> = {};
  let depthAssetId: string | undefined;
  let sourceAssetId: string | undefined;
  const hasDepth = project.depth.some((v) => v > 0);
  if (hasDepth) {
    depthAssetId = newId();
    const bytes = new Uint8Array(project.depth.byteLength);
    bytes.set(new Uint8Array(project.depth.buffer as ArrayBuffer, project.depth.byteOffset, project.depth.byteLength));
    const meta: AssetMeta = {
      id: depthAssetId,
      kind: "depth",
      name: "editable-depth.f32",
      mime: "application/octet-stream",
      bytes: bytes.byteLength,
      width: project.width,
      height: project.height,
      cloudId: project.rawDepthAssetId,
      provenance: { kind: "migration" },
    };
    assets[depthAssetId] = meta;
    blobs.push({ meta, blob: new Blob([bytes], { type: meta.mime }) });
  }
  if (project.source) {
    sourceAssetId = newId();
    const meta: AssetMeta = {
      id: sourceAssetId,
      kind: "image",
      name: "source-image",
      mime: project.source.type || "image/png",
      bytes: project.source.size,
      cloudId: project.sourceAssetId,
      provenance: { kind: "migration" },
    };
    assets[sourceAssetId] = meta;
    blobs.push({ meta, blob: project.source });
  }
  const node = createNode(
    project.title || "Relief",
    {
      kind: "relief",
      recipe: project.recipe,
      depthAssetId,
      sourceAssetId,
      width: project.width,
      height: project.height,
      depthStale: project.depthStale,
      autoDepth: project.autoDepth,
      cloudRequestKey: project.cloudRequestKey,
      cloudRequestSource: project.cloudRequestSource,
    },
    { appearance: defaultAppearance(project.recipe.material) },
  );
  const document: LocalDocument = {
    ...createDocument(project.title, { customer: project.customer, notes: project.notes, workflow: "relief" }),
    id: project.id,
    nodes: [node],
    assets,
    createdAt: project.updatedAt,
    updatedAt: project.updatedAt,
    cloudId: project.cloudId,
    cloudVersion: project.cloudVersion,
    dirty: project.dirty,
    migratedFrom: project.id,
  };
  return { document, blobs };
}

/**
 * The single relief of a document, for the schema 1 cloud revision format and
 * the proof portal. Null when the document is not exactly one relief.
 */
export function soleRelief(doc: StudioDocument): (SceneNode & { source: ReliefSource }) | null {
  const reliefs = doc.nodes.filter((n): n is SceneNode & { source: ReliefSource } => n.source.kind === "relief");
  return reliefs.length === 1 && doc.nodes.length === 1 ? reliefs[0] : null;
}
