// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/gridfinity.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Gridfinity bins and baseplates, to the open Gridfinity standard (Zack
 * Freedman, gridfinity.xyz) with the dimensions used by the MIT-licensed
 * gridfinity-rebuilt-openscad reference:
 *
 * - Grid pitch 42 mm. A bin is 0.5 mm smaller than its grid (41.5 mm a unit)
 *   with 3.75 mm corners; its height counts 7 mm units, base included.
 * - Each unit stands on a foot: 0.8 mm at 45 degrees, 1.8 mm straight, 2.15 mm
 *   at 45 degrees (4.75 mm), then a bridge up to the 7 mm floor.
 * - The stacking lip on the wall top: 0.7 mm at 45 degrees, 1.8 mm straight,
 *   1.9 mm at 45 degrees (4.4 mm), ending in a 0.6 mm flat instead of a knife
 *   edge, with a 45 degree support under it so it prints without supports.
 * - Magnet holes 6.5 mm across and 2.4 mm deep, 8 mm in from each unit's
 *   sides; screw holes 3 mm across.
 * - A baseplate cell is the foot's negative with a 0.7 mm first chamfer and
 *   4 mm top corners, 5 mm tall, open underneath.
 *
 * Sloped bands are hulls of two thin rounded-rectangle slabs, so the corners
 * follow true 45 degree cones and every band stays convex.
 */
import { KernelError } from "../evaluate";
import type { Vec2 } from "manifold-3d/manifold";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circleSegments, fmt, roundedRect, sectionOf } from "./index";
import { GAP_MM, GRID_MM, LIP_HEIGHT, PLATE_HEIGHT, UNIT_HEIGHT } from "./gridfinity-spec";

export { GRID_MM, LIP_HEIGHT };
const BIN_RADIUS = 3.75;
const BASE_HEIGHT = 7;
/** Foot profile from the bottom, as [height, inset from the foot's top outline]. */
const FOOT: Array<[number, number]> = [
  [0, 2.95],
  [0.8, 2.15],
  [2.6, 2.15],
  [4.75, 0],
];
/** Stacking lip inner surface above the wall top, as [height, inset from the outer wall]. */
const LIP: Array<[number, number]> = [
  [0, 2.6],
  [0.7, 1.9],
  [2.5, 1.9],
  [3.8, 0.6],
  [4.4, 0.6],
];
const MAGNET_RADIUS = 3.25;
const MAGNET_DEPTH = 2.4;
const SCREW_RADIUS = 1.5;
const SCREW_DEPTH = 6;
const HOLE_FROM_SIDE = 8;
const DIVIDER = 1.2;
const TAB_DEPTH = 13;
const TAB_ANGLE = (36 * Math.PI) / 180;
const PLATE_RADIUS = 4;
/** Baseplate cell from the top, as [height, inset from the cell outline]. */
const PLATE: Array<[number, number]> = [
  [5, 0.025],
  [2.85, 2.175],
  [1.05, 2.175],
  [0.35, 2.875],
  [-1, 2.875],
];
const SLAB = 0.001;
const OVERLAP = 0.01;

