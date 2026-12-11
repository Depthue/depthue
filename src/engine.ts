/**
 * Runs one job on the workspace's own geometry kernel (src/lib/studio/kernel):
 * read a model, apply steps in order, check it, write files. It never touches
 * the disk except to read the bundled fonts; the caller hands it bytes and
 * gets bytes back. It runs inside a worker thread so a time limit can stop it.
 *
 * Every change is the kernel's own operation (repair, hollow, plane cut,
 * mirror, simplify, keep largest, thicken) or a plain move, scale or turn of
 * the points. Between steps the model is handed back to the kernel as a fresh
 * mesh, so each step starts from what the last one produced.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bed, NodeOp, NodeSource, SceneNode } from "@/lib/studio/document";
import { createNode } from "@/lib/studio/document";
import { trianglesToStl } from "@/lib/mesh";
import { FORMAT_DEFAULTS, type InputFormat, type Unit, type UpAxis } from "@/lib/mesh-export";
import { DEFAULT_RECIPE, type Recipe } from "@/lib/studio/model";
import { setFontLoader } from "@/lib/studio/text";
import { IDENTITY_MAT4, matrixOf } from "@/lib/studio/transform";
import { analyzePlacement } from "@/lib/studio/kernel/analyze";
import { Kernel, KernelError } from "@/lib/studio/kernel/evaluate";
import { exportNodes, soupUnder } from "@/lib/studio/kernel/export";
import type { ManifoldSolid } from "@/lib/studio/kernel/manifold";
import type { EvaluatedNode, ExportFormat } from "@/lib/studio/kernel/types";
import type { MachineKind } from "@/lib/studio/machine-list";
import { decodePng } from "./png";
import { LIMITS } from "./spec";

export type Vec3 = [number, number, number];
export type Axis = "x" | "y" | "z";

/** What a model is, as numbers. The observation is written from this. */
export type Facts = {
  triangles: number;
  size: Vec3;
  min: Vec3;
  max: Vec3;
  /** The kernel accepted it as a closed, outward facing solid. */
  closed: boolean;
  openEdges: number;
  /** Edges shared by more than two faces. */
  badEdges: number;
  /** Edges whose two faces disagree on which side is outside. */
  flippedEdges: number;
  pieces: number;
  /** Only a closed solid has a volume. */
  volume: number | null;
  area: number;
  /** Through holes of a closed solid. */
  genus: number | null;
};

export type OutputSlot = { id: number; format: ExportFormat; name: string };

export type Source =
  | { kind: "file"; name: string; bytes: Uint8Array; unit?: Unit; up?: UpAxis }
  | { kind: "make"; generator: string; params: Record<string, number | string | boolean> }
  | { kind: "relief"; name: string; bytes: Uint8Array; widthMm: number; depthMm: number; baseMm: number; invert: boolean; resolution: 128 | 256 | 384 };

export type Step =
  | { do: "inspect" }
  | { do: "check"; plate: Vec3; plateName: string; kind: MachineKind; featureMm: number; featureFrom: "maker" | "typical"; minWallMm: number }
  | { do: "repair" }
  | { do: "hollow"; wall: number; drain: number; drainSize: number; resolution: number }
  | { do: "thicken"; by: number; resolution: number }
  | { do: "scale"; factors: Vec3 }
  | { do: "resize"; axis: Axis | "max"; mm: number }
  | { do: "rotate"; degrees: Vec3 }
  | { do: "mirror"; axis: Axis }
  | { do: "center" }
  | { do: "drop" }
  | { do: "cut"; axis: Axis; at: number | string; keep: "above" | "below" }
  | { do: "split"; axis: Axis; parts: number; outputs: OutputSlot[] }
  | { do: "simplify"; tolerance: number }
  | { do: "keep-largest" }
  | { do: "export"; output: OutputSlot };

export type Job = { source: Source; steps: Step[] };

export type Problem = { level: "error" | "warn"; text: string };

