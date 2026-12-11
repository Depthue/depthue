// GENERATED from Depthue Studio (src/lib/studio/kernel/protocol.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Messages between the editor and the kernel worker. Every request carries an
 * id; the worker answers with one `result` or `error` for that id, with any
 * number of `progress` messages before it.
 */
import type { SceneNode, Bed } from "../document";
import type { SliceOutline } from "../analysis";
import type { EstimateResult, EstimateSettings, EvaluatedNode, ExportRequestOptions, ExportResult, HeightmapOptions, OutlineOptions, OutlineResult, Placement, PrintReport, TriMesh } from "./types";

export type AssetPayload = {
  id: string;
  kind: "image" | "depth" | "mesh" | "mask" | "svg";
  name: string;
  mime: string;
  bytes: ArrayBuffer;
  width?: number;
  height?: number;
  /** Format hint for mesh assets, from the file name. */
  format?: string;
};

export type KernelRequest =
  | { id: number; type: "ping" }
  | { id: number; type: "load-asset"; asset: AssetPayload }
  | { id: number; type: "drop-asset"; assetId: string }
  | {
      id: number;
      type: "evaluate";
      /** Every node in the document, so boolean tools can be resolved. */
      nodes: SceneNode[];
      /** Which nodes need a result. Default: every visible node. */
      only?: string[];
      /** Hashes the editor already holds; matching results come back without a mesh. */
      known?: Record<string, string>;
    }
  | { id: number; type: "analyze"; nodes: SceneNode[]; nodeId: string; placement: Placement; bed: Bed; densityGcm3: number; minWallMm?: number }
  | { id: number; type: "export"; nodes: SceneNode[]; placements: Placement[]; options: ExportRequestOptions; stem: string }
  | { id: number; type: "heightmap"; nodes: SceneNode[]; nodeId: string; placement: Placement; options: HeightmapOptions }
  | { id: number; type: "mesh-bytes"; nodes: SceneNode[]; nodeId: string; placement: Placement; format: "glb" | "stl" }
  | { id: number; type: "outline"; nodes: SceneNode[]; nodeId: string; placement: Placement; options: OutlineOptions }
  | { id: number; type: "estimate"; nodes: SceneNode[]; nodeId: string; placement: Placement; settings: EstimateSettings }
  /** Cross-section of one placed node at a height, for the viewport's layer view. */
  | { id: number; type: "slice"; nodes: SceneNode[]; nodeId: string; placement: Placement; zMm: number }
  | { id: number; type: "cancel"; target: number };

export type EvaluateResult = {
  /** Fresh results, with meshes. */
  results: EvaluatedNode[];
  /** Nodes whose hash matched `known`; the editor keeps what it has. */
  unchanged: string[];
  /** Nodes that could not be evaluated, with the reason, so the scene still shows the rest. */
  failed: Array<{ nodeId: string; message: string }>;
};

export type KernelResponse =
  | { id: number; type: "progress"; step: string; fraction?: number }
  | { id: number; type: "result"; result: unknown }
  | { id: number; type: "error"; message: string };

/** Result payloads by request type, for the typed client. */
export type KernelResults = {
  ping: { ready: true; manifoldVersion: string };
  "load-asset": { assetId: string; summary: string; width?: number; height?: number; triangles?: number; parts?: string[] };
  "drop-asset": { dropped: boolean };
  evaluate: EvaluateResult;
  analyze: PrintReport;
  export: ExportResult;
  heightmap: { bytes: Uint8Array; widthPx: number; heightPx: number; mime: "image/png" };
  "mesh-bytes": { bytes: Uint8Array; mime: string; triangles: number };
  outline: OutlineResult;
  estimate: EstimateResult;
  slice: SliceOutline;
  cancel: { cancelled: boolean };
};

/** Buffers to move rather than copy when posting a message. */
export function transferablesOf(value: unknown, out: ArrayBuffer[] = []): ArrayBuffer[] {
  if (!value || typeof value !== "object") return out;
  if (ArrayBuffer.isView(value)) {
    const buffer = (value as ArrayBufferView).buffer;
    if (buffer instanceof ArrayBuffer && !out.includes(buffer)) out.push(buffer);
    return out;
  }
  if (value instanceof ArrayBuffer) {
    if (!out.includes(value)) out.push(value);
    return out;
  }
  for (const child of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) transferablesOf(child, out);
  return out;
}

export type { TriMesh };
