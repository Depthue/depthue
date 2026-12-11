/**
 * Test helpers: a corpus made by the workspace's own kernel, a reader that
 * checks any written file with the same kernel, the built command line as a
 * child process, and small PNG and zip writers.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zlibSync } from "fflate";
import { createNode, type NodeSource, type NodeOp } from "@/lib/studio/document";
import { trianglesToStl } from "@/lib/mesh";
import { Kernel } from "@/lib/studio/kernel/evaluate";
import { soupUnder } from "@/lib/studio/kernel/export";
import { IDENTITY_MAT4 } from "@/lib/studio/transform";
import type { EvaluatedNode } from "@/lib/studio/kernel/types";

export const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BIN = join(PKG, "dist/depthue.mjs");

const kernel = new Kernel();
let ids = 0;

export const box = (w: number, d: number, h: number): NodeSource => ({ kind: "primitive", shape: "box", params: { widthMm: w, depthMm: d, heightMm: h, radiusMm: 10, radiusTopMm: 0, cornerMm: 0, segments: 8 } });
export const sphere = (r: number, segments: number): NodeSource => ({ kind: "primitive", shape: "sphere", params: { widthMm: 20, depthMm: 20, heightMm: 20, radiusMm: r, radiusTopMm: 0, cornerMm: 0, segments } });

/** A node built by the kernel, as a triangle soup, optionally moved. */
export async function soupOfNode(source: NodeSource, ops: NodeOp[] = [], offset: [number, number, number] = [0, 0, 0]): Promise<Float32Array> {
  await kernel.ready();
  const node = createNode(`n${++ids}`, source, { ops });
  const { evaluated } = await kernel.evaluateOne([node], node.id);
  const soup = soupUnder(evaluated, IDENTITY_MAT4);
  for (let i = 0; i < soup.length; i += 3) {
    soup[i] += offset[0];
    soup[i + 1] += offset[1];
    soup[i + 2] += offset[2];
  }
  return soup;
}

export const join3 = (...soups: Float32Array[]) => {
  const out = new Float32Array(soups.reduce((n, s) => n + s.length, 0));
  let o = 0;
  for (const s of soups) {
    out.set(s, o);
    o += s.length;
  }
  return out;
};

export const stl = (soup: Float32Array) => new Uint8Array(trianglesToStl(soup, "depthue test corpus"));

/** Every triangle turned round: a closed mesh whose faces point inward. */
export function inward(soup: Float32Array): Float32Array {
  const out = soup.slice();
  for (let t = 0; t < out.length; t += 9) for (let k = 0; k < 3; k++) [out[t + 3 + k], out[t + 6 + k]] = [out[t + 6 + k], out[t + 3 + k]];
  return out;
}

/** Reads a written file back with the kernel: closed or not, volume, size, pieces. */
export async function readBack(path: string, format?: string): Promise<{ e: EvaluatedNode; size: [number, number, number] }> {
  await kernel.ready();
  const bytes = readFileSync(path);
  const ext = (format ?? path.split(".").pop() ?? "stl").toLowerCase();
  const id = `rb${++ids}`;
  kernel.loadAsset({ id, kind: "mesh", name: `x.${ext}`, mime: "", bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, format: ext });
  // The files this tool writes are millimetres and Z up, except GLB, which glTF defines as metres and Y up.
  const node = createNode("rb", { kind: "mesh", assetId: id, format: ext as "stl", unit: ext === "glb" ? "m" : "mm", up: ext === "glb" ? "y" : "z", repair: false });
  const { evaluated } = await kernel.evaluateOne([node], node.id);
  kernel.dropAsset(id);
  const b = evaluated.bounds;
  return { e: evaluated, size: [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] };
}

export type CliResult = { code: number; stdout: string; stderr: string; json: Record<string, unknown> | null };

export function cli(cwd: string, args: string[], options: { env?: Record<string, string>; nodeArgs?: string[]; timeoutMs?: number } = {}): CliResult {
  const run = spawnSync(process.execPath, [...(options.nodeArgs ?? []), BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...options.env }, timeout: options.timeoutMs ?? 120_000 });
  let json: Record<string, unknown> | null = null;
  if (args.includes("--json")) {
    try {
      json = JSON.parse(run.stdout);
    } catch {
      json = null;
    }
  }
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr, json };
}

/** An 8-bit or 16-bit grey PNG from a field of 0 to 1. */
export function greyPng(width: number, height: number, value: (x: number, y: number) => number, bitDepth: 8 | 16 = 8): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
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
  header[8] = bitDepth;
  const bpp = bitDepth / 8;
  const raw = new Uint8Array(height * (width * bpp + 1));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = Math.round(Math.min(1, Math.max(0, value(x, y))) * (bitDepth === 16 ? 65535 : 255));
      const o = y * (width * bpp + 1) + 1 + x * bpp;
      if (bitDepth === 16) {
        raw[o] = v >> 8;
        raw[o + 1] = v & 255;
      } else raw[o] = v;
    }
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
