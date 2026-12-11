// GENERATED from Depthue Studio (src/lib/studio/kernel/ops.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The operation registry: every non-destructive operation an object can carry.
 *
 * One definition drives three things: the inspector form (labels, ranges,
 * defaults), kernel validation (the zod schema) and the copilot's tool list
 * (JSON Schema from the same zod schema, plus the description). Add an op
 * here and in kernel/evaluate.ts; nothing else needs to know about it.
 */
import { z } from "zod";
import { FONT_IDS, STUDIO_FONTS } from "../fonts";

const mm = (min: number, max: number) => z.number().min(min).max(max);
const AXES = ["x", "y", "z"] as const;

export type OpCost = "instant" | "fast" | "slow";
export type OpTarget = "any" | "solid";

export type OpDefinition<S extends z.ZodObject = z.ZodObject> = {
  type: string;
  label: string;
  /** One short line for the Add menu, under 12 words. */
  menu: string;
  /** The full description for the Features page and the copilot. */
  description: string;
  schema: S;
  defaults: z.infer<S>;
  cost: OpCost;
  /** Whether the op needs a closed solid as input (booleans, hollow) or works on any mesh. */
  target: OpTarget;
  /** Short line for the op stack, from the params. */
  summary: (params: z.infer<S>, context: SummaryContext) => string;
};

/** What a summary may need beyond its params: other objects' names, for a Boolean. */
export type SummaryContext = { nameOf?: (id: string) => string | undefined };

/** Display labels for enum values, shared by the forms and the summaries. */
export const OP_ENUM_LABELS: Record<string, string> = {
  ...Object.fromEntries(STUDIO_FONTS.map((f) => [f.id, `${f.name} (${f.note.toLowerCase()})`])),
  x: "X", y: "Y", z: "Z", above: "Above", below: "Below", union: "Union (add)", subtract: "Subtract (cut)", intersect: "Intersect (overlap)",
  rect: "Rectangle", rounded: "Rounded rectangle", disc: "Disc", outline: "Follow the outline", raise: "Raise (emboss)", engrave: "Engrave (cut in)",
  noise: "Noise", knurl: "Knurl (diamonds)", hex: "Hexagons", bricks: "Bricks", stripes: "Stripes", dots: "Dots (dimples)",
  circles: "Circles", squares: "Squares", slots: "Slots", all: "All faces", top: "Top only", sides: "Sides only (bottom stays flat)",
};

/** Human labels, units and steps for params, where the schema alone is not enough. */
export const OP_PARAM_META: Record<string, { label: string; suffix?: string; step?: number; hint?: string }> = {
  axis: { label: "Axis" },
  offsetMm: { label: "Position", suffix: "mm", step: 0.5 },
  keep: { label: "Keep" },
  wallMm: { label: "Wall thickness", suffix: "mm", step: 0.1 },
  drainHoles: { label: "Drain holes" },
  drainDiameterMm: { label: "Hole diameter", suffix: "mm", step: 0.5 },
  resolutionMm: { label: "Resolution", suffix: "mm", step: 0.1 },
  operation: { label: "Operation" },
  withNodeId: { label: "With object" },
  toleranceMm: { label: "Tolerance", suffix: "mm", step: 0.01 },
  sharpAngleDeg: { label: "Sharp angle", suffix: "°", step: 1 },
  edgeMm: { label: "Edge length", suffix: "mm", step: 0.1 },
  fillHoles: { label: "Fill holes" },
  removeTinyShells: { label: "Remove tiny shells" },
  radiusMm: { label: "Radius", suffix: "mm", step: 0.1 },
  distanceMm: { label: "Distance", suffix: "mm", step: 0.1 },
  heightMm: { label: "Height", suffix: "mm", step: 0.1 },
  diameterMm: { label: "Diameter", suffix: "mm", step: 0.5 },
  aMm: { label: "Centre, first axis", suffix: "mm", step: 0.5 },
  bMm: { label: "Centre, second axis", suffix: "mm", step: 0.5 },
  depthMm: { label: "Depth", suffix: "mm", step: 0.5 },
  shape: { label: "Shape" },
  thicknessMm: { label: "Thickness", suffix: "mm", step: 0.2 },
  marginMm: { label: "Margin", suffix: "mm", step: 0.5 },
  cornerMm: { label: "Corner radius", suffix: "mm", step: 0.5 },
  countX: { label: "Copies along X" },
  countY: { label: "Copies along Y" },
  spacingXMm: { label: "Gap along X", suffix: "mm", step: 0.5 },
  spacingYMm: { label: "Gap along Y", suffix: "mm", step: 0.5 },
  text: { label: "Text" },
  letterSpacing: { label: "Letter spacing", step: 0.01, hint: "Extra space between letters, as a share of the letter height." },
  font: { label: "Font" },
  sizeMm: { label: "Letter height", suffix: "mm", step: 0.5 },
  mode: { label: "Mode" },
  xMm: { label: "X", suffix: "mm", step: 0.5 },
  yMm: { label: "Y", suffix: "mm", step: 0.5 },
  rotationDeg: { label: "Rotation", suffix: "°", step: 5 },
  angleDeg: { label: "Angle", suffix: "°", step: 5 },
  factorTop: { label: "Scale at the far end", suffix: "×", step: 0.05 },
  pattern: { label: "Pattern" },
  scaleMm: { label: "Cell size", suffix: "mm", step: 0.5 },
  faces: { label: "Faces" },
  spacingMm: { label: "Gap between holes", suffix: "mm", step: 0.5 },
};

