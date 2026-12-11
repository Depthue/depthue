/**
 * One call (from the command line or an MCP tool) to a finished answer:
 * check the paths and settings, read the input, run the job in a worker
 * thread under the time limit, land the files all together, and write the
 * observation. Nothing is written when anything fails.
 */
import { Worker } from "node:worker_threads";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { KIND_GROUP, MACHINES, machineById, minWallFor, type MachineKind } from "@/lib/studio/machine-list";
import { GENERATORS, generatorParamMeta, isGeneratorId, type GeneratorId } from "@/lib/studio/generators";
import type { CheckResult, Facts, Job, JobResult, OutputSlot, Source, Step } from "./engine";
import { StepError } from "./engine";
import { commandText, diff, errorText, runText, type Written } from "./observe";
import { canonical, parseParams, parsePlate, splitWords, UsageError, type ParamValue, type Params } from "./params";
import { parsePipeline } from "./pipeline";
import { commitWrites, Fence, readCapped, zipUnpackedSize, type PendingWrite } from "./safety";
import { COMMAND_BY_NAME, COMMANDS, INPUT_EXTENSIONS, LIMITS, NOT_HERE, OUTPUT_EXTENSIONS, type CommandSpec, type OutputFormat } from "./spec";

export const WORKSPACE_DROP_URL = "https://app.depthue.com/workspace/new/?kind=model";

export type Call = {
  command: string;
  /** The model or image path. */
  input?: string;
  named?: Array<[string, unknown]>;
  positional?: unknown[];
  out?: string;
  force?: boolean;
  unit?: string;
  up?: string;
  /** `run`: the steps. */
  steps?: string;
  /** `make`: the part and its settings. */
  part?: string;
};

export type Outcome = { ok: boolean; text: string; json: Record<string, unknown>; code: 0 | 1 | 2 };

export type RunOptions = { fence: Fence; timeoutSeconds: number; workerUrl: URL; fontBase: string };

type Planned = { job: Job; writes: Array<{ id: number; target: string; format: OutputFormat }>; input: string | null; inputReal: string | null; changes: boolean };

// ---------------------------------------------------------------- inputs

function readModel(fence: Fence, path: string, unit?: string, up?: string): { source: Source; real: string } {
  const ext = extname(path).slice(1).toLowerCase();
  if (ext === "gltf") throw new UsageError(`${path} is a .gltf, which keeps its data in other files. Save it as a single .glb.`);
  if (["step", "stp", "iges", "igs"].includes(ext)) throw new UsageError(`${path} is a CAD file. This tool reads meshes: export STL or 3MF from your CAD program.`);
  if (!(INPUT_EXTENSIONS as readonly string[]).includes(ext)) throw new UsageError(`${path} is not a model this tool reads. Use an STL, OBJ, 3MF, GLB or PLY file.`);
  const real = fence.input(path);
  const bytes = readCapped(real, LIMITS.inputBytes, path);
  const zip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
  if (ext === "3mf") {
    if (!zip) throw new UsageError(`${path} is not a 3MF: a 3MF is a zip archive, and this file is not one.`);
    const unpacked = zipUnpackedSize(bytes);
    if (!unpacked) throw new UsageError(`${path} is a damaged 3MF: its zip directory cannot be read.`);
    if (unpacked.entries > 10000) throw new UsageError(`${path} holds ${unpacked.entries.toLocaleString("en-US")} files, more than a 3MF should.`);
    if (unpacked.bytes > LIMITS.unpackedBytes) throw new UsageError(`${path} unpacks to ${Math.round(unpacked.bytes / 1024 / 1024).toLocaleString("en-US")} MB, over the ${LIMITS.unpackedBytes / 1024 / 1024} MB limit.`);
  } else if (zip) {
    throw new UsageError(`${path} is a zip archive, not a .${ext} file. Unzip it first.`);
  }
  if (unit !== undefined && !["mm", "cm", "m", "in"].includes(unit)) throw new UsageError(`unit must be mm, cm, m or in, not "${unit}".`);
  if (up !== undefined && !["z", "y"].includes(up)) throw new UsageError(`up must be z or y, not "${up}".`);
  if (ext === "obj") {
    // An OBJ this tool (or the workspace) wrote says its unit and up axis in its header; honour it.
    const head = new TextDecoder().decode(bytes.subarray(0, 512));
    const stated = /# Units: (millimetres|centimetres|metres|inches)\. Up axis: ([YZ])\./.exec(head);
    if (stated) {
      unit ??= { millimetres: "mm", centimetres: "cm", metres: "m", inches: "in" }[stated[1]];
      up ??= stated[2].toLowerCase();
    }
  }
  return { source: { kind: "file", name: basename(real), bytes, unit: unit as "mm" | undefined, up: up as "z" | undefined }, real };
}

