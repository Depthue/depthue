// GENERATED from Depthue Studio (src/lib/studio/kernel/types.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Types shared by the geometry kernel, the editor and the copilot.
 *
 * The kernel is a Web Worker (kernel.worker.ts) that owns the Manifold WASM
 * instance, the parsed assets and a cache of evaluated nodes. Everything it
 * returns is plain data with transferable buffers, so the UI thread never
 * blocks on geometry.
 */
import type { Bounds, Mat4 } from "../transform";

/** Indexed triangle mesh in millimetres, Z-up, counter-clockwise from outside. */
export type TriMesh = {
  positions: Float32Array;
  indices: Uint32Array;
  /** Per-vertex normals when the kernel computed them (smooth shading). */
  normals?: Float32Array;
};

export type MeshReport = {
  triangles: number;
  vertices: number;
  /** Manifold accepted the mesh as a closed, oriented solid. */
  manifold: boolean;
  /** Manifold's status for the evaluated solid, "NoError" when manifold. */
  status: string;
  /** The source was not a closed solid and the kernel repaired it before use. */
  repaired: boolean;
  volumeMm3: number;
  areaMm2: number;
  /** Separate closed shells in the result. */
  shells: number;
  genus: number | null;
  /** Independent edge check on the output triangles. */
  openEdges: number;
  /** Holes: separate loops of open edges. Counted only for a mesh that is not a closed solid. */
  holes?: number;
  nonManifoldEdges: number;
  inconsistentEdges: number;
  degenerate: number;
};

export type EvaluatedNode = {
  nodeId: string;
  /** Content hash of source, ops, assets and dependencies. Same hash, same mesh. */
  hash: string;
  mesh: TriMesh;
  /** Local bounds, before the node transform. */
  bounds: Bounds;
  report: MeshReport;
  warnings: string[];
  /** Kernel time for this node. */
  ms: number;
};

/** Printability analysis of one node at its world transform. */
export type PrintReport = {
  nodeId: string;
  bounds: Bounds;
  sizeMm: [number, number, number];
  fitsBed: boolean;
  bedNotes: string[];
  /** Fraction of the surface area facing down steeper than 45 degrees from vertical. */
  overhangFraction: number;
  overhangAreaMm2: number;
  /** Area resting within 0.2 mm of the lowest point, a proxy for bed adhesion. */
  footprintMm2: number;
  /** Narrowest wall the kernel could measure, or null when it could not. */
  thinWallMm: number | null;
  /** Approximate mass at the given density, grams. */
  massG: number;
  densityGcm3: number;
  volumeMm3: number;
  manifold: boolean;
  shells: number;
  /** The wall limit the thin wall check used, millimetres. */
  minWallMm?: number;
  issues: Array<{ level: "ok" | "warn" | "error"; title: string; detail: string }>;
};

export type ExportFormat = "stl" | "3mf" | "obj" | "glb" | "ply";

export type ExportRequestOptions = {
  format: ExportFormat;
  /** One file with every selected node, or one file per node in a zip. */
  combine: boolean;
  /** Apply world transforms (default) or export each node in local space. */
  world: boolean;
  /** STL as text instead of binary. */
  ascii?: boolean;
  /** Keep colours as 3MF materials for multicolour printing. */
  colors?: boolean;
};

export type ExportResult = {
  name: string;
  mime: string;
  bytes: Uint8Array;
  triangles: number;
  files: number;
  notes: string[];
};

/** A node's world placement, passed with export and analysis requests. */
export type Placement = { nodeId: string; matrix: Mat4 };

/** Height map export of a node seen from above, for laser and CNC workflows. */
export type HeightmapOptions = {
  widthPx: number;
  heightPx: number;
  /** Highest point white (relief, lithophane) or lowest point white (engrave). */
  invert: boolean;
  bitDepth: 8 | 16;
};

/** The top-view outline of a node as 2D paths, for laser cutting and CNC. */
export type OutlineOptions = {
  format: "svg" | "dxf";
  /** Simplification tolerance in mm. */
  simplifyMm: number;
  /** Include holes (inner contours). */
  holes: boolean;
};

export type OutlineResult = {
  name: string;
  mime: string;
  bytes: Uint8Array;
  contours: number;
  /** Width and height of the outline in mm. */
  sizeMm: [number, number];
};

/** Slicer-style print estimate from the mesh alone, before a slicer runs. */
export type EstimateSettings = {
  layerMm: number;
  nozzleMm: number;
  /** Shell count and infill fraction decide how much of the volume is printed. */
  walls: number;
  infill: number;
  /** Average print speed in mm/s, used with the extruded length. */
  speedMms: number;
  densityGcm3: number;
  pricePerKg: number;
};

export type EstimateResult = {
  nodeId: string;
  layers: number;
  heightMm: number;
  /** Plastic actually extruded after walls and infill, in cm3. */
  materialCm3: number;
  materialG: number;
  filamentM: number;
  /** Rough print time in minutes. */
  minutes: number;
  cost: number;
  /** Per-layer outline lengths sampled from the slice, for the layer preview. */
  sample: Array<{ zMm: number; perimeterMm: number; areaMm2: number }>;
  notes: string[];
};
