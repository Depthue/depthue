/**
 * Every command, its settings and their limits, in one table. The command
 * line flags (`--wall 2`), the run syntax (`hollow wall=2`) and the MCP tool
 * schemas are all read from here, so the three can never disagree.
 *
 * Limits mirror the workspace's own operation registry
 * (src/lib/studio/kernel/ops.ts) where the setting maps onto an operation.
 */

export type ParamType = "number" | "integer" | "boolean" | "axis" | "keep" | "length" | "text";

export type ParamSpec = {
  name: string;
  type: ParamType;
  help: string;
  min?: number;
  max?: number;
  default?: number | boolean | string;
  /** Settings a person may also pass without a name, in this order: `scale 2`, `cut z 10`. */
  positional?: boolean;
};

export type CommandSpec = {
  name: string;
  /** One line for --help, the README and the MCP tool description. */
  summary: string;
  /** What the first argument is. */
  input: "model" | "image" | "none";
  /** Whether the command writes a file: one, one per part, or none. */
  writes: "one" | "many" | "none";
  /** Suffix for the default output name: part.stl to part-<suffix>.stl. */
  suffix?: string;
  params: ParamSpec[];
  /** Allowed as a step inside `run`. */
  step: boolean;
};

export const AXIS_VALUES = ["x", "y", "z"] as const;

export const COMMANDS: CommandSpec[] = [
  { name: "inspect", summary: "Read a model: triangles, size, closed or not, pieces, volume, area.", input: "model", writes: "none", params: [], step: true },
  {
    name: "check",
    summary: "The workspace's print checks: closed solid, fits the plate, thin walls, overhangs, loose pieces.",
    input: "model",
    writes: "none",
    params: [
      { name: "machine", type: "text", help: "A machine id from depthue machines: sets the plate and the wall limit" },
      { name: "plate", type: "text", help: "Build volume in mm, WxDxH, default 256x256x256" },
      { name: "nozzle", type: "number", help: "Nozzle mm, default 0.4; walls under 2 nozzles are thin", min: 0.1, max: 2 },
    ],
    step: true,
  },
  { name: "repair", summary: "Weld, fix flipped faces, fill holes, drop tiny loose shells, so the mesh is a closed solid.", input: "model", writes: "one", suffix: "repaired", params: [], step: true },
  {
    name: "hollow",
    summary: "Empty the inside and leave a wall, with optional drain holes in the bottom.",
    input: "model",
    writes: "one",
    suffix: "hollow",
    params: [
      { name: "wall", type: "number", help: "Wall mm", min: 0.4, max: 50, default: 2, positional: true },
      { name: "drain", type: "integer", help: "Drain holes", min: 0, max: 8, default: 0 },
      { name: "drain-size", type: "number", help: "Drain hole mm", min: 0.5, max: 20, default: 3 },
      { name: "resolution", type: "number", help: "Inner surface voxel mm, smaller is finer and slower", min: 0.1, max: 5, default: 0.6 },
    ],
    step: true,
  },
  {
    name: "thicken",
    summary: "Grow the solid by a distance in mm, or shrink it with a negative one. Fixes thin walls.",
    input: "model",
    writes: "one",
    suffix: "thick",
    params: [
      { name: "by", type: "number", help: "Distance mm, negative shrinks", min: -20, max: 20, positional: true },
      { name: "resolution", type: "number", help: "Voxel mm, smaller is finer and slower", min: 0.1, max: 5, default: 0.5 },
    ],
    step: true,
  },
  {
    name: "scale",
    summary: "Scale by a factor, about the model's centre.",
    input: "model",
    writes: "one",
    suffix: "scaled",
    params: [
      { name: "factor", type: "number", help: "Factor on every axis", min: 0.001, max: 1000, positional: true },
      { name: "x", type: "number", help: "Factor on X only", min: 0.001, max: 1000 },
      { name: "y", type: "number", help: "Factor on Y only", min: 0.001, max: 1000 },
      { name: "z", type: "number", help: "Factor on Z only", min: 0.001, max: 1000 },
    ],
    step: true,
  },
  {
    name: "resize",
    summary: "Scale evenly so one size becomes a length in mm. Give one of x, y, z or max.",
    input: "model",
    writes: "one",
    suffix: "resized",
    params: [
      { name: "x", type: "number", help: "Width in mm", min: 0.01, max: 10000 },
      { name: "y", type: "number", help: "Depth in mm", min: 0.01, max: 10000 },
      { name: "z", type: "number", help: "Height in mm", min: 0.01, max: 10000 },
      { name: "max", type: "number", help: "Largest side in mm", min: 0.01, max: 10000 },
    ],
    step: true,
  },
  {
    name: "rotate",
    summary: "Rotate in degrees about the model's centre, X then Y then Z.",
    input: "model",
    writes: "one",
    suffix: "rotated",
    params: [
      { name: "x", type: "number", help: "Degrees about X", min: -360, max: 360, default: 0 },
      { name: "y", type: "number", help: "Degrees about Y", min: -360, max: 360, default: 0 },
      { name: "z", type: "number", help: "Degrees about Z", min: -360, max: 360, default: 0 },
    ],
    step: true,
  },
  {
    name: "mirror",
    summary: "Mirror across one axis through the model's centre.",
    input: "model",
    writes: "one",
    suffix: "mirrored",
    params: [{ name: "axis", type: "axis", help: "x, y or z", default: "x", positional: true }],
    step: true,
  },
  { name: "center", summary: "Centre the model on X and Y at the origin, as on a build plate.", input: "model", writes: "one", suffix: "centered", params: [], step: true },
  { name: "drop", summary: "Move the model so its lowest point sits at Z 0, on the plate.", input: "model", writes: "one", suffix: "dropped", params: [], step: true },
  {
    name: "cut",
    summary: "Cut with a flat plane across an axis and keep one side.",
    input: "model",
    writes: "one",
    suffix: "cut",
    params: [
      { name: "axis", type: "axis", help: "x, y or z", default: "z", positional: true },
      { name: "at", type: "length", help: "Plane position: mm in file coordinates, or a percent of the size like 50%", positional: true },
      { name: "keep", type: "keep", help: "above or below", default: "above" },
    ],
    step: true,
  },
  {
    name: "split",
    summary: "Split into equal slices along an axis, one file per part.",
    input: "model",
    writes: "many",
    suffix: "part",
    params: [
      { name: "parts", type: "integer", help: "Number of parts", min: 2, max: 20, default: 2, positional: true },
      { name: "axis", type: "axis", help: "x, y or z", default: "z" },
    ],
    step: true,
  },
  {
    name: "simplify",
    summary: "Fewer triangles, keeping the surface within a tolerance.",
    input: "model",
    writes: "one",
    suffix: "simplified",
    params: [{ name: "tolerance", type: "number", help: "Largest change in mm", min: 0.001, max: 5, default: 0.05, positional: true }],
    step: true,
  },
  { name: "keep-largest", summary: "Keep the biggest piece and drop loose debris.", input: "model", writes: "one", suffix: "largest", params: [], step: true },
  {
    name: "machines",
    summary: "The printers, lasers and CNC machines the workspace knows, with each maker's build size and smallest feature.",
    input: "none",
    writes: "none",
    params: [{ name: "kind", type: "text", help: "fdm, resin, laser or cnc", positional: true }],
    step: false,
  },
  { name: "convert", summary: "Write the model in another format, from the output file's extension.", input: "model", writes: "one", suffix: "converted", params: [], step: false },
  {
    name: "make",
    summary: "A ready-made part from sizes: vase, gear, keychain, qr, box, sign, ornament, gridfinity. Without an output it lists the part's settings.",
    input: "none",
    writes: "one",
    params: [],
    step: false,
  },
  {
    name: "relief",
    summary: "A relief solid from a grey PNG height map, white is high.",
    input: "image",
    writes: "one",
    suffix: "relief",
    params: [
      { name: "width", type: "number", help: "Width in mm; the height follows the image", min: 15, max: 400, default: 100 },
      { name: "depth", type: "number", help: "Relief height above the base, mm", min: 0.1, max: 20, default: 2 },
      { name: "base", type: "number", help: "Base thickness, mm", min: 0.2, max: 20, default: 2 },
      { name: "invert", type: "boolean", help: "Dark is high", default: false },
      { name: "resolution", type: "integer", help: "Grid cells across: 128, 256 or 384", min: 128, max: 384, default: 384 },
    ],
    step: false,
  },
];