// ---------------------------------------------------------------- settings to steps

/**
 * The plate and the wall limit of a check, from the workspace's machine list
 * (src/lib/studio/machine-list.ts, the list machines.ts re-exports) or from
 * --plate and --nozzle, with the same wall rule (minWallFor).
 */
function machineOf(p: Params): Omit<Extract<Step, { do: "check" }>, "do"> {
  const nozzle = p.nozzle === undefined ? undefined : Number(p.nozzle);
  if (typeof p.machine === "string") {
    if (p.plate !== undefined) throw new UsageError("check takes machine or plate, not both: the machine sets the plate.");
    const machine = machineById(String(p.machine).toLowerCase());
    if (!machine) throw new UsageError(`No machine "${p.machine}". depthue machines lists them, with ids like bambu-a1-mini, prusa-mk4s or xtool-p2s.`);
    const base = { plate: machine.areaMm, plateName: machine.name, kind: machine.kind };
    if (nozzle !== undefined) {
      if (machine.kind !== "fdm") throw new UsageError(`nozzle is for filament printers, and ${machine.name} is not one.`);
      return { ...base, featureMm: nozzle, featureFrom: "maker", minWallMm: minWallFor("fdm", nozzle, "maker") };
    }
    return { ...base, featureMm: machine.featureMm, featureFrom: machine.featureFrom, minWallMm: machine.minWallMm };
  }
  const feature = nozzle ?? 0.4;
  return { plate: parsePlate(String(p.plate ?? "256x256x256")), plateName: "", kind: "fdm", featureMm: feature, featureFrom: "maker", minWallMm: minWallFor("fdm", feature, "maker") };
}

const KINDS: MachineKind[] = ["fdm", "resin", "laser", "cnc"];
const FEATURE_WORD: Record<MachineKind, string> = { fdm: "nozzle", resin: "pixel", laser: "spot", cnc: "bit" };

/** The machine list as text and as data, read from the workspace's list. */
export function machinesAnswer(kind?: string): { text: string; json: Record<string, unknown> } {
  if (kind !== undefined && !(KINDS as string[]).includes(kind.toLowerCase())) throw new UsageError(`kind must be fdm, resin, laser or cnc, not "${kind}".`);
  const wanted = KINDS.filter((k) => !kind || k === kind.toLowerCase());
  const lines: string[] = [];
  const data: Array<Record<string, unknown>> = [];
  let count = 0;
  for (const k of wanted) {
    const group = MACHINES.filter((m) => m.kind === k);
    if (!group.length) continue;
    lines.push(`${KIND_GROUP[k]}:`);
    for (const raw of group) {
      const m = machineById(raw.id)!;
      const flat = raw.areaMm.length === 2;
      const size = flat ? `${m.areaMm[0]} x ${m.areaMm[1]} mm (height not stated; checks use ${m.areaMm[2]})` : `${m.areaMm.join(" x ")} mm`;
      const feature = `${m.featureMm} mm ${FEATURE_WORD[k]}${m.featureFrom === "typical" ? " (typical, not stated)" : ""}`;
      lines.push(`  ${m.id}: ${m.name}, ${size}, ${feature}, walls from ${m.minWallMm} mm`);
      data.push({ id: m.id, name: m.name, kind: k, areaMm: m.areaMm, heightStated: !flat, featureMm: m.featureMm, featureFrom: m.featureFrom, minWallMm: m.minWallMm, source: m.url, readOn: m.readOn });
      count++;
    }
  }
  const text = [`ok machines: ${count} machines from the Depthue Studio list, each from its maker's page; nothing written`, ...lines, "use one: depthue check part.stl --machine <id>"].join("\n");
  return { text, json: { ok: true, command: "machines", machines: data } };
}

