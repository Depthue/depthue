// GENERATED from Depthue Studio (src/lib/studio/machine-list.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The machines Studio knows, and what a project's machine means for the
 * plate, the checks and the export. Pure data and functions: no React, no
 * store, so the editor store and the kernel callers can use it.
 *
 * Every number comes from the maker's own page, kept in `url` with the date it
 * was read. A number the maker does not state is left out: `featureMm` then
 * falls back to a typical value for the kind, marked "typical", and the
 * machine's work height to the plate height Studio used before.
 *
 * A project stores its machine in `bed.preset` (the machine id) next to the
 * plate size it already had, so no document field changes. The presets
 * projects used before this list still resolve (LEGACY below).
 */
import type { Bed } from "./document";
import { THIN_WALL_MM } from "./kernel/limits";

export type MachineKind = "fdm" | "resin" | "laser" | "cnc";

export type MachineData = {
  id: string;
  maker: string;
  model: string;
  /** How Studio names it, when "maker model" reads badly ("Prusa MK4S", not "Prusa Research Original Prusa MK4S"). */
  name?: string;
  kind: MachineKind;
  /** Build volume or work area as the maker states it, millimetres. Z when stated. */
  areaMm: [number, number] | [number, number, number];
  /** Nozzle (FDM), pixel (resin) or spot (laser) size, when the maker states one. */
  featureMm?: number;
  /** The maker's page the numbers came from. */
  url: string;
  /** When that page was read, ISO date. */
  readOn: string;
  note?: string;
};

export type Machine = {
  id: string;
  /** "Bambu Lab X1C", or "Custom size". */
  name: string;
  maker: string;
  model: string;
  kind: MachineKind;
  /** X, Y and Z in millimetres. Z is the plate height Studio uses when the maker gives none. */
  areaMm: [number, number, number];
  /** The smallest feature this machine makes: nozzle, pixel, spot, or a typical value for the kind. */
  featureMm: number;
  /** Whether `featureMm` is the maker's number or the typical value for the kind. */
  featureFrom: "maker" | "typical";
  /** The thinnest wall the checks accept on this machine. */
  minWallMm: number;
  url?: string;
  readOn?: string;
  custom: boolean;
};

export const KIND_LABEL: Record<MachineKind, string> = { fdm: "3D printer", resin: "Resin printer", laser: "Laser", cnc: "CNC" };
export const KIND_GROUP: Record<MachineKind, string> = { fdm: "Filament printers", resin: "Resin printers", laser: "Lasers", cnc: "CNC routers" };

/** Typical smallest features when the maker gives none: a 0.4 mm nozzle, a 50 micron pixel, a 0.1 mm spot, a 1 mm bit. */
const TYPICAL_FEATURE: Record<MachineKind, number> = { fdm: 0.4, resin: 0.05, laser: 0.1, cnc: 1 };
/** Z for a work area the maker states in X and Y only. */
const FLAT_HEIGHT: Record<MachineKind, number> = { fdm: 250, resin: 200, laser: 50, cnc: 50 };
/** The wall limit Studio used before machines: still the limit for anything but a filament printer with a known nozzle. */
export const DEFAULT_MIN_WALL_MM = THIN_WALL_MM;

/**
 * The thinnest wall the checks accept. A filament printer lays a wall as two
 * lines of the nozzle's width, so twice the nozzle; every other machine keeps
 * the 0.8 mm Studio always used.
 */
export function minWallFor(kind: MachineKind, featureMm: number, featureFrom: Machine["featureFrom"]) {
  if (kind === "fdm" && featureFrom === "maker") return Math.round(featureMm * 2 * 100) / 100;
  return DEFAULT_MIN_WALL_MM;
}

/**
 * Read from each maker's own page on 2026-12-10 (the quoted text for every number is in the Studio 2.0 job,
 * c/research/machines-notes.md). Sizes the maker gives in inches only are converted at 25.4 mm and say so in
 * `note`. A pixel or spot that is not square gives its larger side.
 */