export type CheckResult = {
  plate: Vec3;
  plateName: string;
  kind: MachineKind;
  /** Nozzle, pixel, spot or bit, in mm. */
  featureMm: number;
  featureFrom: "maker" | "typical";
  minWall: number;
  closed: boolean;
  fits: boolean;
  thinWall: number | null;
  overhangPercent: number;
  pieces: number;
  problems: Problem[];
};

export type StepResult = { name: string; summary: string; before: Facts; after: Facts; notes: string[]; check?: CheckResult; outputs: number[] };
export type JobOutput = { id: number; bytes: Uint8Array; facts: Facts; notes: string[] };
export type JobResult = { start: Facts; startNotes: string[]; steps: StepResult[]; outputs: JobOutput[] };

/** A failure with the step it happened in (-1: reading the input). */
export class StepError extends Error {
  constructor(
    message: string,
    readonly step: number,
  ) {
    super(message);
    this.name = "StepError";
  }
}

// ---------------------------------------------------------------- setup

let fontBase = "";

/**
 * Where the bundled fonts live (a folder holding fonts/...). Text in the
 * ready-made parts needs them; the kernel asks for "/fonts/<path>.ttf".
 */
export function configure(options: { fontBase: string }) {
  fontBase = options.fontBase;
  setFontLoader(async (url) => {
    if (!/^\/fonts\/[\w/.-]+\.ttf$/.test(url) || url.includes("..")) throw new Error("Unknown font.");
    const data = readFileSync(join(fontBase, url));
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  });
}

// GLTFExporter reads blobs through FileReader, which Node does not have.
class FileReaderShim {
  result: ArrayBuffer | string | null = null;
  onload: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onload?.();
      this.onloadend?.();
    });
  }
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
      this.onload?.();
      this.onloadend?.();
    });
  }
}
(globalThis as unknown as { FileReader?: unknown }).FileReader ??= FileReaderShim;

// ---------------------------------------------------------------- wording

const AXES: Axis[] = ["x", "y", "z"];
const axisIndex = (axis: Axis) => AXES.indexOf(axis);
const mm = (n: number) => `${Number(n.toFixed(2))}`;

/** The kernel speaks to the workspace UI; here the same advice names commands. */
export function tidy(message: string): string {
  return message
    .replace(/\s*Booleans, cuts and hollowing need a closed solid: add a Repair operation\./, " Run repair to close it.")
    .replace(/Add a Repair operation (first|before it)\./g, "Run repair first.")
    .replace(/Add a Repair operation\./g, "Run repair.")
    .replace(/Use the Thicken operation or scale the part up\./g, "Run thicken or scale the part up.")
    .replace(/Lower the wall thickness\./g, "Use a thinner wall.")
    .replace(/Use Centre on plate or move it\./g, "Run center.")
    .replace(/Use Drop to plate\./g, "Run drop.");
}

/** Warnings that only repeat what the facts already say. */
const repeatsFacts = (w: string) => /^The mesh is not a closed solid|^The mesh could not be used as a solid|did not pass the independent edge check/.test(w);

// ---------------------------------------------------------------- the model

type Current = { node: SceneNode; evaluated: EvaluatedNode; solid: ManifoldSolid | null };