function stepFor(spec: CommandSpec, p: Params, outputs: OutputSlot[]): Step {
  const n = (key: string) => (p[key] === undefined ? undefined : Number(p[key]));
  switch (spec.name) {
    case "inspect":
    case "repair":
    case "center":
    case "drop":
    case "keep-largest":
      return { do: spec.name };
    case "check":
      return { do: "check", ...machineOf(p) };
    case "hollow":
      return { do: "hollow", wall: n("wall")!, drain: n("drain")!, drainSize: n("drain-size")!, resolution: n("resolution")! };
    case "thicken":
      if (p.by === undefined) throw new UsageError("thicken needs a distance, like thicken by=0.6 (negative shrinks).");
      return { do: "thicken", by: n("by")!, resolution: n("resolution")! };
    case "scale": {
      const each = ["x", "y", "z"].map((a) => n(a));
      if (p.factor !== undefined && each.some((v) => v !== undefined)) throw new UsageError("scale takes either one factor or x, y and z factors, not both.");
      if (p.factor === undefined && each.every((v) => v === undefined)) throw new UsageError("scale needs a factor, like scale 2, or x, y or z factors.");
      const f = n("factor");
      return { do: "scale", factors: f !== undefined ? [f, f, f] : [each[0] ?? 1, each[1] ?? 1, each[2] ?? 1] };
    }
    case "resize": {
      const given = (["x", "y", "z", "max"] as const).filter((a) => p[a] !== undefined);
      if (given.length !== 1) throw new UsageError("resize needs exactly one of x, y, z or max in mm, like resize max=120. It keeps the proportions.");
      return { do: "resize", axis: given[0], mm: n(given[0])! };
    }
    case "rotate": {
      const degrees = [n("x") ?? 0, n("y") ?? 0, n("z") ?? 0] as [number, number, number];
      if (degrees.every((d) => d === 0)) throw new UsageError("rotate needs degrees about x, y or z, like rotate x=90.");
      return { do: "rotate", degrees };
    }
    case "mirror":
      return { do: "mirror", axis: p.axis as "x" };
    case "cut":
      if (p.at === undefined) throw new UsageError("cut needs a position, like cut z at=12 or cut z 50%.");
      return { do: "cut", axis: p.axis as "x", at: p.at as number | string, keep: p.keep as "above" };
    case "split":
      return { do: "split", axis: p.axis as "x", parts: n("parts")!, outputs };
    case "simplify":
      return { do: "simplify", tolerance: n("tolerance")! };
    default:
      throw new UsageError(`${spec.name} is not a step.`);
  }
}

// ---------------------------------------------------------------- outputs

function formatOf(path: string): OutputFormat {
  const ext = extname(path).slice(1).toLowerCase();
  if (!(OUTPUT_EXTENSIONS as readonly string[]).includes(ext)) throw new UsageError(`${path} needs a file extension this tool writes: .stl, .3mf, .obj, .glb or .ply.`);
  return ext as OutputFormat;
}

function defaultOut(inputReal: string, suffix: string): string {
  const ext = extname(inputReal).slice(1).toLowerCase();
  const keep = (OUTPUT_EXTENSIONS as readonly string[]).includes(ext) ? ext : "stl";
  return join(dirname(inputReal), `${basename(inputReal, extname(inputReal))}-${suffix}.${keep}`);
}

