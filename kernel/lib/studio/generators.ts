// GENERATED from Depthue Studio (src/lib/studio/generators.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The generator registry: ready-made parametric parts (vase, gear, keychain,
 * QR plate, box with lid, sign). One definition drives the inspector form
 * (labels, ranges, defaults), kernel validation (the zod schema), the Add menu
 * and the copilot's make_<id> tools. Adding a generator is a registry entry
 * here plus a build function under kernel/generators/; the document union,
 * the inspector and the copilot pick it up on their own.
 *
 * Pure data: no DOM, no Manifold. The kernel worker, the inspector, the
 * copilot (server and browser) and the Node tests all import this file.
 */
import { z } from "zod";
import qrcode from "qrcode-generator";
import { DEFAULT_FONT, FONT_IDS } from "./fonts";

const mm = (min: number, max: number) => z.number().min(min).max(max);
const fmt = (n: number) => Number(n.toFixed(2)).toString();

export type GeneratorGroup = "Household" | "Mechanical" | "Keepsakes" | "Print" | "Laser";
export type GeneratorCost = "instant" | "fast" | "slow";

/** A parameter value as the document stores it. */
export type GeneratorParamValue = number | string | boolean;
export type GeneratorParams = Record<string, GeneratorParamValue>;

export type GeneratorDefinition<S extends z.ZodObject = z.ZodObject> = {
  id: string;
  label: string;
  /** One or two sentences for the inspector and for the copilot. */
  description: string;
  group: GeneratorGroup;
  /** A Phosphor icon name without the Icon suffix ("Gear"); the UI resolves it. */
  icon: string;
  schema: S;
  defaults: z.infer<S>;
  cost: GeneratorCost;
  /** Short line for the scene list and the inspector, from the params. */
  summary: (params: z.infer<S>) => string;
  /** Param names that hold asset ids (masks). The document's referencedAssets and the kernel's asset refs read them. */
  assetParams?: string[];
};

function define<S extends z.ZodObject>(definition: GeneratorDefinition<S>) {
  return definition;
}

export const VASE_PROFILES = ["classic", "bulb", "flare", "hourglass", "straight", "bowl"] as const;
export const PRESSURE_ANGLES = ["14.5", "20", "25"] as const;
export const KEYCHAIN_SHAPES = ["rounded", "pill", "circle", "dogtag", "heart"] as const;
export const ORNAMENT_SHAPES = ["bauble", "star", "tree", "heart"] as const;
export const QR_LEVELS = ["L", "M", "Q", "H"] as const;

// The library keeps only the low byte of each UTF-16 unit; scanners read UTF-8.
qrcode.stringToBytes = (s: string) => Array.from(new TextEncoder().encode(s));

/**
 * The module grid of a QR code, smallest version that fits. Byte mode, UTF-8.
 * Returns null when the content does not fit in any version at that level.
 */
export function qrModules(content: string, level: (typeof QR_LEVELS)[number]): { size: number; dark: (row: number, col: number) => boolean } | null {
  try {
    const qr = qrcode(0, level);
    qr.addData(content, "Byte");
    qr.make();
    const size = qr.getModuleCount();
    return { size, dark: (row, col) => qr.isDark(row, col) };
  } catch {
    return null;
  }
}

/** Gear geometry the registry and the kernel agree on, in mm. */
export function gearSizes(p: { moduleMm: number; teeth: number; profileShift: number; internal: boolean; rimMm: number }) {
  const pitch = p.moduleMm * p.teeth;
  const outside = p.internal ? pitch + 2.5 * p.moduleMm + 2 * p.rimMm : pitch + 2 * p.moduleMm * (1 + p.profileShift);
  const root = p.internal ? pitch + 2.5 * p.moduleMm : pitch - 2 * p.moduleMm * (1.25 - p.profileShift);
  return { pitch, outside, root };
}