export const COMMAND_BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

/** Names an agent may guess that this version does not have, with the way out. */
export const NOT_HERE: Record<string, string> = {
  "lay-flat": "lay-flat is not in this version: the engine has no automatic orientation yet. Use rotate to turn the model, then drop to put its lowest point on the plate.",
  orient: "orient is not in this version: the engine has no automatic orientation yet. Use rotate, then drop.",
  step: "STEP output is not part of this tool.",
  "to-step": "STEP output is not part of this tool.",
  slice: "Slicing to G-code is not part of this tool. Export STL or 3MF and open it in your slicer.",
};

export const INPUT_EXTENSIONS = ["stl", "obj", "3mf", "glb", "ply"] as const;
export const OUTPUT_EXTENSIONS = ["stl", "3mf", "obj", "glb", "ply"] as const;
export type OutputFormat = (typeof OUTPUT_EXTENSIONS)[number];

/** The workspace's limits on what a person may drop in. */
export const LIMITS = {
  /** Same as the workspace import (src/components/studio/workspace/import.ts MAX_MESH_BYTES). */
  inputBytes: 120 * 1024 * 1024,
  imageBytes: 40 * 1024 * 1024,
  /** A 120 MB binary STL holds at most about 2.5 million triangles. */
  triangles: 2_500_000,
  /** What a 3MF (a zip) may unpack to. */
  unpackedBytes: 1024 * 1024 * 1024,
  imageSide: 4096,
  timeoutSeconds: 120,
  maxTimeoutSeconds: 3600,
};