/** part.stl to part-1.stl, part-2.stl ... */
const numbered = (path: string, i: number) => join(dirname(path), `${basename(path, extname(path))}-${i}${extname(path)}`);

// ---------------------------------------------------------------- make

const norm = (s: string) => s.toLowerCase().replace(/[-_\s]/g, "");

function makeParams(id: GeneratorId, named: Array<[string, unknown]>): Record<string, ParamValue> {
  const defaults = GENERATORS[id].defaults as Record<string, ParamValue>;
  const keys = Object.keys(defaults);
  const out: Record<string, ParamValue> = {};
  for (const [raw, value] of named) {
    const key = keys.find((k) => norm(k) === norm(raw) || norm(k) === `${norm(raw)}mm`);
    if (!key) throw new UsageError(`${id} has no setting "${raw}". Settings: ${keys.join(", ")}.`);
    const d = defaults[key];
    if (typeof d === "number") {
      const v = typeof value === "number" ? value : Number(String(value).replace(/mm$/i, ""));
      if (!Number.isFinite(v) || String(value).trim() === "") throw new UsageError(`${id} ${key} must be a number, not "${String(value)}".`);
      out[key] = v;
    } else if (typeof d === "boolean") {
      const s = String(value).toLowerCase();
      if (typeof value === "boolean") out[key] = value;
      else if (["yes", "true", "1", "on"].includes(s)) out[key] = true;
      else if (["no", "false", "0", "off"].includes(s)) out[key] = false;
      else throw new UsageError(`${id} ${key} must be yes or no.`);
    } else out[key] = String(value);
  }
  return out;
}