export function buildGridfinity(ctx: GeneratorContext<"gridfinity">): ManifoldSolid {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;

  /** A thin slab of a rounded rectangle `inset` inside a w x d outline, at height z. */
  const slab = (w: number, d: number, radius: number, inset: number, z: number) => {
    const iw = w - 2 * inset, id = d - 2 * inset;
    if (iw <= 0.1 || id <= 0.1) throw new KernelError("The Gridfinity part is too small for its profile.");
    const section = keep(sectionOf(m, [roundedRect(iw, id, Math.max(0.3, radius - inset))]));
    return keep(keep(section.extrude(SLAB)).translate([0, 0, z]));
  };
  /** The solid between two profile stations: a prism when the inset holds, a 45 degree hull when it changes. */
  /** `below` and `above` overlap a prism into its neighbours; the profile's two ends stay exact. */
  const band = (w: number, d: number, radius: number, a: [number, number], b: [number, number], below: boolean, above: boolean) => {
    const [z0, i0] = a[0] <= b[0] ? a : b;
    const [z1, i1] = a[0] <= b[0] ? b : a;
    if (Math.abs(i0 - i1) < 1e-6) {
      const iw = w - 2 * i0, id = d - 2 * i0;
      const section = keep(sectionOf(m, [roundedRect(iw, id, Math.max(0.3, radius - i0))]));
      const lo = below ? OVERLAP : 0, hi = above ? OVERLAP : 0;
      return keep(keep(section.extrude(z1 - z0 + lo + hi)).translate([0, 0, z0 - lo]));
    }
    return keep(Manifold.hull([slab(w, d, radius, i0, z0), slab(w, d, radius, i1, z1 - SLAB)]));
  };
  const profile = (w: number, d: number, radius: number, stations: Array<[number, number]>, lift = 0) => {
    let out: ManifoldSolid | null = null;
    const last = stations.length - 2;
    for (let i = 0; i <= last; i++) {
      const a: [number, number] = [stations[i][0] + lift, stations[i][1]];
      const b: [number, number] = [stations[i + 1][0] + lift, stations[i + 1][1]];
      if (Math.abs(a[0] - b[0]) < 1e-9) continue;
      const piece = band(w, d, radius, a, b, i > 0, i < last);
      out = out ? keep(out.add(piece)) : piece;
    }
    if (!out) throw new KernelError("The Gridfinity profile is empty.");
    return out;
  };
  const centres = (count: number) => Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * GRID_MM);

  if (p.part === "baseplate") {
    const W = GRID_MM * p.unitsX, D = GRID_MM * p.unitsY;
    let plate = keep(keep(sectionOf(m, [roundedRect(W, D, PLATE_RADIUS)])).extrude(PLATE_HEIGHT));
    for (const x of centres(p.unitsX)) {
      for (const y of centres(p.unitsY)) {
        const cutter = keep(profile(GRID_MM, GRID_MM, PLATE_RADIUS, [...PLATE].reverse(), 0).translate([x, y, 0]));
        plate = keep(plate.subtract(cutter));
      }
      ctx.checkAbort();
    }
    return plate;
  }

  const W = GRID_MM * p.unitsX - GAP_MM, D = GRID_MM * p.unitsY - GAP_MM;
  const top = UNIT_HEIGHT * p.heightUnits;
  if (top <= BASE_HEIGHT) throw new KernelError("A Gridfinity bin needs at least 2 height units (14 mm) to have room inside.");
  const wall = p.wallMm;
  if (wall < 0.8) warnings.push("Walls under 0.8 mm print as a single line.");

  // Feet, one per unit, then the body from the top of the feet to the wall top.
  const unit = GRID_MM - GAP_MM;
  let bin: ManifoldSolid | null = null;
  for (const x of centres(p.unitsX))
    for (const y of centres(p.unitsY)) {
      const foot = keep(profile(unit, unit, BIN_RADIUS, FOOT).translate([x, y, 0]));
      bin = bin ? keep(bin.add(foot)) : foot;
    }
  const bodyTop = p.stackingLip ? top + LIP_HEIGHT : top;
  const body = keep(keep(keep(sectionOf(m, [roundedRect(W, D, BIN_RADIUS)])).extrude(bodyTop - FOOT[3][0] + OVERLAP)).translate([0, 0, FOOT[3][0] - OVERLAP]));
  bin = keep(bin!.add(body));
  ctx.checkAbort();

  // The cavity: straight walls, then (with a lip) a 45 degree support up to the lip profile.
  const lipStart = top - (LIP[0][1] - wall);
  const cavityStops: Array<[number, number]> = [];
  if (p.stackingLip) {
    const supportFrom = Math.max(BASE_HEIGHT, lipStart);
    const supportInset = Math.max(wall, LIP[0][1] - (top - supportFrom));
    cavityStops.push([BASE_HEIGHT, wall]);
    if (supportFrom > BASE_HEIGHT) cavityStops.push([supportFrom, wall]);
    else cavityStops[0] = [BASE_HEIGHT, supportInset];
    for (const [z, inset] of LIP) cavityStops.push([top + z, inset]);
    cavityStops.push([top + LIP_HEIGHT + 1, LIP[LIP.length - 1][1]]);
  } else {
    cavityStops.push([BASE_HEIGHT, wall], [top + 1, wall]);
  }
  const cavity = profile(W, D, BIN_RADIUS, cavityStops);
  bin = keep(bin.subtract(cavity));
  ctx.checkAbort();

  // Dividers and the label shelf stop under the lip support, so they never block stacking.
  const innerW = W - 2 * wall, innerD = D - 2 * wall;
  const fittingTop = p.stackingLip ? Math.max(BASE_HEIGHT + 1, lipStart) : top;
  const wallHeight = fittingTop - BASE_HEIGHT;
  const addPiece = (piece: ManifoldSolid) => {
    bin = keep(bin!.add(piece));
  };
  // Dividers as one 2D grid extruded once, so crossing walls share a single top face.
  const strips: Vec2[][] = [];
  const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  if (p.dividersX > 0) {
    const pitch = innerW / (p.dividersX + 1);
    if (pitch < 8) warnings.push(`Compartments are ${fmt(pitch)} mm wide. Fewer dividers leave more room.`);
    for (let i = 1; i <= p.dividersX; i++) {
      const x = -innerW / 2 + i * pitch;
      strips.push(rect(x - DIVIDER / 2, -innerD / 2 - OVERLAP, x + DIVIDER / 2, innerD / 2 + OVERLAP));
    }
  }
  if (p.dividersY > 0) {
    const pitch = innerD / (p.dividersY + 1);
    if (pitch < 8) warnings.push(`Compartments are ${fmt(pitch)} mm deep. Fewer dividers leave more room.`);
    for (let i = 1; i <= p.dividersY; i++) {
      const y = -innerD / 2 + i * pitch;
      strips.push(rect(-innerW / 2 - OVERLAP, y - DIVIDER / 2, innerW / 2 + OVERLAP, y + DIVIDER / 2));
    }
  }
  if (strips.length) {
    const grid = keep(sectionOf(m, strips, "Positive"));
    addPiece(keep(keep(grid.extrude(wallHeight + OVERLAP)).translate([0, 0, BASE_HEIGHT - OVERLAP])));
  }
  if (p.labelTab) {
    const depth = Math.min(TAB_DEPTH, innerD / 2);
    const drop = Math.min(depth * Math.tan(TAB_ANGLE) + 1.2, wallHeight);
    if (drop < wallHeight || depth === TAB_DEPTH) {
      // The shelf in the Y-Z plane: flat top along the back wall, supported at 36 degrees.
      const back = innerD / 2 + OVERLAP;
      const shelf = sectionOf(m, [
        [
          [back, fittingTop],
          [back - depth, fittingTop],
          [back - depth, fittingTop - 1.2],
          [back, fittingTop - drop],
        ],
      ]);
      keep(shelf);
      const prism = keep(keep(keep(shelf.extrude(innerW + 2 * OVERLAP)).rotate([90, 0, 90])).translate([-innerW / 2 - OVERLAP, 0, 0]));
      addPiece(prism);
    }
  }

  // Magnet and screw holes under each foot, 8 mm in from the unit's sides.
  if (p.magnetHoles || p.screwHoles) {
    const offset = GRID_MM / 2 - HOLE_FROM_SIDE;
    for (const x of centres(p.unitsX))
      for (const y of centres(p.unitsY))
        for (const sx of [-1, 1])
          for (const sy of [-1, 1]) {
            const cx = x + sx * offset, cy = y + sy * offset;
            if (p.magnetHoles) {
              const magnet = keep(keep(Manifold.cylinder(MAGNET_DEPTH + 1, MAGNET_RADIUS, MAGNET_RADIUS, circleSegments(MAGNET_RADIUS))).translate([cx, cy, -1]));
              bin = keep(bin!.subtract(magnet));
            }
            if (p.screwHoles) {
              const screw = keep(keep(Manifold.cylinder(SCREW_DEPTH + 1, SCREW_RADIUS, SCREW_RADIUS, circleSegments(SCREW_RADIUS))).translate([cx, cy, -1]));
              bin = keep(bin!.subtract(screw));
            }
          }
  }
  return bin!;
}