export function factsOf(e: EvaluatedNode): Facts {
  const r = e.report;
  const min = [...e.bounds.min] as Vec3;
  const max = [...e.bounds.max] as Vec3;
  const empty = r.triangles === 0;
  return {
    triangles: r.triangles,
    size: empty ? [0, 0, 0] : [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    min: empty ? [0, 0, 0] : min,
    max: empty ? [0, 0, 0] : max,
    closed: r.manifold,
    openEdges: r.openEdges,
    badEdges: r.nonManifoldEdges,
    flippedEdges: r.inconsistentEdges,
    pieces: r.shells,
    volume: r.manifold ? r.volumeMm3 : null,
    area: r.areaMm2,
    genus: r.manifold ? r.genus : null,
  };
}

class Runner {
  private kernel = new Kernel();
  private seq = 0;
  /** Assets made for intermediate steps, dropped once a newer one exists. */
  private scratch: string[] = [];

  private id(prefix: string) {
    return `${prefix}${++this.seq}`;
  }

  async evaluate(node: SceneNode): Promise<Current> {
    try {
      const { entry, evaluated } = await this.kernel.evaluateOne([node], node.id);
      return { node, evaluated, solid: entry.solid };
    } catch (error) {
      throw new Error(tidy(error instanceof Error ? error.message : "The shape could not be built."));
    }
  }

  private meshNode(source: NodeSource, ops: NodeOp[] = []) {
    return createNode("model", source, { ops });
  }

  async load(source: Source): Promise<{ current: Current; notes: string[] }> {
    await this.kernel.ready();
    const notes: string[] = [];
    if (source.kind === "file") {
      const ext = (source.name.split(".").pop() ?? "").toLowerCase() as InputFormat;
      const assetId = this.id("in");
      let loaded: { triangles?: number; summary: string };
      try {
        const bytes = source.bytes;
        loaded = this.kernel.loadAsset({ id: assetId, kind: "mesh", name: source.name, mime: "", bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, format: ext });
      } catch (error) {
        const why = error instanceof Error && error.message ? error.message : "It could not be read.";
        throw new Error(`${source.name} could not be read as a ${ext.toUpperCase()} model. ${tidy(why)}`);
      }
      const triangles = loaded.triangles ?? 0;
      if (triangles > LIMITS.triangles)
        throw new Error(`${source.name} has ${triangles.toLocaleString("en-US")} triangles, over the ${LIMITS.triangles.toLocaleString("en-US")} limit. Simplify it in another tool first.`);
      // The reader's own warning (a header that lied, extra data) rides on the summary.
      const said = loaded.summary.replace(/^[\d,]+ triangles( in \d+ parts)?\.?\s*/, "");
      if (said) notes.push(said);
      const defaults = FORMAT_DEFAULTS[ext] ?? { unit: "mm" as Unit, up: "z" as UpAxis };
      const unit = source.unit ?? defaults.unit;
      const up = source.up ?? defaults.up;
      if (unit !== "mm") notes.push(`Read in ${unit === "m" ? "metres" : unit === "cm" ? "centimetres" : "inches"} and turned to mm.`);
      if (up === "y") notes.push("Read as Y up and turned to Z up.");
      const node = this.meshNode({ kind: "mesh", assetId, format: ext as "stl" | "obj" | "3mf" | "glb" | "ply", unit, up, repair: false });
      const current = await this.evaluate(node);
      if (current.evaluated.report.triangles === 0) throw new Error(`${source.name} has no triangles.`);
      notes.push(...current.evaluated.warnings.filter((w) => !repeatsFacts(w)).map(tidy));
      return { current, notes };
    }
    if (source.kind === "make") {
      const node = createNode(source.generator, { kind: "generator", generator: source.generator, params: source.params });
      const current = await this.evaluate(node);
      notes.push(...current.evaluated.warnings.map(tidy));
      return { current, notes };
    }
    const image = decodePng(source.bytes, LIMITS.imageSide);
    const heightMm = (source.widthMm * image.height) / image.width;
    if (heightMm < 15 || heightMm > 400)
      throw new Error(`At ${mm(source.widthMm)} mm wide this ${image.width} x ${image.height} image makes a relief ${mm(heightMm)} mm tall; the relief must be 15 to 400 mm on each side. Change width.`);
    const depthId = this.id("depth");
    this.kernel.loadAsset({ id: depthId, kind: "depth", name: source.name, mime: "", bytes: image.field.buffer as ArrayBuffer, width: image.width, height: image.height });
    const recipe: Recipe = {
      ...DEFAULT_RECIPE,
      shape: "plaque",
      resolution: source.resolution,
      widthMm: source.widthMm,
      heightMm,
      baseMm: source.baseMm,
      reliefMm: source.depthMm,
      rimMm: 0,
      rimHeight: 0,
      gamma: 1,
      contrast: 1,
      smoothing: 0,
      invert: source.invert,
      background: 0,
      subjectScale: 1,
      offsetX: 0,
      offsetY: 0,
      edgeSoftness: 0,
      curveDeg: 0,
      topText: "",
      bottomText: "",
    };
    const node = createNode("relief", { kind: "relief", recipe, depthAssetId: depthId, width: image.width, height: image.height });
    const current = await this.evaluate(node);
    notes.push(`Read a ${image.width} x ${image.height} ${image.colour} PNG, ${image.bitDepth}-bit.`);
    return { current, notes };
  }

  /** The current model as a mesh source the kernel can start the next step from. */
  base(current: Current): NodeSource {
    const s = current.node.source;
    if (s.kind === "mesh" && current.node.ops.length === 0) return s;
    return this.fromTriangles(soupUnder(current.evaluated, IDENTITY_MAT4));
  }

  private fromTriangles(soup: Float32Array): NodeSource {
    const assetId = this.id("step");
    this.kernel.loadAsset({ id: assetId, kind: "mesh", name: `${assetId}.stl`, mime: "", bytes: trianglesToStl(soup), format: "stl" });
    // Two steps back is no longer needed by anything.
    this.scratch.push(assetId);
    while (this.scratch.length > 2) this.kernel.dropAsset(this.scratch.shift()!);
    return { kind: "mesh", assetId, format: "stl", unit: "mm", up: "z", repair: false };
  }

  async op(current: Current, type: string, params: Record<string, unknown>): Promise<{ current: Current; notes: string[] }> {
    const node = this.meshNode(this.base(current), [{ id: this.id("op"), type, enabled: true, params }]);
    const next = await this.evaluate(node);
    return { current: next, notes: next.evaluated.warnings.filter((w) => !repeatsFacts(w)).map(tidy) };
  }

  /** Moves every point; a mirroring map also turns every triangle round so it still faces out. */
  async map(current: Current, fn: (p: Vec3) => Vec3, mirrors = false): Promise<Current> {
    const soup = soupUnder(current.evaluated, IDENTITY_MAT4);
    const out = new Float32Array(soup.length);
    const p: Vec3 = [0, 0, 0];
    for (let t = 0; t < soup.length; t += 9) {
      for (let k = 0; k < 3; k++) {
        const src = t + (mirrors && k > 0 ? (3 - k) * 3 : k * 3);
        p[0] = soup[src];
        p[1] = soup[src + 1];
        p[2] = soup[src + 2];
        const q = fn(p);
        out[t + k * 3] = q[0];
        out[t + k * 3 + 1] = q[1];
        out[t + k * 3 + 2] = q[2];
      }
    }
    return this.evaluate(this.meshNode(this.fromTriangles(out)));
  }

  check(current: Current, step: Extract<Step, { do: "check" }>): CheckResult {
    const f = factsOf(current.evaluated);
    // Placed as a slicer would place it: centred on the plate, standing on it.
    const placement = { nodeId: current.node.id, matrix: matrixOf({ position: [-(f.min[0] + f.max[0]) / 2, -(f.min[1] + f.max[1]) / 2, -f.min[2]], rotation: [0, 0, 0], scale: [1, 1, 1] }) };
    const bed: Bed = { preset: "custom", widthMm: step.plate[0], depthMm: step.plate[1], heightMm: step.plate[2] };
    const minWall = step.minWallMm;
    const report = analyzePlacement(current.evaluated, placement, bed, 1.24, current.solid, minWall);
    const problems: Problem[] = [];
    if (!f.closed)
      problems.push({ level: "error", text: `Not a closed solid: ${f.openEdges} open edges, ${f.badEdges} edges shared by more than two faces. Slicers may reject it or fill it wrong. Run repair.` });
    if (!report.fitsBed) problems.push({ level: "error", text: `Does not fit the plate: ${report.bedNotes.map(tidy).join(" ")} Run resize, or split it.` });
    if (report.thinWallMm !== null && report.thinWallMm < minWall)
      problems.push({
        level: "warn",
        text: `Thin walls: the thinnest measure about ${mm(report.thinWallMm)} mm, under ${mm(minWall)} mm (${step.kind === "fdm" && step.featureFrom === "maker" ? `two widths of a ${mm(step.featureMm)} mm nozzle` : "the workspace's limit for this machine"}). Run thicken or scale the part up.`,
      });
    if (report.overhangFraction > 0.3)
      problems.push({ level: "warn", text: `Large overhangs: ${Math.round(report.overhangFraction * 100)}% of the surface faces down steeper than 45 degrees. Rotate the part or plan supports.` });
    if (f.pieces > 1) problems.push({ level: "warn", text: `${f.pieces} separate pieces. Loose pieces may print apart. Run keep-largest to drop debris, or check that the pieces are meant to be apart.` });
    return {
      plate: step.plate,
      plateName: step.plateName,
      kind: step.kind,
      featureMm: step.featureMm,
      featureFrom: step.featureFrom,
      minWall,
      closed: f.closed,
      fits: report.fitsBed,
      thinWall: report.thinWallMm,
      overhangPercent: Math.round(report.overhangFraction * 1000) / 10,
      pieces: f.pieces,
      problems,
    };
  }

  async export(current: Current, slot: OutputSlot): Promise<{ bytes: Uint8Array; notes: string[] }> {
    const stem = slot.name.replace(/\.[^.]+$/, "") || "model";
    const node = { ...current.node, name: stem };
    const result = await exportNodes(this.kernel, [node], [{ nodeId: node.id, matrix: IDENTITY_MAT4 }], { format: slot.format, combine: true, world: true }, stem);
    return { bytes: result.bytes, notes: result.notes.filter((n) => !/is not a closed solid/.test(n)).map(tidy) };
  }

  dispose() {
    this.kernel.dispose();
  }
}

// ---------------------------------------------------------------- steps

const centre = (f: Facts): Vec3 => [(f.min[0] + f.max[0]) / 2, (f.min[1] + f.max[1]) / 2, (f.min[2] + f.max[2]) / 2];

/** Scales about the middle of the model's bottom, so a part standing on the plate stays on it. */
function scaleMap(f: Facts, s: Vec3) {
  const [cx, cy] = centre(f);
  const z0 = f.min[2];
  return (p: Vec3): Vec3 => [cx + (p[0] - cx) * s[0], cy + (p[1] - cy) * s[1], z0 + (p[2] - z0) * s[2]];
}

function rotation(degrees: Vec3) {
  const [ax, ay, az] = degrees.map((d) => (d * Math.PI) / 180);
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(ax), Math.sin(ax), Math.cos(ay), Math.sin(ay), Math.cos(az), Math.sin(az)];
  // Rz * Ry * Rx: X first, then Y, then Z.
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}