/** The settings of a ready-made part, as the agent needs them to make one. */
export function makeHelp(part?: string): string {
  if (!part) {
    return [
      "Ready-made parts: vase, gear, keychain, qr, box, sign, ornament, gridfinity (part=bin or part=baseplate).",
      "make <part> lists its settings. make <part> key=value ... --out <file>.stl writes one.",
    ].join("\n");
  }
  if (!isGeneratorId(part)) throw new UsageError(`No ready-made part "${part}". Parts: ${Object.keys(GENERATORS).join(", ")}.`);
  const definition = GENERATORS[part];
  const schema = z.toJSONSchema(definition.schema) as { properties: Record<string, { minimum?: number; maximum?: number; enum?: unknown[]; maxLength?: number; type?: string }> };
  const defaults = definition.defaults as Record<string, ParamValue>;
  const lines = [`${part}: ${definition.description}`, "settings (default, then what it is):"];
  for (const [key, prop] of Object.entries(schema.properties)) {
    const meta = generatorParamMeta(part, key);
    const range = prop.enum ? `one of ${prop.enum.join(", ")}` : prop.minimum !== undefined ? `${prop.minimum} to ${prop.maximum}` : prop.type === "boolean" ? "yes or no" : prop.maxLength ? `text, up to ${prop.maxLength} characters` : "";
    const d = defaults[key];
    const shown = typeof d === "string" ? `"${d}"` : typeof d === "boolean" ? (d ? "yes" : "no") : String(d);
    lines.push(`${key}=${shown} (${meta.label}${meta.suffix ? `, ${meta.suffix}` : ""}${range ? `, ${range}` : ""})`);
  }
  lines.push(`write one: make ${part} key=value ... --out ${part}.stl`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- planning

function plan(call: Call, fence: Fence): Planned {
  const spec = COMMAND_BY_NAME.get(call.command);
  if (!spec) throw new UsageError(`Unknown command "${call.command}". Commands: ${[...COMMANDS.map((c) => c.name), "run", "open", "mcp"].join(", ")}.`);
  const force = !!call.force;
  let source: Source;
  let inputReal: string | null = null;
  if (spec.input === "model") {
    if (!call.input) throw new UsageError(`${spec.name} needs a model file, like depthue ${spec.name} part.stl.`);
    const read = readModel(fence, call.input, call.unit, call.up);
    source = read.source;
    inputReal = read.real;
  } else if (spec.input === "image") {
    if (!call.input) throw new UsageError("relief needs a PNG height map, like depthue relief map.png --width 100.");
    if (extname(call.input).toLowerCase() !== ".png") throw new UsageError(`${call.input} is not a PNG. relief reads a grey PNG height map, white is high.`);
    inputReal = fence.input(call.input);
    const bytes = readCapped(inputReal, LIMITS.imageBytes, call.input);
    const p = parseParams(spec, call.named ?? [], call.positional ?? []);
    const resolution = Number(p.resolution);
    if (![128, 256, 384].includes(resolution)) throw new UsageError("relief resolution must be 128, 256 or 384.");
    source = { kind: "relief", name: basename(inputReal), bytes, widthMm: Number(p.width), depthMm: Number(p.depth), baseMm: Number(p.base), invert: !!p.invert, resolution: resolution as 384 };
  } else {
    // make
    const part = call.part ?? "";
    if (!isGeneratorId(part)) throw new UsageError(`No ready-made part "${part}". Parts: ${Object.keys(GENERATORS).join(", ")}.`);
    source = { kind: "make", generator: part, params: makeParams(part, call.named ?? []) };
  }

  const writes: Planned["writes"] = [];
  let nextId = 1;
  const slot = (target: string): OutputSlot => {
    const format = formatOf(target);
    const real = fence.output(target, force, inputReal ? [inputReal] : []);
    if (writes.some((w) => w.target === real)) throw new UsageError(`${fence.show(real)} is written twice in one call.`);
    const id = nextId++;
    writes.push({ id, target: real, format });
    return { id, format, name: basename(real) };
  };

  const steps: Step[] = [];
  if (spec.name === "make" || spec.name === "relief" || spec.name === "convert") {
    if (spec.name === "convert" && !call.out) throw new UsageError("convert needs an output with the new extension, like --out part.3mf.");
    const target = call.out ?? (spec.name === "make" ? join(fence.base, `${call.part}.stl`) : defaultOut(inputReal!, spec.suffix!));
    steps.push({ do: "export", output: slot(target) });
  } else {
    const params = parseParams(spec, call.named ?? [], call.positional ?? []);
    if (spec.writes === "many") {
      const base = call.out ?? defaultOut(inputReal!, spec.suffix!);
      formatOf(base);
      const outputs = Array.from({ length: Number(params.parts) }, (_, i) => slot(numbered(resolveAgainst(fence, base), i + 1)));
      steps.push(stepFor(spec, params, outputs));
    } else {
      steps.push(stepFor(spec, params, []));
      if (spec.writes === "one") steps.push({ do: "export", output: slot(call.out ?? defaultOut(inputReal!, spec.suffix!)) });
      else if (call.out) throw new UsageError(`${spec.name} writes no file, so --out is not used.`);
    }
  }
  return { job: { source, steps }, writes, input: inputReal ? fence.show(inputReal) : null, inputReal, changes: spec.writes !== "none" && spec.name !== "convert" && spec.name !== "make" && spec.name !== "relief" };
}

const resolveAgainst = (fence: Fence, path: string) => (path.startsWith("/") ? path : join(fence.base, path));

function planRun(call: Call, fence: Fence): Planned {
  if (!call.input) throw new UsageError('run needs a model file and steps, like depthue run part.stl "repair | export part-fixed.stl".');
  const read = readModel(fence, call.input, call.unit, call.up);
  const raw = parsePipeline(call.steps ?? "");
  const force = !!call.force;
  const writes: Planned["writes"] = [];
  let nextId = 1;
  const slot = (target: string, where: string): OutputSlot => {
    const format = formatOf(target);
    const real = fence.output(target, force, [read.real]);
    if (writes.some((w) => w.target === real)) throw new UsageError(`${where}: ${fence.show(real)} is written twice in this run.`);
    const id = nextId++;
    writes.push({ id, target: real, format });
    return { id, format, name: basename(real) };
  };
  const steps: Step[] = raw.map((rs, i) => {
    const where = `step ${i + 1} (${rs.text})`;
    try {
      if (rs.command === "export") {
        if (rs.words.length !== 1) throw new UsageError("export takes one file name, like export part.3mf.");
        return { do: "export", output: slot(rs.words[0], where) };
      }
      if (NOT_HERE[rs.command]) throw new UsageError(NOT_HERE[rs.command]);
      const spec = COMMAND_BY_NAME.get(rs.command);
      if (!spec) throw new UsageError(`Unknown step "${rs.command}". Steps: ${COMMANDS.filter((c) => c.step).map((c) => c.name).join(", ")}, export.`);
      if (!spec.step) throw new UsageError(`${spec.name} is not a step. ${spec.name === "convert" ? "Use export <file> with the new extension." : `Run depthue ${spec.name} on its own.`}`);
      const { named, positional } = splitWords(rs.words);
      if (spec.name === "split") {
        if (i !== raw.length - 1) throw new UsageError("split writes its parts and must be the last step.");
        const outAt = named.findIndex(([k]) => canonical(k) === "out");
        const base = outAt >= 0 ? named.splice(outAt, 1)[0][1] : defaultOut(read.real, "part");
        formatOf(base);
        const params = parseParams(spec, named, positional);
        const outputs = Array.from({ length: Number(params.parts) }, (_, k) => slot(numbered(resolveAgainst(fence, base), k + 1), where));
        return stepFor(spec, params, outputs);
      }
      return stepFor(spec, parseParams(spec, named, positional), []);
    } catch (error) {
      if (error instanceof UsageError) throw new UsageError(`${where}: ${error.message}`);
      throw error;
    }
  });
  const changes = steps.some((s) => !["inspect", "check", "export"].includes(s.do));
  if (changes && !writes.length) throw new UsageError("The run changes the model but writes nothing. End it with export <file>.");
  return { job: { source: read.source, steps }, writes, input: fence.show(read.real), inputReal: read.real, changes };
}

// ---------------------------------------------------------------- the worker

type WorkerAnswer = { ok: true; result: JobResult } | { ok: false; message: string; step: number };

export function runInWorker(job: Job, options: Pick<RunOptions, "timeoutSeconds" | "workerUrl" | "fontBase">): Promise<JobResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(options.workerUrl, { workerData: { depthueWorker: true, fontBase: options.fontBase }, stdout: true, stderr: true });
    // The engine never prints, but if anything inside it did, it must not reach our stdout (the MCP channel).
    worker.stdout.resume();
    worker.stderr.resume();
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new StepError(`Stopped at the ${options.timeoutSeconds} s time limit. Use a smaller model, a coarser resolution, or allow longer with --timeout.`, -2))), options.timeoutSeconds * 1000);
    worker.once("message", (answer: WorkerAnswer) => finish(() => (answer.ok ? resolve(answer.result) : reject(new StepError(answer.message, answer.step)))));
    worker.once("error", (error) => finish(() => reject(new StepError(`The engine stopped: ${error.message || "an internal error"}. Most often the model is too large for memory.`, -2))));
    worker.once("exit", (code) => finish(() => reject(new StepError(`The engine stopped (exit ${code}) before it answered. Most often the model is too large for memory.`, -2))));
    const transfer = job.source.kind === "make" ? [] : [job.source.bytes.buffer as ArrayBuffer];
    worker.postMessage(job, transfer);
  });
}