/** Meta that depends on the operation, keyed "<op>.<param>". */
const OP_PARAM_OVERRIDES: Record<string, { label?: string; hint?: string }> = {
  "hole.depthMm": { label: "Depth (0 = through)" },
  "hole.aMm": { hint: "Hole centres are measured from this object's own origin." },
  "emboss-text.text": { hint: "Nothing is cut or raised until you type some text." },
  "emboss-text.depthMm": { label: "Raise or cut depth" },
  "emboss-text.xMm": { label: "Offset X", hint: "Offsets are measured from this object's own origin." },
  "emboss-text.yMm": { label: "Offset Y" },
  "hollow.drainHoles": { hint: "Drain holes go straight up through the bottom face. Turn on X-ray to see them." },
  "twist.angleDeg": { label: "Twist angle" },
  "bend.angleDeg": { label: "Bend angle", hint: "About Y curves along X, about X along Y, about Z flat on the plate." },
  "surface-texture.depthMm": { label: "Texture depth", hint: "The texture stops short of sharp edges and never grows the part." },
  "pattern-cut.sizeMm": { label: "Hole size" },
  "pattern-cut.marginMm": { label: "Edge margin" },
};

/** Label, unit, step and hint of one op param, for forms and error messages. */
export function opParamMeta(type: string, key: string): { label: string; suffix?: string; step?: number; hint?: string } {
  return { ...(OP_PARAM_META[key] ?? { label: key }), ...(OP_PARAM_OVERRIDES[`${type}.${key}`] ?? {}) };
}

