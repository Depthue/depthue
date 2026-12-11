/**
 * The MCP server over stdio: the same commands as tools, with small schemas.
 * Calls run one at a time, each in its own worker thread under the time
 * limit. The folder fence is the start folder (or --root), narrowed to the
 * client's roots when the client shares them.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, relative } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { GENERATORS } from "@/lib/studio/generators";
import { execute, type Call } from "./commands";
import { Fence } from "./safety";
import { COMMANDS, type CommandSpec, type ParamSpec } from "./spec";

type Prop = { type: string | string[]; description?: string; enum?: string[] };
type Tool = { name: string; description: string; inputSchema: { type: "object"; properties: Record<string, Prop>; required?: string[] } };

export const SERVER_INSTRUCTIONS = "Edits and checks 3D models on this computer. Paths are relative to the allowed folder. Tools that write take out and never overwrite unless force is true. Answers are short text: the model now and what changed.";

const S = (description?: string): Prop => ({ type: "string", ...(description ? { description } : {}) });
const N = (description: string): Prop => ({ type: "number", description });
const WRITE = { out: S(), force: { type: "boolean" } };

function prop(p: ParamSpec): Prop {
  const help = p.default !== undefined ? `${p.help}, default ${p.default}` : p.help;
  if (p.type === "axis") return { type: "string", enum: ["x", "y", "z"], ...(p.default ? { description: `default ${p.default}` } : {}) };
  if (p.type === "keep") return { type: "string", enum: ["above", "below"], description: `default ${p.default}` };
  if (p.type === "length") return { type: ["number", "string"], description: help };
  if (p.type === "text") return { type: "string", description: help };
  return { type: p.type === "boolean" ? "boolean" : p.type === "integer" ? "integer" : "number", description: help };
}

function toolFor(spec: CommandSpec): Tool {
  const properties: Record<string, Prop> = {};
  const required: string[] = [];
  if (spec.input === "model") {
    properties.file = S();
    required.push("file");
  }
  if (spec.input === "image") {
    properties.image = S("Grey PNG");
    required.push("image");
  }
  for (const p of spec.params) properties[p.name] = prop(p);
  if (spec.writes !== "none") Object.assign(properties, WRITE);
  if (spec.name === "convert") required.push("out");
  return { name: spec.name, description: spec.summary, inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) } };
}

/**
 * The default tools: the eight an agent reaches for first, with every other
 * command one step inside run. Measured with the real tokenizer in the
 * HANDOFF; one tool per command (toolsAll) is there for clients that want it.
 */
function toolsCore(): Tool[] {
  const steps = COMMANDS.filter((c) => c.step).map((c) => c.name);
  return [
    { name: "inspect", description: "Read a 3D model: triangles, size, closed or not, pieces, volume.", inputSchema: { type: "object", properties: { file: S() }, required: ["file"] } },
    { name: "check", description: "Print checks: closed solid, fits the plate, thin walls, overhangs, loose pieces.", inputSchema: { type: "object", properties: { file: S(), machine: S("id from machines"), plate: S("WxDxH mm, default 256x256x256"), nozzle: N("mm, default 0.4") }, required: ["file"] } },
    { name: "machines", description: "Machine ids for check, with build size and smallest feature.", inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["fdm", "resin", "laser", "cnc"] } } } },
    { name: "repair", description: "Make the mesh a closed solid: weld, turn flipped faces, fill holes.", inputSchema: { type: "object", properties: { file: S(), ...WRITE }, required: ["file"] } },
    { name: "hollow", description: "Empty the inside and leave a wall, with optional drain holes.", inputSchema: { type: "object", properties: { file: S(), wall: N("mm, default 2"), drain: N("holes, default 0"), ...WRITE }, required: ["file"] } },
    {
      name: "run",
      description: `Steps on one model in one call, all or nothing, split by |. Steps: ${steps.join(", ")}, export <file>. Example: repair | hollow wall=2 drain=4 | scale 2 | resize max=120 | rotate x=90 | cut z at=50% keep=below | drop | check | export part.3mf`,
      inputSchema: { type: "object", properties: { file: S(), steps: S(), force: { type: "boolean" } }, required: ["file", "steps"] },
    },
    { name: "make", description: "A ready-made part. Without out, lists its settings.", inputSchema: { type: "object", properties: { part: { type: "string", enum: Object.keys(GENERATORS) }, settings: { type: "object" }, ...WRITE }, required: ["part"] } },
    { name: "relief", description: "A relief solid from a grey PNG height map, white is high.", inputSchema: { type: "object", properties: { image: S(), width: N("mm"), depth: N("mm"), base: N("mm"), invert: { type: "boolean" }, ...WRITE }, required: ["image"] } },
  ];
}

