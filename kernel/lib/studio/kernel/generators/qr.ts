// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/qr.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * QR code plate. The modules are squares merged into one cross-section;
 * modules that touch only at a corner get a tiny bridge, because two solids
 * meeting along a line share an edge four ways and fail the edge check.
 * Raised modules stand on the plate, engraved modules are cut in, and flush
 * modules sit as separate pieces in pockets so a slicer can colour them.
 */
import type { Vec2 } from "manifold-3d/manifold";
import { qrModules } from "../../generators";
import { KernelError } from "../evaluate";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circleSegments, fmt, roundedRect, sectionOf } from "./index";

const SINK = 0.05;
/** Material kept under an engraving. */
const FLOOR = 0.6;
/** Half the side of the bridge square at a corner contact. */
const BRIDGE = 0.012;
/** Side gap of a flush module inside its pocket. */
const CLEARANCE = 0.02;

/** Connected groups of dark modules, corners counting as touching, as the bridges make them. */
export function qrIslands(size: number, dark: (row: number, col: number) => boolean): number {
  const parent = new Int32Array(size * size);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      if (!dark(r, c)) continue;
      for (const [dr, dc] of [
        [0, 1],
        [1, -1],
        [1, 0],
        [1, 1],
      ]) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < size && nc >= 0 && nc < size && dark(nr, nc)) union(r * size + c, nr * size + nc);
      }
    }
  const roots = new Set<number>();
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (dark(r, c)) roots.add(find(r * size + c));
  return roots.size;
}

export function buildQr(ctx: GeneratorContext<"qr">): ManifoldSolid {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const grid = qrModules(p.content, p.errorCorrection);
  if (!grid) throw new KernelError("That is too much content for one QR code at this error correction. Shorten it or lower the level.");
  const n = grid.size, mod = p.moduleMm;
  const side = (n + 2 * p.borderModules) * mod;
  if (mod < 1 && p.codeStyle !== "flush") warnings.push(`${fmt(mod)} mm modules are smaller than most nozzles print cleanly. 1 mm or more scans better.`);

  // Plate: the code square, plus a tab on top when a hole is wanted.
  const tab = p.holeMm > 0 ? p.holeMm + 2 * Math.max(1.6, 0.5 * p.holeMm) : 0;
  const plateH = side + tab;
  const codeY = -tab / 2;
  const plateSection = keep(sectionOf(m, [roundedRect(side, plateH, Math.min(p.cornerMm, side / 2 - 0.1, plateH / 2 - 0.1))]));

  // Dark modules as squares, row 0 at the top.
  const squares: Vec2[][] = [];
  const x0 = (-n * mod) / 2, y0 = codeY + (n * mod) / 2;
  const square = (x: number, y: number, s: number): Vec2[] => [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ];
  let darkCount = 0;
  // Flush pieces are inset by the clearance and lose their bridges to it, so the bridges are added back
  // afterwards, one clearance narrower than the pocket's own bridges so they stay clear of the plate.
  const flush = p.codeStyle === "flush";
  const bridge = flush ? BRIDGE + 2 * CLEARANCE : BRIDGE;
  const pieceBridges: Vec2[][] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (!grid.dark(r, c)) continue;
      darkCount++;
      squares.push(square(x0 + c * mod, y0 - (r + 1) * mod, mod));
      // A bridge where a dark module meets another only at a corner.
      for (const dc of [-1, 1]) {
        const nr = r + 1, nc = c + dc;
        if (nr < n && nc >= 0 && nc < n && grid.dark(nr, nc) && !grid.dark(nr, c) && !grid.dark(r, nc)) {
          const cornerX = x0 + (dc > 0 ? c + 1 : c) * mod, cornerY = y0 - (r + 1) * mod;
          squares.push(square(cornerX - bridge, cornerY - bridge, 2 * bridge));
          if (flush) pieceBridges.push(square(cornerX - (bridge - CLEARANCE), cornerY - (bridge - CLEARANCE), 2 * (bridge - CLEARANCE)));
        }
      }
    }
  if (!darkCount) throw new KernelError("The QR code has no dark modules.");
  ctx.progress("merging modules", 0.3);
  const modules = keep(sectionOf(m, squares, "Positive"));

  let solid = keep(plateSection.extrude(p.plateMm));
  if (p.codeStyle === "raised") {
    const code = keep(keep(modules.extrude(p.codeHeightMm + SINK)).translate([0, 0, p.plateMm - SINK]));
    solid = keep(solid.add(code));
  } else if (p.codeStyle === "engraved") {
    let depth = p.codeHeightMm;
    if (depth > p.plateMm - FLOOR) {
      depth = p.plateMm - FLOOR;
      warnings.push(`The engraving was capped at ${fmt(depth)} mm so ${FLOOR} mm of plate remains under the code.`);
    }
    const cutter = keep(keep(modules.extrude(depth + 1)).translate([0, 0, p.plateMm - depth]));
    solid = keep(solid.subtract(cutter));
  } else {
    // Flush: pockets in the plate and the modules as their own pieces, a hair smaller, tops level with the plate.
    // The pockets are one clearance deeper than the pieces: solids that touch face to face fuse into one
    // shell when composed, and the slicer wants the inlays as separate shells for the colour change.
    const depth = Math.min(Math.max(0.4, p.plateMm * 0.6), p.plateMm - FLOOR - CLEARANCE);
    const pockets = keep(keep(modules.extrude(depth + CLEARANCE + 1)).translate([0, 0, p.plateMm - depth - CLEARANCE]));
    solid = keep(solid.subtract(pockets));
    let inset = keep(modules.offset(-CLEARANCE, "Miter", 2, 4));
    if (pieceBridges.length) inset = keep(inset.add(keep(sectionOf(m, pieceBridges, "Positive"))));
    inset = keep(inset.simplify(1e-4));
    const pieces = keep(keep(inset.extrude(depth)).translate([0, 0, p.plateMm - depth]));
    const islands = qrIslands(n, grid.dark);
    solid = keep(Manifold.compose([solid, pieces]));
    warnings.push(`Flush code: the plate plus ${islands} module ${islands === 1 ? "piece" : "pieces"} (${islands + 1} shells) sit ${CLEARANCE} mm clear in ${fmt(depth + CLEARANCE)} mm pockets, for a colour change in the slicer.`);
  }
  if (p.holeMm > 0) {
    const hy = side / 2 + codeY + tab / 2;
    const drill = keep(keep(Manifold.cylinder(p.plateMm + p.codeHeightMm + 2, p.holeMm / 2, p.holeMm / 2, circleSegments(p.holeMm / 2))).translate([0, hy, -1]));
    solid = keep(solid.subtract(drill));
  }
  return solid;
}