function cutOffset(f: Facts, axis: Axis, at: number | string): number {
  const i = axisIndex(axis);
  const value = typeof at === "string" ? f.min[i] + (Number(at.replace("%", "")) / 100) * f.size[i] : at;
  if (!(value > f.min[i] + 1e-6 && value < f.max[i] - 1e-6))
    throw new Error(`The plane at ${axis} ${mm(value)} mm misses the model, which spans ${axis} ${mm(f.min[i])} to ${mm(f.max[i])} mm. Pick a position inside, or a percent like 50%.`);
  return value;
}

function describe(step: Step): string {
  switch (step.do) {
    case "hollow":
      return `hollow wall=${mm(step.wall)}${step.drain ? ` drain=${step.drain}` : ""}`;
    case "thicken":
      return `thicken by=${mm(step.by)}`;
    case "scale":
      return step.factors.every((v) => v === step.factors[0]) ? `scale ${mm(step.factors[0])}` : `scale x=${mm(step.factors[0])} y=${mm(step.factors[1])} z=${mm(step.factors[2])}`;
    case "resize":
      return `resize ${step.axis}=${mm(step.mm)}`;
    case "rotate":
      return `rotate ${AXES.map((a, i) => (step.degrees[i] ? `${a}=${mm(step.degrees[i])}` : "")).filter(Boolean).join(" ") || "0"}`;
    case "mirror":
      return `mirror ${step.axis}`;
    case "cut":
      return `cut ${step.axis} at=${step.at} keep=${step.keep}`;
    case "split":
      return `split ${step.parts} axis=${step.axis}`;
    case "simplify":
      return `simplify ${mm(step.tolerance)}`;
    case "export":
      return `export ${step.output.name}`;
    default:
      return step.do;
  }
}