export const GENERATORS = {
  vase: define({
    id: "vase",
    label: "Vase",
    description:
      "A vase from a profile preset: height, width, neck, wall and bottom thickness, with optional ribs and a twist. Wall 0 makes it solid for the slicer's vase (spiral) mode, where the slicer prints the single wall itself. Any other wall builds a hollow vase with a floor.",
    group: "Household",
    icon: "FlowerTulip",
    schema: z.object({
      profile: z.enum(VASE_PROFILES),
      heightMm: mm(40, 400),
      widthMm: mm(30, 300),
      /** Top opening diameter as a fraction of the width. */
      neckRatio: z.number().min(0.3).max(1.2),
      /** 0 means solid, for slicer vase mode. */
      wallMm: mm(0, 6),
      bottomMm: mm(1, 10),
      twistDeg: z.number().min(-720).max(720),
      ribs: z.number().int().min(0).max(64),
      ribDepthMm: mm(0, 10),
      segments: z.number().int().min(24).max(256),
    }),
    defaults: { profile: "classic", heightMm: 150, widthMm: 90, neckRatio: 0.6, wallMm: 1.6, bottomMm: 2, twistDeg: 0, ribs: 0, ribDepthMm: 2, segments: 96 },
    cost: "fast",
    summary: (p) =>
      `${p.profile[0].toUpperCase()}${p.profile.slice(1)} vase, ${fmt(p.widthMm)} x ${fmt(p.heightMm)} mm, ${p.wallMm > 0 ? `${fmt(p.wallMm)} mm wall` : "solid for vase mode"}${p.ribs ? `, ${p.ribs} ribs` : ""}${p.twistDeg ? `, ${fmt(p.twistDeg)} degree twist` : ""}`,
  }),
  gear: define({
    id: "gear",
    label: "Gear",
    description:
      "An involute spur gear from module, tooth count and pressure angle, with bore, keyway, hub, backlash, profile shift and an optional tooth chamfer. Internal makes a ring gear with the teeth pointing inward. Pitch diameter is module times teeth.",
    group: "Mechanical",
    icon: "Gear",
    schema: z.object({
      moduleMm: mm(0.5, 10),
      teeth: z.number().int().min(6).max(200),
      pressureAngleDeg: z.enum(PRESSURE_ANGLES),
      thicknessMm: mm(1, 100),
      /** 0 means no bore. */
      boreMm: mm(0, 100),
      /** Keyway width; 0 means none. The keyway is half as deep as it is wide. */
      keywayMm: mm(0, 20),
      /** Hub on top of the gear; 0 means none. */
      hubDiameterMm: mm(0, 200),
      hubHeightMm: mm(0, 100),
      backlashMm: mm(0, 1),
      profileShift: z.number().min(-0.5).max(0.5),
      /** Chamfer on the tooth edges at both faces; 0 means none. */
      chamferMm: mm(0, 3),
      /** Ring gear: teeth point inward and a rim surrounds them. */
      internal: z.boolean(),
      /** Ring width outside the root circle of an internal gear. */
      rimMm: mm(1, 50),
    }),
    defaults: { moduleMm: 2, teeth: 20, pressureAngleDeg: "20", thicknessMm: 6, boreMm: 5, keywayMm: 0, hubDiameterMm: 0, hubHeightMm: 0, backlashMm: 0, profileShift: 0, chamferMm: 0, internal: false, rimMm: 4 },
    cost: "fast",
    summary: (p) => {
      const s = gearSizes(p);
      return `${p.internal ? "Ring gear" : "Spur gear"}, ${p.teeth} teeth, module ${fmt(p.moduleMm)}: pitch ${fmt(s.pitch)} mm, ${p.internal ? "outer" : "outside"} ${fmt(s.outside)} mm`;
    },
  }),
  keychain: define({
    id: "keychain",
    label: "Keychain",
    description:
      "A name tag with a ring hole: text in a bundled font on a rounded, pill, round, dog tag or heart plate, raised or engraved, with an optional rim. The width follows the text unless fixed, and letters always sit on the plate.",
    group: "Keepsakes",
    icon: "Tag",
    schema: z.object({
      text: z.string().min(1).max(24),
      font: z.enum(FONT_IDS),
      shape: z.enum(KEYCHAIN_SHAPES),
      /** 0 means auto from the text, at least 25 mm. */
      widthMm: mm(0, 200),
      heightMm: mm(10, 60),
      thicknessMm: mm(2, 8),
      /** Raised rim width around the edge; 0 means none. */
      borderMm: mm(0, 4),
      textStyle: z.enum(["raised", "engraved"]),
      /** Raised height, or engraved depth (capped so it never cuts through). */
      textHeightMm: mm(0.4, 3),
      holeMm: mm(2, 8),
    }),
    defaults: { text: "DEPTHUE", font: DEFAULT_FONT, shape: "rounded", widthMm: 0, heightMm: 20, thicknessMm: 3, borderMm: 1, textStyle: "raised", textHeightMm: 1, holeMm: 4 },
    cost: "fast",
    summary: (p) => `"${p.text}" on a ${p.shape === "dogtag" ? "dog tag" : p.shape} plate, ${fmt(p.heightMm)} mm high, ${p.textStyle} letters`,
  }),
  qr: define({
    id: "qr",
    label: "QR code plate",
    description:
      "A scannable QR code as a plate: the content, error correction, module size and quiet zone set the plate. The code can stand up, be cut in, or sit flush as a second shell for a two colour print. Optional keychain hole.",
    group: "Print",
    icon: "QrCode",
    schema: z.object({
      content: z.string().min(1).max(500),
      errorCorrection: z.enum(QR_LEVELS),
      moduleMm: mm(0.6, 4),
      /** Quiet zone in modules on every side. */
      borderModules: z.number().int().min(1).max(6),
      plateMm: mm(1, 6),
      /** Flush: the modules are a separate shell at plate height, for a two colour print. */
      codeStyle: z.enum(["raised", "engraved", "flush"]),
      codeHeightMm: mm(0.4, 3),
      cornerMm: mm(0, 10),
      /** 0 means no hole. */
      holeMm: mm(0, 8),
    }),
    defaults: { content: "https://depthue.com", errorCorrection: "M", moduleMm: 1.5, borderModules: 2, plateMm: 2, codeStyle: "raised", codeHeightMm: 1, cornerMm: 2, holeMm: 0 },
    cost: "fast",
    summary: (p) => {
      const grid = qrModules(p.content, p.errorCorrection);
      if (!grid) return "QR code: too much content for one code";
      const side = (grid.size + 2 * p.borderModules) * p.moduleMm;
      return `QR ${grid.size} x ${grid.size} modules of ${fmt(p.moduleMm)} mm, ${fmt(side)} mm plate, ${p.codeStyle}${p.codeStyle === "flush" ? " (two shells)" : ""}`;
    },
  }),
  box: define({
    id: "box",
    label: "Box with lid",
    description:
      "A print box sized from the inside: inner width, depth and height, wall and floor, rounded corners. The lid slips over the box with a clearance or sits in as an inset lip. Both parts print open side up; both together is one object with two shells, side by side.",
    group: "Print",
    icon: "Package",
    schema: z.object({
      innerWidthMm: mm(10, 300),
      innerDepthMm: mm(10, 300),
      innerHeightMm: mm(10, 300),
      wallMm: mm(0.8, 6),
      bottomMm: mm(0.8, 6),
      /** Outer corner radius. */
      cornerMm: mm(0, 20),
      lidStyle: z.enum(["slip", "inset"]),
      /** Gap between the lid and the box on each side. */
      clearanceMm: mm(0, 1),
      lidHeightMm: mm(3, 60),
      fingerNotch: z.boolean(),
      part: z.enum(["box", "lid", "both"]),
    }),
    defaults: { innerWidthMm: 60, innerDepthMm: 40, innerHeightMm: 30, wallMm: 1.6, bottomMm: 1.6, cornerMm: 3, lidStyle: "slip", clearanceMm: 0.3, lidHeightMm: 10, fingerNotch: true, part: "both" },
    cost: "fast",
    summary: (p) => {
      const outer = `${fmt(p.innerWidthMm + 2 * p.wallMm)} x ${fmt(p.innerDepthMm + 2 * p.wallMm)} x ${fmt(p.innerHeightMm + p.bottomMm)} mm`;
      return p.part === "both" ? `Box ${outer} with ${p.lidStyle} lid, both parts (two shells)` : p.part === "box" ? `Box ${outer}, no lid` : `${p.lidStyle === "slip" ? "Slip" : "Inset"} lid for a ${outer} box`;
    },
  }),
  sign: define({
    id: "sign",
    label: "Sign",
    description:
      "A sign or name plate: up to three lines of text in a bundled font, raised or engraved on a rounded or oval plate that follows the text with a margin, with mounting holes and an optional frame rim.",
    group: "Keepsakes",
    icon: "Signpost",
    schema: z.object({
      line1: z.string().min(1).max(40),
      line2: z.string().max(40),
      line3: z.string().max(40),
      font: z.enum(FONT_IDS),
      /** Cap height of the letters. */
      letterMm: mm(4, 100),
      /** Line pitch as a multiple of the letter height. */
      lineSpacing: z.number().min(0.8).max(2.5),
      plateShape: z.enum(["rounded", "oval"]),
      marginMm: mm(2, 40),
      plateMm: mm(1, 20),
      textStyle: z.enum(["raised", "engraved"]),
      textHeightMm: mm(0.4, 5),
      holes: z.enum(["none", "two", "four"]),
      holeMm: mm(2, 10),
      /** A raised rim around the edge, as high as the letters. */
      frame: z.boolean(),
    }),
    defaults: { line1: "WELCOME", line2: "", line3: "", font: DEFAULT_FONT, letterMm: 14, lineSpacing: 1.3, plateShape: "rounded", marginMm: 8, plateMm: 3, textStyle: "raised", textHeightMm: 1.2, holes: "two", holeMm: 4, frame: false },
    cost: "fast",
    summary: (p) => {
      const lines = [p.line1, p.line2, p.line3].filter((l) => l.trim()).length;
      return `${p.plateShape === "oval" ? "Oval" : "Rounded"} sign, ${lines} ${lines === 1 ? "line" : "lines"} of ${fmt(p.letterMm)} mm ${p.textStyle} letters${p.holes === "none" ? "" : `, ${p.holes} holes`}`;
    },
  }),
  ornament: define({
    id: "ornament",
    label: "Ornament",
    description:
      "A flat Christmas ornament: a bauble, star, tree or heart with a hanging tab, a name and an optional second line such as the year, raised or engraved, with an optional rim. Raised letters can be printed in a second colour with one filament change.",
    group: "Keepsakes",
    icon: "TreeEvergreen",
    schema: z.object({
      shape: z.enum(ORNAMENT_SHAPES),
      text: z.string().min(1).max(16),
      /** A smaller second line under the name; empty for none. */
      line2: z.string().max(16),
      font: z.enum(FONT_IDS),
      /** Height of the shape, without the hanging tab. */
      sizeMm: mm(40, 150),
      thicknessMm: mm(2, 8),
      /** Raised rim width around the edge; 0 means none. */
      borderMm: mm(0, 4),
      textStyle: z.enum(["raised", "engraved"]),
      /** Raised height, or engraved depth (capped so it never cuts through). */
      textHeightMm: mm(0.4, 3),
      holeMm: mm(2, 6),
    }),
    defaults: { shape: "bauble", text: "EMMA", line2: "2026", font: DEFAULT_FONT, sizeMm: 80, thicknessMm: 3, borderMm: 1.5, textStyle: "raised", textHeightMm: 1, holeMm: 3.5 },
    cost: "fast",
    summary: (p) =>
      `${p.shape[0].toUpperCase()}${p.shape.slice(1)} ornament "${p.text}"${p.line2.trim() ? ` and "${p.line2.trim()}"` : ""}, ${fmt(p.sizeMm)} mm tall, ${p.textStyle} letters${p.textStyle === "raised" ? `: change filament at ${fmt(p.thicknessMm)} mm for two colours` : ""}`,
  }),
  gridfinity: define({
    id: "gridfinity",
    label: "Gridfinity",
    description:
      "A Gridfinity bin or baseplate to the open standard: 42 mm grid, 7 mm height units, bins 0.5 mm under the grid with the stepped foot, an optional stacking lip, dividers, a label shelf and magnet or screw holes. A baseplate is an open grid frame the bins drop into.",
    group: "Print",
    icon: "GridFour",
    schema: z.object({
      part: z.enum(["bin", "baseplate"]),
      unitsX: z.number().int().min(1).max(10),
      unitsY: z.number().int().min(1).max(10),
      /** Total height in 7 mm units, base included, lip excluded. */
      heightUnits: z.number().int().min(2).max(20),
      wallMm: mm(0.8, 2.4),
      dividersX: z.number().int().min(0).max(9),
      dividersY: z.number().int().min(0).max(9),
      stackingLip: z.boolean(),
      labelTab: z.boolean(),
      magnetHoles: z.boolean(),
      screwHoles: z.boolean(),
    }),
    defaults: { part: "bin", unitsX: 2, unitsY: 1, heightUnits: 3, wallMm: 1.2, dividersX: 0, dividersY: 0, stackingLip: true, labelTab: false, magnetHoles: false, screwHoles: false },
    cost: "fast",
    summary: (p) =>
      p.part === "baseplate"
        ? `Gridfinity baseplate, ${p.unitsX} x ${p.unitsY} (${p.unitsX * 42} x ${p.unitsY * 42} mm)`
        : `Gridfinity bin ${p.unitsX} x ${p.unitsY} x ${p.heightUnits}u (${fmt(p.unitsX * 42 - 0.5)} x ${fmt(p.unitsY * 42 - 0.5)} x ${p.heightUnits * 7}${p.stackingLip ? " + 4.4 lip" : ""} mm)${p.dividersX + p.dividersY ? `, ${(p.dividersX + 1) * (p.dividersY + 1)} compartments` : ""}`,
  }),
} as const;