export const MACHINES: MachineData[] = [
  { id: "bambu-a1", maker: "Bambu Lab", model: "A1", kind: "fdm", areaMm: [256, 256, 256], featureMm: 0.4, url: "https://bambulab.com/en/a1/tech-specs", readOn: "2026-12-10" },
  { id: "bambu-a1-mini", maker: "Bambu Lab", model: "A1 mini", kind: "fdm", areaMm: [180, 180, 180], featureMm: 0.4, url: "https://bambulab.com/en/a1-mini/tech-specs", readOn: "2026-12-10" },
  { id: "bambu-h2d", maker: "Bambu Lab", model: "H2D", kind: "fdm", areaMm: [325, 320, 325], featureMm: 0.4, url: "https://bambulab.com/en/h2d/tech-specs", readOn: "2026-12-10", note: "Single nozzle printing. Dual nozzle printing is 300 x 320 x 320 mm" },
  { id: "bambu-p1s", maker: "Bambu Lab", model: "P1S", kind: "fdm", areaMm: [256, 256, 256], featureMm: 0.4, url: "https://us.store.bambulab.com/products/p1s", readOn: "2026-12-10", note: "Official Bambu Lab store. Page footnote: Bambu Studio sets the default printable height to 250 mm" },
  { id: "prusa-mk4s", maker: "Prusa Research", model: "Original Prusa MK4S", name: "Prusa MK4S", kind: "fdm", areaMm: [250, 210, 220], featureMm: 0.4, url: "https://www.prusa3d.com/product/original-prusa-mk4s-3d-printer-5/", readOn: "2026-12-10" },
  { id: "prusa-core-one-plus", maker: "Prusa Research", model: "CORE One+", name: "Prusa CORE One+", kind: "fdm", areaMm: [250, 220, 270], featureMm: 0.4, url: "https://www.prusa3d.com/product/prusa-core-one/", readOn: "2026-12-10", note: "The CORE One page now sells the CORE One+ (Gen 2)" },
  { id: "prusa-xl-plus", maker: "Prusa Research", model: "Prusa XL+", name: "Prusa XL+", kind: "fdm", areaMm: [360, 360, 360], url: "https://www.prusa3d.com/product/original-prusa-xl-assembled-single-toolhead-3d-printer/", readOn: "2026-12-10", note: "Single-Tool page; the XL URL now sells the XL+. Default nozzle diameter not stated" },
  { id: "creality-ender-3-v3", maker: "Creality", model: "Ender-3 V3", name: "Creality Ender-3 V3", kind: "fdm", areaMm: [220, 220, 250], featureMm: 0.4, url: "https://www.creality.com/products/creality-ender-3-v3", readOn: "2026-12-10" },
  { id: "elegoo-neptune-4-pro", maker: "ELEGOO", model: "Neptune 4 Pro", name: "Elegoo Neptune 4 Pro", kind: "fdm", areaMm: [225, 225, 265], url: "https://us.elegoo.com/products/elegoo-neptune-4-pro-fdm-3d-printer", readOn: "2026-12-10", note: "Nozzle diameter not stated" },
  { id: "anycubic-kobra-4", maker: "Anycubic", model: "Kobra 4", kind: "fdm", areaMm: [260, 260, 260], featureMm: 0.4, url: "https://store.anycubic.com/products/kobra-4-combo-3d-printer", readOn: "2026-12-10", note: "Kobra 4 Combo page. The Kobra 3 Combo URL redirects here" },
  { id: "elegoo-saturn-4-ultra-16k", maker: "ELEGOO", model: "Saturn 4 Ultra 16K", name: "Elegoo Saturn 4 Ultra 16K", kind: "resin", areaMm: [211.68, 118.37, 220], featureMm: 0.019, url: "https://us.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer", readOn: "2026-12-10", note: "XY 14 x 19 um; featureMm is the larger side" },
  { id: "elegoo-saturn-4-ultra", maker: "ELEGOO", model: "Saturn 4 Ultra", name: "Elegoo Saturn 4 Ultra", kind: "resin", areaMm: [218.88, 122.88, 220], featureMm: 0.024, url: "https://us.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer", readOn: "2026-12-10", note: "12K model, from the comparison table on the 16K page. XY 19 x 24 um; featureMm is the larger side" },
  { id: "elegoo-mars-5-ultra", maker: "ELEGOO", model: "Mars 5 Ultra", name: "Elegoo Mars 5 Ultra", kind: "resin", areaMm: [153.36, 77.76, 165], featureMm: 0.018, url: "https://us.elegoo.com/products/mars-5-ultra-9k-7inch-monochrome-lcd-resin-3d-printer", readOn: "2026-12-10" },
  { id: "anycubic-photon-mono-m7-pro", maker: "Anycubic", model: "Photon Mono M7 Pro", kind: "resin", areaMm: [223, 126, 230], featureMm: 0.0248, url: "https://store.anycubic.com/products/photon-mono-m7-pro", readOn: "2026-12-10", note: "XY 16.8 x 24.8 um; featureMm is the larger side" },
  { id: "anycubic-photon-mono-4", maker: "Anycubic", model: "Photon Mono 4", kind: "resin", areaMm: [153.4, 87, 165], featureMm: 0.017, url: "https://store.anycubic.com/products/photon-mono-4", readOn: "2026-12-10" },
  { id: "xtool-p2s", maker: "xTool", model: "P2S", kind: "laser", areaMm: [600, 305, 71], featureMm: 0.2, url: "https://www.xtool.com/products/xtool-p2-55w-co2-laser-cutter", readOn: "2026-12-10", note: "55W CO2. Z is max processing height without tray (64 mm with tray, 215 mm with riser base). Spot 0.15 x 0.2 mm; featureMm is the larger side" },
  { id: "xtool-m2", maker: "xTool", model: "M2", kind: "laser", areaMm: [426, 320], featureMm: 0.06, url: "https://www.xtool.com/products/xtool-m2-color-craft-laser-cutter-engraver", readOn: "2026-12-10", note: "Area for the 10W and 20W diode modules. Spot for the 10W module, 0.04 x 0.06 mm. Height not stated. The S1 URL redirects here" },
  { id: "xtool-f2", maker: "xTool", model: "F2", kind: "laser", areaMm: [115, 115, 120], featureMm: 0.08, url: "https://www.xtool.com/pages/laser-machine-comparison", readOn: "2026-12-10", note: "15W diode module, spot 0.08 x 0.06 mm. Z is max processing height. 400 x 115 mm with accessories. The F1 URL redirects to the F2" },
  { id: "glowforge-pro", maker: "Glowforge", model: "Glowforge Pro", name: "Glowforge Pro", kind: "laser", areaMm: [495, 279, 50], url: "https://glowforge.com/b/tech-specs/performance", readOn: "2026-12-10", note: "Performance Series spec, shared with Plus, Pro HD and Plus HD. Cutting area approx 495 wide x 279 deep. Z is max material height (13 mm with tray). Spot size not stated" },
  { id: "glowforge-plus", maker: "Glowforge", model: "Glowforge Plus", name: "Glowforge Plus", kind: "laser", areaMm: [495, 279, 50], url: "https://glowforge.com/b/tech-specs/performance", readOn: "2026-12-10", note: "Performance Series spec, shared with Pro, Pro HD and Plus HD. Cutting area approx 495 wide x 279 deep. Z is max material height (13 mm with tray). Spot size not stated" },
  { id: "glowforge-aura", maker: "Glowforge", model: "Glowforge Aura", name: "Glowforge Aura", kind: "laser", areaMm: [304.8, 304.8, 19.05], url: "https://glowforge.com/b/tech-specs/personal", readOn: "2026-12-10", note: "Inches only on the page (cutting area 12 x 12 in, max material height 3/4 in without tray), converted. Spot size not stated" },
  { id: "glowforge-spark", maker: "Glowforge", model: "Glowforge Spark", name: "Glowforge Spark", kind: "laser", areaMm: [215.9, 279.4, 19.05], url: "https://glowforge.com/b/tech-specs/personal", readOn: "2026-12-10", note: "Inches only on the page (cutting area 8.5 x 11 in, axis order not stated; max material height 3/4 in without tray), converted. Spot size not stated" },
  { id: "ortur-laser-master-3", maker: "Ortur", model: "Laser Master 3", kind: "laser", areaMm: [400, 380], featureMm: 0.08, url: "https://ortur.net/products/ortur-laser-master-3-engraver-cutter-machine", readOn: "2026-12-10", note: "Area for the 20W and 40W modules (10W: 400 x 400 mm). Spot 0.08 x 0.08 mm as stated for the 20W listing. Height not stated" },
  { id: "shapeoko-5-1-pro-4x4", maker: "Carbide 3D", model: "Shapeoko 5.1 Pro 4x4", kind: "cnc", areaMm: [1237, 1237, 155], url: "https://carbide3d.com/shapeoko/shapeoko5pro-specs/", readOn: "2026-12-10", note: "Machine travel and total Z travel from the metric values on the spec page (165 - 10 = 155 mm Z; 140 mm with Sweepy Pro)" },
  { id: "shapeoko-5-1-pro-2x2", maker: "Carbide 3D", model: "Shapeoko 5.1 Pro 2x2", kind: "cnc", areaMm: [623, 623, 155], url: "https://carbide3d.com/shapeoko/shapeoko5pro-specs/", readOn: "2026-12-10", note: "Machine travel and total Z travel from the metric values on the spec page. Shop page shows 24.53 x 24.53 in, Z 6.1 in" },
  { id: "carbide3d-nomad-3", maker: "Carbide 3D", model: "Nomad 3", kind: "cnc", areaMm: [203.2, 203.2, 76.2], url: "https://carbide3d.com/nomad/", readOn: "2026-12-10", note: "Inches only on the page (8 in X and Y, 3 in Z), converted" },
  { id: "inventables-x-carve-pro-4x4", maker: "Inventables", model: "X-Carve Pro 4x4", kind: "cnc", areaMm: [1219.2, 1219.2, 101.6], url: "https://www.inventables.com/pages/x-carve-tech-specs", readOn: "2026-12-10", note: "Inches only on the page (48 x 48 x 4 in work area), converted. Z-axis max travel 6.5 in" },
  { id: "inventables-x-carve-pro-4x2", maker: "Inventables", model: "X-Carve Pro 4x2", kind: "cnc", areaMm: [1219.2, 609.6, 101.6], url: "https://www.inventables.com/pages/x-carve-tech-specs", readOn: "2026-12-10", note: "Inches only on the page (48 x 24 x 4 in work area), converted. Z-axis max travel 6.5 in" },
  { id: "sainsmart-genmitsu-3018-pro", maker: "SainSmart", model: "Genmitsu 3018-PRO", name: "SainSmart Genmitsu 3018-PRO", kind: "cnc", areaMm: [300, 180, 45], url: "https://www.sainsmart.com/products/sainsmart-genmitsu-cnc-router-3018-pro-diy-kit", readOn: "2026-12-10" },
  { id: "sienci-longmill-mk3-30x30", maker: "Sienci Labs", model: "LongMill MK3 30x30", kind: "cnc", areaMm: [812.8, 812.8, 129.54], url: "https://sienci.com/product/longmill-mk3-30x30/", readOn: "2026-12-10", note: "Inches only on the page (32 in cutting width X, 32 in cutting length Y, 5.1 in Z max travel), converted. Z clearance 4.6 in. Successor to the MK2" },
];