/** One tool per command, with every setting. */
function toolsAll(): Tool[] {
  const tools = COMMANDS.filter((c) => c.name !== "make").map(toolFor);
  tools.push(toolsCore().find((t) => t.name === "make")!, toolsCore().find((t) => t.name === "run")!);
  return tools;
}

export type ToolSet = "core" | "all";
export const toolList = (set: ToolSet = "core"): Tool[] => (set === "all" ? toolsAll() : toolsCore());

/** MCP arguments to the same call the command line makes. */
export function callOf(name: string, args: Record<string, unknown>): Call {
  const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? undefined : String(v));
  if (name === "make") {
    const settings = args.settings && typeof args.settings === "object" && !Array.isArray(args.settings) ? Object.entries(args.settings as Record<string, unknown>) : [];
    return { command: "make", part: str(args.part), named: settings, out: str(args.out), force: args.force === true };
  }
  if (name === "run") return { command: "run", input: str(args.file), steps: str(args.steps), force: args.force === true };
  const named = Object.entries(args).filter(([k]) => !["file", "image", "out", "force"].includes(k));
  return { command: name, input: str(args.file ?? args.image), named, out: str(args.out), force: args.force === true };
}

export async function serve(options: { root: string | null; timeoutSeconds: number; workerUrl: URL; fontBase: string; version: string; tools: ToolSet }) {
  // stdout is the protocol channel: anything else printed goes to stderr.
  console.log = console.error;
  console.info = console.error;
  console.warn = console.error;

  const start = options.root ?? process.cwd();
  let fence: Fence | null = null;
  let fenceError = "";
  try {
    fence = new Fence([start]);
  } catch (error) {
    fenceError = error instanceof Error ? error.message : String(error);
  }

  const server = new Server({ name: "depthue", version: options.version }, { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });

  const outer = options.root ? safeReal(options.root) : null;
  async function refreshRoots() {
    if (!server.getClientCapabilities()?.roots) return;
    try {
      const { roots } = await server.listRoots();
      const dirs = roots
        .map((r) => r.uri)
        .filter((uri) => uri.startsWith("file://"))
        .map((uri) => safeReal(fileURLToPath(uri)))
        .filter((dir): dir is string => !!dir && (!outer || isWithin(outer, dir)));
      if (!dirs.length) return;
      fence = new Fence(dirs);
      fenceError = "";
      console.error(`depthue: working in ${fence.roots.join(", ")}`);
    } catch (error) {
      console.error(`depthue: could not use the client's roots (${error instanceof Error ? error.message : String(error)}); keeping ${fence?.roots.join(", ") ?? start}`);
    }
  }
  server.oninitialized = () => void refreshRoots();
  server.setNotificationHandler(RootsListChangedNotificationSchema, () => void refreshRoots());

  const tools = toolList(options.tools);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  let chain: Promise<unknown> = Promise.resolve();
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    if (!tools.some((t) => t.name === name)) return { content: [{ type: "text" as const, text: `error ${name}: no such tool.` }], isError: true };
    if (!fence) return { content: [{ type: "text" as const, text: `error ${name}: ${fenceError} Add --root <folder> to the server's arguments.` }], isError: true };
    const current = fence;
    const job = chain.then(() => execute(callOf(name, args), { fence: current, timeoutSeconds: options.timeoutSeconds, workerUrl: options.workerUrl, fontBase: options.fontBase }));
    chain = job.catch(() => undefined);
    const outcome = await job;
    return { content: [{ type: "text" as const, text: outcome.text }], isError: !outcome.ok };
  });

  await server.connect(new StdioServerTransport());
  console.error(`depthue ${options.version} MCP server ready. Folder: ${fence?.roots.join(", ") ?? `none (${fenceError})`}`);
}

function safeReal(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isWithin(root: string, path: string) {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