export type GeneratorId = keyof typeof GENERATORS;
export const GENERATOR_IDS = Object.keys(GENERATORS) as GeneratorId[];
export const GENERATOR_LIST: GeneratorDefinition[] = GENERATOR_IDS.map((id) => GENERATORS[id] as GeneratorDefinition);
export const isGeneratorId = (id: string): id is GeneratorId => id in GENERATORS;

export type GeneratorParamsOf<T extends GeneratorId> = z.infer<(typeof GENERATORS)[T]["schema"]>;

/** The definition for an id, or null for an unknown generator (an old document, a typo in a tool call). */
export const generatorById = (id: string): GeneratorDefinition | null => (isGeneratorId(id) ? (GENERATORS[id] as GeneratorDefinition) : null);

/** Validate params against the registry, filling defaults. Throws a ZodError. */
export function parseGeneratorParams<T extends GeneratorId>(id: T, params: unknown): GeneratorParamsOf<T> {
  const definition = GENERATORS[id];
  return definition.schema.parse({ ...definition.defaults, ...((params as object) || {}) }) as GeneratorParamsOf<T>;
}

/** The registry's summary line, or the label when the params do not validate. */
export function generatorSummary(id: string, params: Record<string, unknown>): string {
  const definition = generatorById(id);
  if (!definition) return `Unknown generator "${id}"`;
  try {
    return definition.summary(parseGeneratorParams(id as GeneratorId, params));
  } catch {
    return definition.label;
  }
}