export async function runJob(job: Job): Promise<JobResult> {
  const runner = new Runner();
  try {
    let loaded: Awaited<ReturnType<Runner["load"]>>;
    try {
      loaded = await runner.load(job.source);
    } catch (error) {
      throw new StepError(error instanceof Error ? error.message : "The input could not be read.", -1);
    }
    let current = loaded.current;
    const start = factsOf(current.evaluated);
    const steps: StepResult[] = [];
    const outputs: JobOutput[] = [];
    for (let index = 0; index < job.steps.length; index++) {
      const step = job.steps[index];
      const before = factsOf(current.evaluated);
      const notes: string[] = [];
      const made: number[] = [];
      let check: CheckResult | undefined;
      const needSolid = (what: string) => {
        if (!before.closed) throw new Error(`${what} needs a closed solid, and this model is open (${before.openEdges} open edges, ${before.badEdges} shared by more than two faces). Run repair first.`);
      };
      try {
        switch (step.do) {
          case "inspect":
            break;
          case "check":
            check = runner.check(current, step);
            break;
          case "repair": {
            if (before.closed) {
              notes.push("Already a closed solid; nothing to repair.");
              break;
            }
            const r = await runner.op(current, "repair", { fillHoles: true, removeTinyShells: true });
            current = r.current;
            notes.push(...r.notes);
            break;
          }
          case "hollow": {
            needSolid("Hollow");
            const r = await runner.op(current, "hollow", { wallMm: step.wall, drainHoles: step.drain, drainDiameterMm: step.drainSize, resolutionMm: step.resolution });
            current = r.current;
            notes.push(...r.notes);
            if (!step.drain && factsOf(current.evaluated).pieces > before.pieces)
              notes.push("With no drain holes the inside is a sealed cavity, counted as one more shell. Resin prints need drain holes: add drain=2 or more.");
            break;
          }
          case "thicken": {
            needSolid("Thicken");
            const r = await runner.op(current, "offset", { distanceMm: step.by, resolutionMm: step.resolution });
            current = r.current;
            notes.push(...r.notes);
            break;
          }
          case "simplify": {
            needSolid("Simplify");
            const r = await runner.op(current, "simplify", { toleranceMm: step.tolerance });
            current = r.current;
            notes.push(...r.notes);
            break;
          }
          case "keep-largest": {
            const r = await runner.op(current, "keep-largest", {});
            current = r.current;
            notes.push(...r.notes);
            if (!r.notes.length) notes.push("Only one piece; nothing dropped.");
            break;
          }
          case "mirror": {
            const r = await runner.op(current, "mirror", { axis: step.axis });
            current = r.current;
            notes.push(...r.notes);
            break;
          }
          case "cut": {
            needSolid("Cut");
            const offsetMm = cutOffset(before, step.axis, step.at);
            const r = await runner.op(current, "plane-cut", { axis: step.axis, offsetMm, keep: step.keep });
            current = r.current;
            notes.push(`Cut at ${step.axis} ${mm(offsetMm)} mm, kept the part ${step.keep}.`, ...r.notes);
            break;
          }
          case "scale":
            current = await runner.map(current, scaleMap(before, step.factors));
            break;
          case "resize": {
            const i = step.axis === "max" ? before.size.indexOf(Math.max(...before.size)) : axisIndex(step.axis);
            if (!(before.size[i] > 0)) throw new Error(`The model has no size on ${AXES[i]} to resize.`);
            const factor = step.mm / before.size[i];
            current = await runner.map(current, scaleMap(before, [factor, factor, factor]));
            notes.push(`Scaled by ${Number(factor.toPrecision(4))} on every axis.`);
            break;
          }
          case "rotate": {
            const r = rotation(step.degrees);
            const c = centre(before);
            const turned = await runner.map(current, (p) => {
              const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
              return [c[0] + r[0][0] * d[0] + r[0][1] * d[1] + r[0][2] * d[2], c[1] + r[1][0] * d[0] + r[1][1] * d[1] + r[1][2] * d[2], c[2] + r[2][0] * d[0] + r[2][1] * d[1] + r[2][2] * d[2]];
            });
            // Keep the lowest point where it was, so a part on the plate stays on it.
            const dz = before.min[2] - factsOf(turned.evaluated).min[2];
            current = Math.abs(dz) > 1e-9 ? await runner.map(turned, (p) => [p[0], p[1], p[2] + dz]) : turned;
            break;
          }
          case "center": {
            const [cx, cy] = centre(before);
            if (Math.abs(cx) < 1e-6 && Math.abs(cy) < 1e-6) notes.push("Already centred.");
            else current = await runner.map(current, (p) => [p[0] - cx, p[1] - cy, p[2]]);
            break;
          }
          case "drop": {
            const z = before.min[2];
            if (Math.abs(z) < 1e-6) notes.push("Already on the plate.");
            else current = await runner.map(current, (p) => [p[0], p[1], p[2] - z]);
            break;
          }
          case "split": {
            needSolid("Split");
            const i = axisIndex(step.axis);
            const slab = before.size[i] / step.parts;
            let total = 0;
            const whole = runner.base(current);
            for (let part = 0; part < step.parts; part++) {
              const lo = before.min[i] + part * slab;
              const hi = lo + slab;
              const ops: NodeOp[] = [];
              if (part > 0) ops.push({ id: `cut-lo-${part}`, type: "plane-cut", enabled: true, params: { axis: step.axis, offsetMm: lo, keep: "above" } });
              if (part < step.parts - 1) ops.push({ id: `cut-hi-${part}`, type: "plane-cut", enabled: true, params: { axis: step.axis, offsetMm: hi, keep: "below" } });
              const node = createNode(`part ${part + 1}`, whole, { ops });
              let piece: Current;
              try {
                piece = await runner.evaluate(node);
              } catch (error) {
                throw new Error(`Part ${part + 1} of ${step.parts}, ${step.axis} ${mm(lo)} to ${mm(hi)} mm: ${error instanceof Error ? error.message : "could not be cut."}`);
              }
              const facts = factsOf(piece.evaluated);
              total += facts.volume ?? 0;
              const slot = step.outputs[part];
              const written = await runner.export(piece, slot);
              outputs.push({ id: slot.id, bytes: written.bytes, facts, notes: written.notes });
              made.push(slot.id);
            }
            if (before.volume) notes.push(`Volumes of the parts add up to ${mm((100 * total) / before.volume)}% of the whole.`);
            break;
          }
          case "export": {
            const written = await runner.export(current, step.output);
            outputs.push({ id: step.output.id, bytes: written.bytes, facts: factsOf(current.evaluated), notes: written.notes });
            made.push(step.output.id);
            notes.push(...written.notes);
            break;
          }
        }
      } catch (error) {
        const message = error instanceof KernelError || error instanceof Error ? error.message : "The step failed.";
        throw new StepError(tidy(message), index);
      }
      steps.push({ name: step.do, summary: describe(step), before, after: factsOf(current.evaluated), notes, check, outputs: made });
    }
    return { start, startNotes: loaded.notes, steps, outputs };
  } finally {
    runner.dispose();
  }
}