/** The plate presets projects used before this list, so every saved project still names its plate. */
const LEGACY: Record<string, { name: string; kind: MachineKind }> = {
  "bambu-a1-mini": { name: "Bambu Lab A1 mini", kind: "fdm" },
  "bambu-x1": { name: "Bambu Lab X1 / P1 / A1", kind: "fdm" },
  "prusa-mk4": { name: "Prusa MK4 / MK4S", kind: "fdm" },
  "prusa-mk3s": { name: "Prusa MK3S", kind: "fdm" },
  "prusa-core-one": { name: "Prusa Core One", kind: "fdm" },
  "prusa-xl": { name: "Prusa XL", kind: "fdm" },
  "bambu-h2d": { name: "Bambu Lab H2D", kind: "fdm" },
  "ender-3": { name: "Creality Ender 3", kind: "fdm" },
  "prusa-mini": { name: "Prusa MINI", kind: "fdm" },
  "resin-8k": { name: "Resin 8K (Saturn 3 / Mars 4 class)", kind: "resin" },
  "laser-400": { name: "Laser bed 400 x 400", kind: "laser" },
  "cnc-300": { name: "CNC 300 x 180", kind: "cnc" },
};

export const CUSTOM_ID = "custom";

function fromData(data: MachineData): Machine {
  const featureFrom = data.featureMm ? "maker" : "typical";
  const featureMm = data.featureMm ?? TYPICAL_FEATURE[data.kind];
  const z = data.areaMm.length === 3 ? data.areaMm[2] : FLAT_HEIGHT[data.kind];
  return {
    id: data.id,
    name: data.name ?? `${data.maker} ${data.model}`,
    maker: data.maker,
    model: data.model,
    kind: data.kind,
    areaMm: [data.areaMm[0], data.areaMm[1], z],
    featureMm,
    featureFrom,
    minWallMm: minWallFor(data.kind, featureMm, featureFrom),
    url: data.url,
    readOn: data.readOn,
    custom: false,
  };
}