// ---------------------------------------------------------------- execute

function factsJson(f: Facts) {
  return { ...f, size: f.size.map((v) => +v.toFixed(4)), min: f.min.map((v) => +v.toFixed(4)), max: f.max.map((v) => +v.toFixed(4)), volume: f.volume === null ? null : +f.volume.toFixed(3), area: +f.area.toFixed(3) };
}

function usage(command: string, error: unknown): Outcome {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, text: errorText(command, message, true), json: { ok: false, command, error: message, wrote: [] }, code: 2 };
}

export async function execute(call: Call, options: RunOptions): Promise<Outcome> {
  const command = (call.command || "").toLowerCase();
  if (NOT_HERE[command]) return usage(command, new UsageError(NOT_HERE[command]));
  if (command === "make" && !call.out && !call.named?.length) {
    try {
      const text = `ok make: ${call.part ? `${call.part} settings` : "the ready-made parts"}, nothing written\n${makeHelp(call.part)}`;
      return { ok: true, text, json: { ok: true, command, help: text }, code: 0 };
    } catch (error) {
      return usage(command, error);
    }
  }
  if (command === "machines") {
    try {
      const kind = call.input ?? (call.named?.find(([k]) => canonical(k) === "kind")?.[1] as string | undefined);
      const answer = machinesAnswer(kind);
      return { ok: true, text: answer.text, json: answer.json, code: 0 };
    } catch (error) {
      return usage(command, error);
    }
  }
  if (command === "open") {
    try {
      const real = options.fence.input(call.input ?? "");
      const shown = options.fence.show(real);
      const text = [`ok open: ${shown}`, `Open ${WORKSPACE_DROP_URL} in a browser and drop ${real} on the page.`, "This command uploads nothing and opens nothing by itself."].join("\n");
      return { ok: true, text, json: { ok: true, command, input: shown, url: WORKSPACE_DROP_URL, file: real }, code: 0 };
    } catch (error) {
      return usage(command, error);
    }
  }

  let planned: Planned;
  try {
    planned = command === "run" ? planRun(call, options.fence) : plan({ ...call, command }, options.fence);
  } catch (error) {
    if (error instanceof UsageError) return usage(command, error);
    throw error;
  }

  let result: JobResult;
  try {
    result = await runInWorker(planned.job, options);
  } catch (error) {
    const step = error instanceof StepError ? error.step : -2;
    const message = error instanceof Error ? error.message : String(error);
    const where = command === "run" && step >= 0 ? `step ${step + 1} (${planned.job.steps[step]?.do}): ` : "";
    return { ok: false, text: errorText(command, `${where}${message}`, true), json: { ok: false, command, error: message, step: step >= 0 ? step + 1 : null, wrote: [] }, code: 1 };
  }

  const pending: PendingWrite[] = planned.writes.map((w) => {
    const output = result.outputs.find((o) => o.id === w.id);
    if (!output) throw new Error(`The engine did not produce ${w.target}.`);
    return { target: w.target, bytes: output.bytes };
  });
  try {
    commitWrites(pending, !!call.force);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, text: errorText(command, `Writing the files failed: ${message}`, true), json: { ok: false, command, error: message, wrote: [] }, code: 1 };
  }

  const written: Written[] = planned.writes.map((w, i) => ({ path: options.fence.show(w.target), bytes: pending[i].bytes.length }));
  const text = command === "run" ? runText(planned.input ?? "", result, written) : commandText(command, planned.input, result, written, planned.changes);
  const last = result.steps[result.steps.length - 1];
  const final = last ? last.after : result.start;
  const main = command === "run" ? null : (result.steps.find((s) => s.name === command) ?? result.steps[0]);
  const json: Record<string, unknown> = {
    ok: true,
    command,
    input: planned.input,
    outputs: written.map((w, i) => ({ path: w.path, bytes: w.bytes, format: planned.writes[i].format, model: factsJson(result.outputs.find((o) => o.id === planned.writes[i].id)!.facts) })),
    model: factsJson(final),
    before: planned.changes ? factsJson(main?.before ?? result.start) : undefined,
    changed: planned.changes && main ? diff(main.before, main.after) : undefined,
    notes: [...result.startNotes, ...(main?.notes ?? [])],
    check: main?.check as CheckResult | undefined,
    steps:
      command === "run"
        ? result.steps.map((s) => ({ step: s.summary, changed: diff(s.before, s.after), notes: s.notes, check: s.check, model: factsJson(s.after) }))
        : undefined,
  };
  return { ok: true, text, json, code: 0 };
}

