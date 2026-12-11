// GENERATED from Depthue Studio (src/lib/studio/kernel/export.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * File output for the kernel: STL, OBJ, GLB, PLY and 3MF through the
 * converter's writers, height maps from a top-down depth buffer, top-view
 * outlines as SVG or DXF for laser and CNC work, and single node bytes for
 * previews and the proof portal.
 */
import { zipSync, zlibSync } from "fflate";
import { writeDxf } from "@/lib/dxf-write";
import { trianglesToStl } from "@/lib/mesh";
import { exportParts, safeName, MIME, type ExportPart, type Layout } from "@/lib/mesh-export";
import { outermost, regionLoops, regionsBounds, silhouette, VIEW_FRAMES, type Loop, type Region } from "@/lib/slice";
import { writeThreeMf } from "@/lib/threemf";
import { loopsToPathData, regionsFromLoops, simplifyLoop } from "@/lib/vector";
import type { SceneNode } from "../document";
import { png16 } from "../files";
import { boundsOfPositions, determinant3, transformPositions, IDENTITY_MAT4, type Mat4 } from "../transform";
import { Kernel, KernelError } from "./evaluate";
import type { KernelResults } from "./protocol";
import type { EvaluatedNode, ExportRequestOptions, ExportResult, HeightmapOptions, OutlineOptions, OutlineResult, Placement } from "./types";

const LAYOUT: Layout = { height: null, onPlate: false, spread: false };

type Hooks = { progress?(step: string, fraction?: number): void; signal?: AbortSignal };

/** Triangle soup of an evaluated mesh under a matrix, wound outward even when the matrix mirrors. */
export function soupUnder(evaluated: EvaluatedNode, matrix: Mat4): Float32Array {
  const positions = matrix === IDENTITY_MAT4 ? evaluated.mesh.positions : transformPositions(matrix, evaluated.mesh.positions);
  const flip = determinant3(matrix) < 0;
  const indices = evaluated.mesh.indices;
  const out = new Float32Array(indices.length * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const corners = flip ? [indices[t], indices[t + 2], indices[t + 1]] : [indices[t], indices[t + 1], indices[t + 2]];
    for (let k = 0; k < 3; k++) {
      const v = corners[k] * 3;
      out[t * 3 + k * 3] = positions[v];
      out[t * 3 + k * 3 + 1] = positions[v + 1];
      out[t * 3 + k * 3 + 2] = positions[v + 2];
    }
  }
  return out;
}

/** Triangle soup of one evaluated node, in world or local space, wound outward. */
export async function soupOf(kernel: Kernel, nodes: SceneNode[], placement: Placement, world: boolean, hooks: Hooks) {
  const { evaluated } = await kernel.evaluateOne(nodes, placement.nodeId, hooks);
  return { triangles: soupUnder(evaluated, world ? placement.matrix : IDENTITY_MAT4), evaluated };
}

const extensionOf = (format: ExportRequestOptions["format"]) => format;

function uniqueName(used: Map<string, number>, base: string, ext: string) {
  const n = (used.get(base) ?? 0) + 1;
  used.set(base, n);
  return `${base}${n > 1 ? `-${n}` : ""}.${ext}`;
}

/** An object that holds no triangles: nothing would print or cut, so no file is made for it. */
export const emptyObjectText = (name: string) => `${name} has no triangles, so there is nothing to export. Delete it, or import the file again.`;