export const generatorLabel = (id: string) => generatorById(id)?.label ?? "Generator";

/** Param names of a generator that hold asset ids. */
export const generatorAssetParams = (id: string): string[] => generatorById(id)?.assetParams ?? [];

/** Human labels and steps for params; "generator.param" wins over the plain param name. */
export const GENERATOR_LABELS: Record<string, { label: string; suffix?: string; step?: number; hint?: string }> = {
  // shared
  heightMm: { label: "Height", suffix: "mm", step: 1 },
  widthMm: { label: "Width", suffix: "mm", step: 1 },
  thicknessMm: { label: "Thickness", suffix: "mm", step: 0.5 },
  wallMm: { label: "Wall thickness", suffix: "mm", step: 0.2 },
  bottomMm: { label: "Floor thickness", suffix: "mm", step: 0.2 },
  cornerMm: { label: "Corner radius", suffix: "mm", step: 0.5 },
  segments: { label: "Smoothness (segments)", step: 4 },
  text: { label: "Text" },
  font: { label: "Font" },
  shape: { label: "Shape" },
  textStyle: { label: "Letters" },
  textHeightMm: { label: "Letter relief", suffix: "mm", step: 0.1 },
  holeMm: { label: "Hole diameter", suffix: "mm", step: 0.5 },
  marginMm: { label: "Margin", suffix: "mm", step: 0.5 },
  // vase
  "vase.profile": { label: "Profile" },
  "vase.neckRatio": { label: "Neck (top opening as a fraction of the width)", step: 0.05 },
  "vase.wallMm": { label: "Wall thickness (0 = solid, for vase mode)", suffix: "mm", step: 0.2 },
  "vase.twistDeg": { label: "Twist", suffix: "°", step: 15 },
  "vase.ribs": { label: "Ribs" },
  "vase.ribDepthMm": { label: "Rib depth", suffix: "mm", step: 0.5 },
  // gear
  "gear.moduleMm": { label: "Module", suffix: "mm", step: 0.25 },
  "gear.teeth": { label: "Teeth" },
  "gear.pressureAngleDeg": { label: "Pressure angle" },
  "gear.boreMm": { label: "Bore diameter (0 = none)", suffix: "mm", step: 0.5 },
  "gear.keywayMm": { label: "Keyway width (0 = none)", suffix: "mm", step: 0.5 },
  "gear.hubDiameterMm": { label: "Hub diameter (0 = none)", suffix: "mm", step: 1 },
  "gear.hubHeightMm": { label: "Hub height", suffix: "mm", step: 1 },
  "gear.backlashMm": { label: "Backlash", suffix: "mm", step: 0.05 },
  "gear.profileShift": { label: "Profile shift (in modules)", step: 0.05 },
  "gear.chamferMm": { label: "Tooth chamfer (0 = none)", suffix: "mm", step: 0.25 },
  "gear.internal": { label: "Internal (ring gear)" },
  "gear.rimMm": { label: "Ring width", suffix: "mm", step: 0.5 },
  // keychain
  "keychain.widthMm": { label: "Width (0 = fit the text)", suffix: "mm", step: 1 },
  "keychain.borderMm": { label: "Rim width (0 = none)", suffix: "mm", step: 0.25 },
  // qr
  "qr.content": { label: "Content (URL, text, Wi-Fi string)" },
  "qr.errorCorrection": { label: "Error correction" },
  "qr.moduleMm": { label: "Module size", suffix: "mm", step: 0.1 },
  "qr.borderModules": { label: "Quiet zone (modules)" },
  "qr.plateMm": { label: "Plate thickness", suffix: "mm", step: 0.5 },
  "qr.codeStyle": { label: "Code" },
  "qr.codeHeightMm": { label: "Code relief", suffix: "mm", step: 0.1 },
  "qr.holeMm": { label: "Keychain hole (0 = none)", suffix: "mm", step: 0.5 },
  // box
  "box.innerWidthMm": { label: "Inner width", suffix: "mm", step: 1 },
  "box.innerDepthMm": { label: "Inner depth", suffix: "mm", step: 1 },
  "box.innerHeightMm": { label: "Inner height", suffix: "mm", step: 1 },
  "box.lidStyle": { label: "Lid" },
  "box.clearanceMm": { label: "Lid clearance", suffix: "mm", step: 0.05 },
  "box.lidHeightMm": { label: "Lid height", suffix: "mm", step: 1 },
  "box.fingerNotch": { label: "Finger notch" },
  "box.part": { label: "Part" },
  // ornament
  "ornament.text": { label: "Text" },
  "ornament.line2": { label: "Second line (optional)" },
  "ornament.sizeMm": { label: "Height", suffix: "mm", step: 5 },
  "ornament.borderMm": { label: "Rim width (0 = none)", suffix: "mm", step: 0.25 },
  "ornament.holeMm": { label: "Hanging hole", suffix: "mm", step: 0.5 },
  // sign
  "sign.line1": { label: "Line 1" },
  "sign.line2": { label: "Line 2" },
  "sign.line3": { label: "Line 3" },
  "sign.letterMm": { label: "Letter height", suffix: "mm", step: 1 },
  "sign.lineSpacing": { label: "Line spacing", step: 0.05 },
  "sign.plateShape": { label: "Plate" },
  "sign.plateMm": { label: "Plate thickness", suffix: "mm", step: 0.5 },
  "sign.holes": { label: "Mounting holes" },
  "sign.frame": { label: "Frame rim" },
  "gridfinity.part": { label: "Part" },
  "gridfinity.unitsX": { label: "Width (grid units of 42 mm)" },
  "gridfinity.unitsY": { label: "Depth (grid units of 42 mm)" },
  "gridfinity.heightUnits": { label: "Height (units of 7 mm, bins only)" },
  "gridfinity.wallMm": { label: "Wall thickness", suffix: "mm", step: 0.1 },
  "gridfinity.dividersX": { label: "Dividers across the width" },
  "gridfinity.dividersY": { label: "Dividers across the depth" },
  "gridfinity.stackingLip": { label: "Stacking lip" },
  "gridfinity.labelTab": { label: "Label shelf" },
  "gridfinity.magnetHoles": { label: "Magnet holes (6 x 2 mm)" },
  "gridfinity.screwHoles": { label: "Screw holes (M3)" },
};