const BY_ID = () => new Map(MACHINES.map((m) => [m.id, m]));

/** A listed machine by id, or null. */
export function machineById(id: string): Machine | null {
  const data = BY_ID().get(id);
  return data ? fromData(data) : null;
}

/** Every listed machine, resolved, in list order. */
export function allMachines(): Machine[] {
  return MACHINES.map(fromData);
}

/** The kind a custom plate is used for, remembered with it. */
export function customKindOf(preset: string): MachineKind {
  const m = /^custom:(fdm|resin|laser|cnc)$/.exec(preset);
  return m ? (m[1] as MachineKind) : "fdm";
}

/**
 * The machine a project's plate stands for. A listed id gives that machine at
 * the plate's size (the plate is the project's, so a resized custom plate
 * keeps its size); an older preset id keeps its old name; anything else is a
 * custom size.
 */
export function machineForBed(bed: Bed): Machine {
  const listed = machineById(bed.preset);
  if (listed) return { ...listed, areaMm: [bed.widthMm, bed.depthMm, bed.heightMm] };
  const legacy = LEGACY[bed.preset];
  const kind = legacy?.kind ?? customKindOf(bed.preset);
  const featureMm = TYPICAL_FEATURE[kind];
  return {
    id: legacy ? bed.preset : CUSTOM_ID,
    name: legacy?.name ?? "Custom size",
    maker: "",
    model: legacy?.name ?? "Custom size",
    kind,
    areaMm: [bed.widthMm, bed.depthMm, bed.heightMm],
    featureMm,
    featureFrom: "typical",
    minWallMm: minWallFor(kind, featureMm, "typical"),
    custom: !legacy,
  };
}

