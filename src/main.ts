/**
 * depthue: the command line, the MCP server and the engine worker, in one
 * file. The main thread parses, fences and writes; a worker thread (this same
 * file, started with workerData) runs the geometry so a time limit can stop it.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { configure, runJob, StepError, type Job } from "./engine";
import { execute, makeHelp, type Call } from "./commands";
import { canonical, UsageError } from "./params";
import { Fence } from "./safety";
import { COMMAND_BY_NAME, COMMANDS, LIMITS, NOT_HERE } from "./spec";

declare const __DEPTHUE_VERSION__: string | undefined;
export const VERSION = typeof __DEPTHUE_VERSION__ === "string" ? __DEPTHUE_VERSION__ : "0.0.0-dev";

/**
 * No network, enforced: the bundle never calls out, and these make sure
 * nothing inside it can by accident (the kernel's shared code has browser
 * paths that fetch, and none of them is reachable from here).
 */
function noNetwork() {
  const g = globalThis as Record<string, unknown>;
  g.fetch = () => Promise.reject(new Error("depthue makes no network calls."));
  for (const name of ["WebSocket", "EventSource", "XMLHttpRequest"]) if (name in g) g[name] = undefined;
}

const here = fileURLToPath(import.meta.url);
const workerUrl = new URL(import.meta.url);
const fontBase = dirname(here);

// ---------------------------------------------------------------- worker side

async function worker() {
  noNetwork();
  configure({ fontBase: (workerData as { fontBase: string }).fontBase });
  parentPort!.once("message", async (job: Job) => {
    try {
      const result = await runJob(job);
      parentPort!.postMessage({ ok: true, result });
    } catch (error) {
      const step = error instanceof StepError ? error.step : -2;
      parentPort!.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error), step });
    }
  });
}

// ---------------------------------------------------------------- help

function help(command?: string): string {
  if (command) {
    if (command === "make") return makeHelp();
    if (command === "run")
      return [
        'run <model> "<step> | <step> | ...": several steps in one call, all or nothing.',
        "A step is a command and its settings: hollow wall=2 drain=4, scale 2, cut z 50%.",
        `Steps: ${COMMANDS.filter((c) => c.step).map((c) => c.name).join(", ")}, export <file>.`,
        "export <file> writes the model as it is at that point; export more than once if you like.",
        "split must be last; split 3 out=parts.stl writes parts-1.stl to parts-3.stl.",
        'Example: depthue run bracket.stl "repair | hollow wall=2 drain=4 | drop | check | export bracket.3mf"',
      ].join("\n");
    const spec = COMMAND_BY_NAME.get(command);
    if (!spec) return NOT_HERE[command] ?? `Unknown command "${command}".`;
    const lines = [`${spec.name}: ${spec.summary}`];
    for (const p of spec.params) {
      const range = p.min !== undefined ? ` (${p.min} to ${p.max})` : p.type === "axis" ? " (x, y or z)" : p.type === "keep" ? " (above or below)" : "";
      lines.push(`  --${p.name}${p.default !== undefined ? ` ${p.default}` : ""}  ${p.help}${range}`);
    }
    if (spec.writes !== "none") lines.push(`  --out <file>  Where to write. Default: next to the input${spec.suffix ? `, named <name>-${spec.suffix}` : ""}. The extension picks the format.`);
    return lines.join("\n");
  }
  const row = (left: string, right: string) => `  ${left.padEnd(26)} ${right}`;
  return [
    `depthue ${VERSION}: fix, change and check 3D models from a terminal or an AI agent, on the Depthue Studio engine.`,
    "Runs on this computer. Reads and writes only inside the folder it starts in. Makes no network calls.",
    "",
    "Usage: depthue <command> <file> [settings] [--out <file>] [--force]",
    "",
    "Commands:",
    ...COMMANDS.map((c) => row(`${c.name}${c.input === "model" ? " <model>" : c.input === "image" ? " <png>" : c.name === "make" ? " <part>" : " [kind]"}`, c.summary)),
    row('run <model> "<steps>"', "Several steps in one call, all or nothing. depthue help run"),
    row("open <file>", "The link that opens the Depthue workspace, to drop the file there."),
    row("mcp [--tools all]", "Start the MCP server over stdio, for Claude, Cursor and other agents."),
    "",
    "Options:",
    row("--out <file>", "Output file. The extension picks the format: stl, 3mf, obj, glb, ply."),
    row("--force", "Allow replacing an existing file (never the input)."),
    row("--root <folder>", "The folder to work in. Default: the current folder."),
    row("--json", "The same facts as JSON."),
    row("--timeout <seconds>", `Time limit, default ${LIMITS.timeoutSeconds}.`),
    row("--unit mm|cm|m|in", "Unit the input was made in, when its format does not say."),
    row("--up z|y", "Up axis of the input. OBJ and GLB are read as Y up by default."),
    "",
    "depthue help <command> lists a command's settings. Settings also work as key=value.",
  ].join("\n");
}

// ---------------------------------------------------------------- command line