/** Labels for enum values the generators use, beyond the font names. */
export const GENERATOR_ENUM_LABELS: Record<string, string> = {
  classic: "Classic",
  bulb: "Bulb",
  flare: "Flare",
  hourglass: "Hourglass",
  straight: "Straight",
  bowl: "Bowl",
  "14.5": "14.5 degrees",
  "20": "20 degrees",
  "25": "25 degrees",
  rounded: "Rounded rectangle",
  pill: "Pill",
  circle: "Circle",
  dogtag: "Dog tag",
  heart: "Heart",
  bauble: "Bauble",
  star: "Star",
  tree: "Tree",
  raised: "Raised",
  engraved: "Engraved",
  flush: "Flush (second shell for two colours)",
  L: "L (7%, smallest code)",
  M: "M (15%)",
  Q: "Q (25%)",
  H: "H (30%, most robust)",
  slip: "Slips over the box",
  inset: "Inset lip",
  box: "Box only",
  bin: "Bin",
  baseplate: "Baseplate",
  lid: "Lid only",
  both: "Box and lid side by side",
  oval: "Oval",
  none: "None",
  two: "Two",
  four: "Four",
};

/** Label meta for a param of a generator: the generator-specific entry, the shared one, or the name. */
export function generatorParamMeta(generator: string, param: string) {
  return GENERATOR_LABELS[`${generator}.${param}`] ?? GENERATOR_LABELS[param] ?? { label: param };
}