export async function exportNodes(kernel: Kernel, nodes: SceneNode[], placements: Placement[], options: ExportRequestOptions, stem: string, hooks: Hooks = {}): Promise<ExportResult> {
  if (!placements.length) throw new KernelError("Select at least one object to export.");
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parts: Array<ExportPart & { color: string }> = [];
  const notes: string[] = [];
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    const node = byId.get(placement.nodeId);
    if (!node) throw new KernelError("One of the selected objects no longer exists. Close Export and try again.");
    hooks.progress?.(`Preparing ${node.name}`, i / placements.length);
    const { triangles, evaluated } = await soupOf(kernel, nodes, placement, options.world, hooks);
    // An empty object is left out with a note; an export with nothing in it is refused before any charge
    // (the editor charges only for a file that was made: chargeAfter).
    if (!triangles.length) {
      notes.push(`${node.name} has no triangles and was left out.`);
      continue;
    }
    if (!evaluated.report.manifold) notes.push(`${node.name} is not a closed solid. Repair it before printing.`);
    parts.push({ name: node.name, triangles, unit: "mm", up: "z", group: i, color: node.appearance.color });
  }
  if (!parts.length) throw new KernelError(placements.length === 1 ? emptyObjectText(byId.get(placements[0].nodeId)?.name ?? "This object") : "These objects have no triangles, so there is nothing to export. Delete them, or import the files again.");
  const base = safeName(stem);
  const triangles = parts.reduce((n, p) => n + p.triangles.length / 9, 0);
  hooks.progress?.("Writing the file", 0.9);

  if (options.format === "3mf" && options.colors) {
    // writeThreeMf writes one base material per object, so every node keeps its colour.
    const bytes = writeThreeMf(
      parts.map((p) => ({ name: p.name, triangles: p.triangles, color: p.color })),
      stem,
    );
    notes.push("Each object keeps its display colour as a 3MF material.");
    return { name: `${base}.3mf`, mime: MIME["3mf"], bytes, triangles, files: 1, notes };
  }

  const exportOptions = {
    format: options.format,
    layout: LAYOUT,
    stl: { ascii: options.ascii ?? false, separate: false },
    obj: { normals: false, unit: "mm" as const, up: "z" as const },
  };

  if (options.combine || parts.length === 1) {
    const result = await exportParts(parts, exportOptions, stem);
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    return { name: result.name, mime: result.blob.type || MIME[options.format], bytes, triangles: result.triangles, files: 1, notes: [...notes, ...result.notes] };
  }

  const files: Record<string, Uint8Array> = {};
  const used = new Map<string, number>();
  for (const part of parts) {
    const result = await exportParts([part], exportOptions, part.name);
    notes.push(...result.notes.filter((n) => !notes.includes(n)));
    files[uniqueName(used, safeName(part.name), extensionOf(options.format))] = new Uint8Array(await result.blob.arrayBuffer());
  }
  return { name: `${base}-${options.format}.zip`, mime: MIME.zip, bytes: zipSync(files), triangles, files: parts.length, notes };
}

/** Minimal 8-bit grayscale PNG. */
function png8(field: Float32Array, width: number, height: number): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(out.length - 4, crc(out.subarray(4, out.length - 4)));
    return out;
  };
  const header = new Uint8Array(13);
  const h = new DataView(header.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = 0; // grayscale
  const raw = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = Math.round(Math.min(1, Math.max(0, field[y * width + x])) * 255);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Height of the node seen from above, as a PNG the size the caller asked
 * for. The image spans the node's XY bounds, row 0 is +Y, and the highest
 * point is white (or black when inverted).
 */
export async function heightmap(kernel: Kernel, nodes: SceneNode[], nodeId: string, placement: Placement, options: HeightmapOptions, hooks: Hooks = {}): Promise<KernelResults["heightmap"]> {
  const W = Math.max(1, Math.min(8192, Math.round(options.widthPx)));
  const H = Math.max(1, Math.min(8192, Math.round(options.heightPx)));
  const { triangles } = await soupOf(kernel, nodes, placement, true, hooks);
  if (!triangles.length) throw new KernelError(emptyObjectText(nodes.find((n) => n.id === nodeId)?.name ?? "This object"));
  hooks.progress?.("Rendering height", 0.5);
  const bounds = boundsOfPositions(triangles);
  const sizeX = bounds.max[0] - bounds.min[0] || 1;
  const sizeY = bounds.max[1] - bounds.min[1] || 1;
  const minZ = bounds.min[2], range = bounds.max[2] - minZ || 1;
  const sx = sizeX / W, sy = sizeY / H;
  const depth = new Float32Array(W * H).fill(-Infinity);
  for (let t = 0; t < triangles.length; t += 9) {
    const ax = (triangles[t] - bounds.min[0]) / sx, ay = (bounds.max[1] - triangles[t + 1]) / sy, az = triangles[t + 2];
    const bx = (triangles[t + 3] - bounds.min[0]) / sx, by = (bounds.max[1] - triangles[t + 4]) / sy, bz = triangles[t + 5];
    const cx = (triangles[t + 6] - bounds.min[0]) / sx, cy = (bounds.max[1] - triangles[t + 7]) / sy, cz = triangles[t + 8];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let py = y0; py <= y1; py++) {
      const y = py + 0.5;
      for (let px = x0; px <= x1; px++) {
        const x = px + 0.5;
        let w0 = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area;
        let w1 = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area;
        let w2 = 1 - w0 - w1;
        const tol = -1e-4;
        if (w0 < tol || w1 < tol || w2 < tol) continue;
        w0 = Math.max(0, w0);
        w1 = Math.max(0, w1);
        w2 = Math.max(0, w2);
        const z = w0 * az + w1 * bz + w2 * cz;
        const i = py * W + px;
        if (z > depth[i]) depth[i] = z;
      }
    }
  }
  const field = new Float32Array(W * H);
  for (let i = 0; i < field.length; i++) {
    const v = depth[i] === -Infinity ? 0 : (depth[i] - minZ) / range;
    field[i] = options.invert ? 1 - v : v;
  }
  hooks.progress?.("Encoding PNG", 0.9);
  const bytes = options.bitDepth === 16 ? png16(field, W, H) : png8(field, W, H);
  return { bytes, widthPx: W, heightPx: H, mime: "image/png" };
}