/** The plate a machine gives a project. */
export function bedForMachine(machine: Machine): Bed {
  return { preset: machine.custom ? `custom:${machine.kind}` : machine.id, widthMm: machine.areaMm[0], depthMm: machine.areaMm[1], heightMm: machine.areaMm[2] };
}

/** What a project exports first on this machine: a mesh for printers; a height map or an outline for lasers and CNC. */
export function exportDefaultFor(kind: MachineKind, relief: boolean): { section: "mesh" | "heightmap" | "outline"; outline?: "svg" | "dxf" } {
  if (kind === "laser") return relief ? { section: "heightmap" } : { section: "outline", outline: "svg" };
  if (kind === "cnc") return relief ? { section: "heightmap" } : { section: "outline", outline: "dxf" };
  return { section: "mesh" };
}

// ---------------------------------------------------------------- the device's machine

const DEVICE_KEY = "depthue.studio.machine";

/** The plate last chosen on this device, or null. */
export function deviceBed(): Bed | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(DEVICE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Bed>;
    if (typeof value.preset !== "string" || ![value.widthMm, value.depthMm, value.heightMm].every((v) => typeof v === "number" && v >= 1 && v <= 5000)) return null;
    return { preset: value.preset, widthMm: value.widthMm!, depthMm: value.depthMm!, heightMm: value.heightMm! };
  } catch {
    return null;
  }
}

export function rememberDeviceBed(bed: Bed) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(bed));
  } catch {
    // Private mode or full storage: the project still has its plate.
  }
}