type Parsed = { call: Call; root: string | null; json: boolean; timeout: number; help: boolean; tools?: string };

const VALUE_FLAGS = new Set(["out", "root", "timeout", "unit", "up", "tools"]);
const BOOL_FLAGS = new Set(["force", "json", "help"]);
const SHORT: Record<string, string> = { o: "out", f: "force", h: "help" };
const YES_NO = /^(yes|no|true|false|on|off|1|0)$/i;

export function parseArgv(argv: string[]): Parsed {
  const command = (argv[0] ?? "").toLowerCase();
  const spec = COMMAND_BY_NAME.get(command);
  const named: Array<[string, string]> = [];
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    const long = /^--([^=]+)(?:=(.*))?$/.exec(token);
    const short = /^-([a-z])$/.exec(token);
    if (!long && !short) {
      const eq = token.indexOf("=");
      if (eq > 0 && /^[A-Za-z][\w-]*$/.test(token.slice(0, eq))) named.push([token.slice(0, eq), token.slice(eq + 1)]);
      else positional.push(token);
      continue;
    }
    const name = long ? canonical(long[1]) : SHORT[short![1]];
    if (!name) throw new UsageError(`Unknown option ${token}.`);
    const inline = long?.[2];
    if (BOOL_FLAGS.has(name)) {
      flags[name] = inline === undefined ? true : YES_NO.test(inline) && !/^(no|false|off|0)$/i.test(inline);
      continue;
    }
    const takesValue = VALUE_FLAGS.has(name) || spec?.params.find((p) => p.name === name)?.type !== "boolean";
    let value = inline;
    if (value === undefined) {
      const next = argv[i + 1];
      if (takesValue && next !== undefined && !next.startsWith("--")) value = argv[++i];
      else if (!takesValue && next !== undefined && YES_NO.test(next)) value = argv[++i];
      else if (takesValue && VALUE_FLAGS.has(name)) throw new UsageError(`--${name} needs a value.`);
      else value = takesValue && command !== "make" ? "" : "yes";
    }
    if (VALUE_FLAGS.has(name)) flags[name] = value;
    else named.push([name, value]);
  }
  const timeout = flags.timeout === undefined ? LIMITS.timeoutSeconds : Number(flags.timeout);
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > LIMITS.maxTimeoutSeconds) throw new UsageError(`--timeout must be 1 to ${LIMITS.maxTimeoutSeconds} seconds.`);
  const call: Call = { command, named, out: flags.out as string | undefined, force: flags.force === true, unit: flags.unit as string | undefined, up: flags.up as string | undefined };
  if (command === "make") {
    call.part = positional.shift();
    if (positional.length) throw new UsageError(`make takes settings as key=value, not "${positional.join(" ")}".`);
  } else if (command === "run") {
    call.input = positional.shift();
    call.steps = positional.join(" ");
  } else {
    call.input = positional.shift();
    call.positional = positional;
  }
  return { call, root: (flags.root as string | undefined) ?? null, json: flags.json === true, timeout, help: flags.help === true, tools: flags.tools as string | undefined };
}

async function cli(argv: string[]) {
  noNetwork();
  const first = (argv[0] ?? "").toLowerCase();
  if (!first || first === "--help" || first === "-h" || first === "help") {
    process.stdout.write(`${help(argv[1]?.toLowerCase())}\n`);
    return 0;
  }
  if (first === "--version" || first === "-v" || first === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  let parsed: Parsed;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    process.stderr.write(`error ${first}: ${error instanceof Error ? error.message : String(error)}\nNothing was written.\n`);
    return 2;
  }
  if (parsed.help) {
    process.stdout.write(`${help(first)}\n`);
    return 0;
  }
  if (first === "mcp") {
    const { serve } = await import("./mcp");
    const tools = parsed.tools ?? "core";
    if (tools !== "core" && tools !== "all") {
      process.stderr.write("error mcp: --tools must be core or all.\n");
      return 2;
    }
    await serve({ root: parsed.root, timeoutSeconds: parsed.timeout, workerUrl, fontBase, version: VERSION, tools });
    return null;
  }
  let fence: Fence;
  try {
    fence = new Fence([parsed.root ?? process.cwd()], process.cwd());
  } catch (error) {
    process.stderr.write(`error ${first}: ${error instanceof Error ? error.message : String(error)} Nothing was written.\n`);
    return 2;
  }
  const outcome = await execute(parsed.call, { fence, timeoutSeconds: parsed.timeout, workerUrl, fontBase });
  if (parsed.json) process.stdout.write(`${JSON.stringify(outcome.json, null, 2)}\n`);
  else (outcome.ok ? process.stdout : process.stderr).write(`${outcome.text}\n`);
  return outcome.code;
}

if (!isMainThread && (workerData as { depthueWorker?: boolean } | null)?.depthueWorker) {
  void worker();
} else if (isMainThread) {
  cli(process.argv.slice(2)).then(
    (code) => {
      if (code !== null) process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\nNothing was written.\n`);
      process.exitCode = 1;
    },
  );
}