const enumLabel = (value: string) => OP_ENUM_LABELS[value] ?? value;
const shortEnum = (value: string) => enumLabel(value).replace(/ \(.*\)$/, "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const fmtNumber = (n: number) => Number(n.toFixed(3)).toString();

/**
 * A validation failure as a sentence that names the field and the fix, from
 * the first zod issue. `label` is the operation or part name; `paramLabel`
 * maps a param key to its form label and unit.
 */
export function describeIssue(label: string, error: unknown, paramLabel: (key: string) => { label: string; suffix?: string }): string {
  type Issue = { code?: string; path?: PropertyKey[]; minimum?: number | bigint; maximum?: number | bigint; origin?: string };
  const issue = (error as { issues?: Issue[] })?.issues?.[0];
  if (!issue) return `The ${label} settings could not be read. Undo the last change and try again.`;
  const key = String(issue.path?.[0] ?? "");
  const meta = key ? paramLabel(key) : { label: "A setting" };
  const unit = !meta.suffix ? "" : meta.suffix === "°" || meta.suffix === "×" ? meta.suffix : ` ${meta.suffix}`;
  const field = `${label}: ${meta.label}`;
  if (issue.origin === "string" && issue.code === "too_small") return `${field} is empty. Type at least one character.`;
  if (issue.origin === "string" && issue.code === "too_big") return `${field} is too long. Use at most ${issue.maximum} characters.`;
  if (issue.code === "too_small" && issue.minimum !== undefined) return `${field} must be at least ${fmtNumber(Number(issue.minimum))}${unit}.`;
  if (issue.code === "too_big" && issue.maximum !== undefined) return `${field} must be at most ${fmtNumber(Number(issue.maximum))}${unit}.`;
  if (issue.code === "invalid_value") return `${field} has an option this version does not know. Pick one from the list.`;
  if (issue.code === "invalid_format" || issue.code === "not_multiple_of") return `${field} must be a whole number.`;
  return `${field} is not valid. Open it and check the value.`;
}

function define<S extends z.ZodObject>(definition: OpDefinition<S>) {
  return definition;
}

export const OPS = {
  mirror: define({
    type: "mirror",
    label: "Mirror",
    menu: "Mirror the shape across one of its own axes.",
    description: "Mirror the shape across one of its own axes.",
    schema: z.object({ axis: z.enum(AXES) }),
    defaults: { axis: "x" },
    cost: "instant",
    target: "any",
    summary: (p) => `Mirror ${p.axis.toUpperCase()}`,
  }),
  "plane-cut": define({
    type: "plane-cut",
    label: "Plane cut",
    menu: "Cut flat across an axis and keep one side.",
    description: "Cut the shape with a flat plane perpendicular to an axis and keep one side, for example to flatten a bottom.",
    schema: z.object({
      axis: z.enum(AXES),
      /** Position of the plane along the axis, in the object's local mm. */
      offsetMm: mm(-5000, 5000),
      keep: z.enum(["above", "below"]),
    }),
    defaults: { axis: "z", offsetMm: 0, keep: "above" },
    cost: "fast",
    target: "solid",
    summary: (p) => `Cut ${p.axis.toUpperCase()} at ${p.offsetMm} mm, keep ${lower(enumLabel(p.keep))}`,
  }),
  hollow: define({
    type: "hollow",
    label: "Hollow",
    menu: "Empty the inside, leaving a wall. Optional drain holes.",
    description: "Remove the inside of a solid leaving a wall of the given thickness, optionally with drain holes in the bottom for resin printing.",
    schema: z.object({
      wallMm: mm(0.4, 50),
      drainHoles: z.number().int().min(0).max(8),
      drainDiameterMm: mm(0.5, 20),
      /** Voxel size for the inner surface. Smaller is finer and slower. */
      resolutionMm: mm(0.1, 5),
    }),
    defaults: { wallMm: 2, drainHoles: 0, drainDiameterMm: 3, resolutionMm: 0.6 },
    cost: "slow",
    target: "solid",
    summary: (p) => `Hollow, ${p.wallMm} mm wall${p.drainHoles ? `, ${plural(p.drainHoles, "drain hole")}` : ""}`,
  }),
  boolean: define({
    type: "boolean",
    label: "Boolean",
    menu: "Add, subtract or intersect another object.",
    description: "Combine this solid with another object: union adds it, subtract cuts it away, intersect keeps the overlap. The other object keeps its own position.",
    schema: z.object({
      operation: z.enum(["union", "subtract", "intersect"]),
      /** Empty until the user chooses. The schema rejects it; the kernel skips the op with a hint until then. */
      withNodeId: z.string().min(1),
    }),
    defaults: { operation: "subtract", withNodeId: "" },
    cost: "fast",
    target: "solid",
    summary: (p, context) => {
      const verb = { union: "Union with", subtract: "Subtract", intersect: "Intersect with" }[p.operation];
      const name = p.withNodeId ? context.nameOf?.(p.withNodeId) : undefined;
      return name ? `${verb} ${name}` : `${verb} another object (choose one)`;
    },
  }),
  simplify: define({
    type: "simplify",
    label: "Simplify",
    menu: "Fewer triangles, within a tolerance.",
    description: "Reduce the triangle count while keeping the surface within a tolerance, for smaller files and faster slicing.",
    schema: z.object({ toleranceMm: mm(0.001, 5) }),
    defaults: { toleranceMm: 0.05 },
    cost: "fast",
    target: "any",
    summary: (p) => `Simplify to ${p.toleranceMm} mm`,
  }),
  smooth: define({
    type: "smooth",
    label: "Smooth",
    menu: "Round off faceting on soft edges.",
    description: "Round off faceting: soften facets on edges flatter than the sharp angle, then subdivide to the given edge length.",
    schema: z.object({
      sharpAngleDeg: z.number().min(1).max(179),
      edgeMm: mm(0.05, 20),
    }),
    defaults: { sharpAngleDeg: 60, edgeMm: 1 },
    cost: "slow",
    target: "solid",
    summary: (p) => `Smooth below ${p.sharpAngleDeg} degrees, ${p.edgeMm} mm edges`,
  }),
  repair: define({
    type: "repair",
    label: "Repair",
    menu: "Close holes and fix faces so the mesh is solid.",
    description: "Weld vertices, remove duplicate and zero-area triangles, fix flipped faces and fill holes so the mesh becomes a closed solid.",
    schema: z.object({
      fillHoles: z.boolean(),
      removeTinyShells: z.boolean(),
    }),
    defaults: { fillHoles: true, removeTinyShells: true },
    cost: "fast",
    target: "any",
    summary: () => "Repair",
  }),
  "round-edges": define({
    type: "round-edges",
    label: "Round edges",
    menu: "Round every edge. The shape grows by the radius.",
    description: "Round every edge by sweeping a ball over the solid. The shape grows by the radius. Slow on large meshes.",
    schema: z.object({ radiusMm: mm(0.1, 20) }),
    defaults: { radiusMm: 1 },
    cost: "slow",
    target: "solid",
    summary: (p) => `Round edges ${p.radiusMm} mm`,
  }),
  offset: define({
    type: "offset",
    label: "Thicken or shrink",
    menu: "Grow or shrink the solid by a distance.",
    description: "Grow or shrink the solid uniformly by a distance. Positive thickens thin parts, negative shrinks the shape.",
    schema: z.object({ distanceMm: mm(-20, 20), resolutionMm: mm(0.1, 5) }),
    defaults: { distanceMm: 0.5, resolutionMm: 0.5 },
    cost: "slow",
    target: "solid",
    summary: (p) => `${p.distanceMm >= 0 ? "Thicken" : "Shrink"} ${Math.abs(p.distanceMm)} mm`,
  }),
  "keep-largest": define({
    type: "keep-largest",
    label: "Keep largest shell",
    menu: "Keep the biggest piece and drop loose debris.",
    description: "Discard every separate piece except the biggest, removing floating debris from scans and AI generations.",
    schema: z.object({}),
    defaults: {},
    cost: "fast",
    target: "any",
    summary: () => "Keep largest shell",
  }),
  hole: define({
    type: "hole",
    label: "Hole",
    menu: "Drill a round hole along an axis.",
    description: "Drill a round hole through the solid along an axis, for example a keychain ring hole or a mounting hole. The position is measured from the object's own origin, in mm.",
    schema: z.object({
      diameterMm: mm(0.2, 200),
      axis: z.enum(AXES),
      /** Position of the hole centre on the two axes perpendicular to `axis`, in local mm. */
      aMm: mm(-5000, 5000),
      bMm: mm(-5000, 5000),
      /** Depth from the entry face; 0 drills all the way through. */
      depthMm: mm(0, 5000),
    }),
    defaults: { diameterMm: 4, axis: "z", aMm: 0, bMm: 0, depthMm: 0 },
    cost: "fast",
    target: "solid",
    summary: (p) => `${p.diameterMm} mm hole along ${p.axis.toUpperCase()}${p.depthMm ? `, ${p.depthMm} mm deep` : ""}`,
  }),
  "base-plate": define({
    type: "base-plate",
    label: "Base plate",
    menu: "Add a plate under the shape so pieces stay together.",
    description: "Add a plate under the shape that follows its footprint (rectangle, rounded rectangle, disc or the outline itself) with a margin, so loose pieces stay together and the part has a flat back.",
    schema: z.object({
      shape: z.enum(["rect", "rounded", "disc", "outline"]),
      thicknessMm: mm(0.2, 100),
      marginMm: mm(0, 200),
      cornerMm: mm(0, 100),
    }),
    defaults: { shape: "rounded", thicknessMm: 2, marginMm: 3, cornerMm: 3 },
    cost: "fast",
    target: "any",
    summary: (p) => `${enumLabel(p.shape)} plate, ${p.thicknessMm} mm`,
  }),
  array: define({
    type: "array",
    label: "Array",
    menu: "Repeat the shape in a grid as one solid.",
    description: "Repeat the shape in a grid: a number of copies along X and Y with a spacing between copies, as one solid.",
    schema: z.object({
      countX: z.number().int().min(1).max(50),
      countY: z.number().int().min(1).max(50),
      spacingXMm: mm(0, 1000),
      spacingYMm: mm(0, 1000),
    }),
    defaults: { countX: 3, countY: 1, spacingXMm: 5, spacingYMm: 5 },
    cost: "fast",
    target: "any",
    summary: (p) => `${p.countX} × ${p.countY} copies`,
  }),
  "emboss-text": define({
    type: "emboss-text",
    label: "Emboss or engrave text",
    menu: "Raise or engrave text on the top face.",
    description: "Raise or cut text into the top surface under the text, in one of the bundled fonts. The offset is measured from the object's own origin, in mm. Raised text is added; engraved text is subtracted to a depth.",
    schema: z.object({
      /** Empty until the user types: nothing is cut or raised until then. */
      text: z.string().max(80),
      font: z.enum(FONT_IDS).default("anton"),
      sizeMm: mm(1, 500),
      depthMm: mm(0.1, 100),
      mode: z.enum(["raise", "engrave"]),
      xMm: mm(-5000, 5000),
      yMm: mm(-5000, 5000),
      rotationDeg: z.number().min(-360).max(360),
      /** Extra space between letters, as a fraction of the letter height; operations saved before it read 0. */
      letterSpacing: z.number().min(-0.2).max(1).default(0),
    }),
    defaults: { text: "", font: "anton", sizeMm: 5, depthMm: 1, mode: "engrave", xMm: 0, yMm: 0, rotationDeg: 0, letterSpacing: 0 },
    cost: "fast",
    target: "solid",
    summary: (p) => (p.text.trim() ? `${p.mode === "raise" ? "Raise" : "Engrave"} "${p.text.slice(0, 20)}" ${p.sizeMm} mm` : `${p.mode === "raise" ? "Raise" : "Engrave"}: type the text`),
  }),
  "flatten-base": define({
    type: "flatten-base",
    label: "Flatten base",
    menu: "Cut a flat bottom so the part sits on the plate.",
    description: "Cut a flat face at the bottom of the shape so it sits on the plate, removing the given height from the lowest point.",
    schema: z.object({ heightMm: mm(0, 500) }),
    defaults: { heightMm: 1 },
    cost: "fast",
    target: "solid",
    summary: (p) => `Flatten base by ${p.heightMm} mm`,
  }),
  twist: define({
    type: "twist",
    label: "Twist",
    menu: "Twist the shape about an axis, more towards the far end.",
    description: "Twist the shape about an axis: each slice turns by an angle that grows from zero at the base to the full angle at the far end. Flat faces are refined to the resolution so they curve smoothly.",
    schema: z.object({
      angleDeg: z.number().min(-720).max(720),
      axis: z.enum(AXES),
      /** Edge length flat faces are split to before warping. Smaller is smoother and heavier. */
      resolutionMm: mm(0.3, 20),
    }),
    defaults: { angleDeg: 90, axis: "z", resolutionMm: 1.5 },
    cost: "fast",
    target: "solid",
    summary: (p) => `Twist ${p.angleDeg} degrees about ${p.axis.toUpperCase()}`,
  }),
  taper: define({
    type: "taper",
    label: "Taper",
    menu: "Narrow or widen the shape towards the far end.",
    description: "Scale the shape across an axis from full size at the base to a factor at the far end, like a frustum. Under 1 narrows the top, over 1 widens it.",
    schema: z.object({
      factorTop: z.number().min(0.05).max(3),
      axis: z.enum(AXES),
      resolutionMm: mm(0.3, 20),
    }),
    defaults: { factorTop: 0.5, axis: "z", resolutionMm: 1.5 },
    cost: "fast",
    target: "solid",
    summary: (p) => `Taper to ${p.factorTop}× along ${p.axis.toUpperCase()}`,
  }),
  bend: define({
    type: "bend",
    label: "Bend",
    menu: "Curve the shape along its length by an angle.",
    description: "Bend the shape along its length around an axis by an angle, keeping lengths along the arc. About Y it curves the shape along X and lifts the ends, about X along Y, about Z it curves it flat on the plate. A bend tighter than half the thickness would fold and is skipped with a warning.",
    schema: z.object({
      angleDeg: z.number().min(-180).max(180),
      axis: z.enum(AXES),
      resolutionMm: mm(0.3, 20),
    }),
    defaults: { angleDeg: 45, axis: "y", resolutionMm: 1.5 },
    cost: "fast",
    target: "solid",
    summary: (p) => `Bend ${p.angleDeg} degrees about ${p.axis.toUpperCase()}`,
  }),
  "surface-texture": define({
    type: "surface-texture",
    label: "Surface texture",
    menu: "Cut a repeating texture into the surface.",
    description: "Cut a repeating texture into the surface: noise, knurl, hexagons, bricks, stripes or dots, with a cell size and a depth. The texture stops short of sharp edges so they stay crisp, never grows the shape, and can be limited to the top or to the sides (sides keeps the bottom flat for printing).",
    schema: z.object({
      pattern: z.enum(["noise", "knurl", "hex", "bricks", "stripes", "dots"]),
      /** Height from the deepest point of the texture to the original surface. */
      depthMm: mm(0.05, 5),
      /** Cell size of the pattern. */
      scaleMm: mm(0.5, 50),
      /** Edge length the surface is split to before displacing. Smaller is finer and heavier. */
      resolutionMm: mm(0.2, 10),
      faces: z.enum(["all", "top", "sides"]),
    }),
    defaults: { pattern: "knurl", depthMm: 0.4, scaleMm: 3, resolutionMm: 1, faces: "all" },
    cost: "slow",
    target: "solid",
    summary: (p) => `${shortEnum(p.pattern)} texture, ${p.depthMm} mm deep, ${p.scaleMm} mm cells, ${lower(shortEnum(p.faces))}`,
  }),
  "pattern-cut": define({
    type: "pattern-cut",
    label: "Pattern cut",
    menu: "Punch a grid of holes straight through the shape.",
    description: "Perforate the shape with a grid of holes straight through along an axis: circles, hexagons (honeycomb), squares or slots of a size, with a gap between holes and a solid margin from the edge. Stops with a warning above 2,500 holes.",
    schema: z.object({
      pattern: z.enum(["circles", "hex", "squares", "slots"]),
      /** Hole size: diameter, across flats, side, or slot length (slots are a third as wide). */
      sizeMm: mm(0.5, 100),
      /** Solid material between neighbouring holes. */
      spacingMm: mm(0.5, 100),
      /** Kept solid from the edge of the shape's bounds. */
      marginMm: mm(0, 100),
      axis: z.enum(AXES),
    }),
    defaults: { pattern: "circles", sizeMm: 4, spacingMm: 3, marginMm: 3, axis: "z" },
    cost: "fast",
    target: "solid",
    summary: (p) => `${p.sizeMm} mm ${lower(enumLabel(p.pattern))}, ${p.spacingMm} mm apart, through ${p.axis.toUpperCase()}`,
  }),
} as const;

export type OpType = keyof typeof OPS;
export const OP_TYPES = Object.keys(OPS) as OpType[];
// Own keys only: `in` also answers yes for what every object inherits ("constructor"), and a link can carry any type.
export const isOpType = (type: string): type is OpType => Object.prototype.hasOwnProperty.call(OPS, type);

export type OpParams<T extends OpType> = z.infer<(typeof OPS)[T]["schema"]>;

/** Validate op params against the registry, filling defaults. */
export function parseOpParams<T extends OpType>(type: T, params: unknown): OpParams<T> {
  const definition = OPS[type];
  return definition.schema.parse({ ...definition.defaults, ...(params as object) }) as OpParams<T>;
}

export function opSummary(type: string, params: Record<string, unknown>, context: SummaryContext = {}) {
  if (!isOpType(type)) return `Unknown operation "${type}"`;
  try {
    const definition = OPS[type] as OpDefinition;
    return definition.summary(parseOpParams(type, params), context);
  } catch (error) {
    return opParamsError(type, error);
  }
}

/** A failed parse of op params as a sentence naming the field and the fix. */
export function opParamsError(type: OpType, error: unknown): string {
  const issue = (error as { issues?: Array<{ path?: PropertyKey[] }> })?.issues?.[0];
  if (type === "boolean" && issue?.path?.[0] === "withNodeId") return "Boolean needs a second object. Choose one under With object.";
  return describeIssue(OPS[type].label, error, (key) => opParamMeta(type, key));
}