const num = (n: number) => {
  const s = n.toFixed(3);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
};
const escapeXml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/**
 * The node's outline seen from above, at its placement, as a true-size SVG
 * or an R12 DXF in millimetres. A closed solid is projected exactly through
 * Manifold; a raw mesh is rasterised and traced (`silhouette`), accurate to
 * about the simplification tolerance. The drawing's origin is the outline's
 * bottom-left corner, y up on the plate.
 */
export async function outline(kernel: Kernel, nodes: SceneNode[], nodeId: string, placement: Placement, options: OutlineOptions, hooks: Hooks = {}): Promise<OutlineResult> {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) throw new KernelError("This object no longer exists. Select another object.");
  if (options.format !== "svg" && options.format !== "dxf") throw new KernelError("The outline format must be svg or dxf.");
  const simplify = Number.isFinite(options.simplifyMm) ? Math.min(10, Math.max(0, options.simplifyMm)) : 0;
  const { entry, evaluated } = await kernel.evaluateOne(nodes, nodeId, hooks);
  hooks.progress?.("Projecting the outline", 0.6);
  let regions: Region[] = [];
  let traced = false;
  if (entry.solid) {
    const world = entry.solid.transform(placement.matrix as unknown as Parameters<typeof entry.solid.transform>[0]);
    try {
      const projected = world.project();
      try {
        regions = regionsFromLoops(projected.toPolygons() as Loop[], false);
      } finally {
        projected.delete();
      }
    } finally {
      world.delete();
    }
  }
  if (!regions.length) {
    // Not a closed solid (or nothing came back): rasterise the triangles seen from above and trace the mask.
    const triangles = soupUnder(evaluated, placement.matrix);
    regions = silhouette(triangles, VIEW_FRAMES.top, { pixelMm: Math.max(0.02, simplify || 0.05), holes: options.holes }).regions;
    traced = true;
  }
  if (!options.holes) regions = outermost(regions);
  regions = regions
    .map((r) => ({ outer: simplifyLoop(r.outer, simplify), holes: r.holes.map((h) => simplifyLoop(h, simplify)).filter((h) => h.length >= 3) }))
    .filter((r) => r.outer.length >= 3);
  const extent = regionsBounds(regions);
  if (!extent) throw new KernelError("The shape has no outline seen from above.");
  const [minX, minY, maxX, maxY] = extent;
  const width = maxX - minX, height = maxY - minY;
  const loops = regionLoops(regions).map((loop) => loop.map(([x, y]) => [x - minX, y - minY] as [number, number]));
  hooks.progress?.("Writing the file", 0.9);
  const base = `${safeName(node.name)}-outline`;
  let text: string;
  if (options.format === "svg") {
    const paths = loops.map((loop) => `    <path d="${loopsToPathData([loop], ([x, y]) => [x, height - y])}"/>`);
    text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}mm" height="${num(height)}mm" viewBox="0 0 ${num(width)} ${num(height)}">`,
      `  <title>${escapeXml(node.name)} outline</title>`,
      `  <desc>Top view outline from Depthue Studio${traced ? ", traced from the mesh" : ""}. Units: millimetres.</desc>`,
      '  <g id="cut" fill="none" stroke="#000" stroke-width="0.1">',
      ...paths,
      "  </g>",
      "</svg>",
      "",
    ].join("\n");
  } else {
    text = writeDxf({ paths: loops.map((points) => ({ points, closed: true, layer: "CUT" })), layers: [{ name: "CUT", color: 1 }], units: "mm" });
  }
  return {
    name: `${base}.${options.format}`,
    mime: options.format === "svg" ? "image/svg+xml" : "application/dxf",
    bytes: new TextEncoder().encode(text),
    contours: loops.length,
    sizeMm: [width, height],
  };
}

/** One node as GLB or binary STL, at its placement. */
export async function meshBytes(kernel: Kernel, nodes: SceneNode[], nodeId: string, placement: Placement, format: "glb" | "stl", hooks: Hooks = {}): Promise<KernelResults["mesh-bytes"]> {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) throw new KernelError("This object no longer exists. Select another object.");
  const { triangles } = await soupOf(kernel, nodes, placement, true, hooks);
  if (!triangles.length) throw new KernelError(emptyObjectText(node.name));
  const count = triangles.length / 9;
  if (format === "stl") return { bytes: new Uint8Array(trianglesToStl(triangles, `Depthue Studio: ${node.name}`)), mime: MIME.stl, triangles: count };
  const result = await exportParts([{ name: node.name, triangles, unit: "mm", up: "z", group: 0 }], { format: "glb", layout: LAYOUT, stl: { ascii: false, separate: false }, obj: { normals: false, unit: "mm", up: "z" } }, node.name);
  return { bytes: new Uint8Array(await result.blob.arrayBuffer()), mime: MIME.glb, triangles: result.triangles };
}
