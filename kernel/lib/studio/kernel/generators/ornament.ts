// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/ornament.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Christmas ornament: a flat bauble, star, tree or heart with a hanging tab
 * on top, a name and an optional second line (a year, a date) fitted into
 * the widest part of the shape, raised or engraved, and an optional rim.
 * Convex corners are rounded so star and tree tips print cleanly. Raised
 * letters start a hair inside the plate so they fuse; engravings always
 * leave a floor, so no letter can come loose.
 */
import type { Vec2 } from "manifold-3d/manifold";
import { KernelError, textPolygons } from "../evaluate";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circle, circleSegments, fmt, heart, polygonBounds, roundedRect, roundSegments, scalePolygons, sectionOf, translatePolygons } from "./index";

/** How far raised letters start inside the plate so they fuse with it. */
const SINK = 0.05;
/** Material kept under an engraving. */
const FLOOR = 0.8;
/** Radius that softens the tips of stars and trees. */
const SOFTEN = 0.8;

type Zone = { x0: number; x1: number; y0: number; y1: number };

/** A five-point star with its centre at the origin and a tip pointing up. */
function star(outer: number, inner: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outer : inner;
    out.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return out;
}

/** A counter-clockwise triangle from its apex and the half-width of its base. */
const triangle = (apex: number, base: number, halfWidth: number): Vec2[] => [
  [0, apex],
  [-halfWidth, base],
  [halfWidth, base],
];

/** The highest point of the outline on the line x = 0, where the tab goes. */
function topAtCentre(loops: Vec2[][]): number {
  let top = -Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const [x0, y0] = loop[i];
      const [x1, y1] = loop[(i + 1) % loop.length];
      if ((x0 <= 0 && x1 >= 0) || (x0 >= 0 && x1 <= 0)) {
        const y = x0 === x1 ? Math.max(y0, y1) : y0 + ((0 - x0) * (y1 - y0)) / (x1 - x0);
        top = Math.max(top, y);
      }
    }
  }
  if (!Number.isFinite(top)) throw new KernelError("The ornament has no top to hang it from.");
  return top;
}

export async function buildOrnament(ctx: GeneratorContext<"ornament">): Promise<ManifoldSolid> {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const H = p.sizeMm, T = p.thicknessMm;
  const rim = p.borderMm;
  const pad = rim + 1.5;

  // The shape as loops centred on its bounds, and the room for the letters.
  let loops: Vec2[][];
  let zone: Zone;
  if (p.shape === "bauble") {
    const capH = 0.08 * H;
    const R = (H - capH) / 2;
    const cy = -capH / 2;
    const cap = translatePolygons([roundedRect(0.38 * R, capH + 0.1 * R, Math.min(1.5, capH / 3))], 0, cy + R + capH / 2 - 0.05 * R);
    loops = [circle(R, 0, cy), ...cap];
    zone = { x0: -0.7 * R + pad, x1: 0.7 * R - pad, y0: cy - 0.5 * R + pad, y1: cy + 0.5 * R - pad };
  } else if (p.shape === "star") {
    const outer = H / (1 + Math.cos(Math.PI / 5));
    const inner = 0.55 * outer;
    const shift = (outer - outer * Math.cos(Math.PI / 5)) / 2;
    loops = translatePolygons([star(outer, inner)], 0, -shift);
    zone = { x0: -0.8 * inner, x1: 0.8 * inner, y0: -shift - 0.4 * inner, y1: -shift + 0.42 * inner };
  } else if (p.shape === "tree") {
    const trunkH = 0.12 * H;
    const bottom = -H / 2 + trunkH;
    const F = H / 2 - bottom;
    const tiers = [
      triangle(H / 2, H / 2 - 0.42 * F, 0.24 * H),
      triangle(H / 2 - 0.22 * F, H / 2 - 0.7 * F, 0.34 * H),
      triangle(H / 2 - 0.46 * F, bottom, 0.44 * H),
    ];
    const trunk = translatePolygons([roundedRect(0.16 * H, trunkH + 0.04 * H, 0.5)], 0, -H / 2 + (trunkH + 0.04 * H) / 2);
    loops = [...tiers, ...trunk];
    // The bottom tier is widest: letters sit in its lower half.
    const tierH = H / 2 - 0.46 * F - bottom;
    const y0 = bottom + pad * 0.6, y1 = bottom + 0.5 * tierH;
    const halfAt = (y: number) => 0.44 * H * (1 - (y - bottom) / tierH);
    zone = { x0: -halfAt(y1) + pad * 0.6, x1: halfAt(y1) - pad * 0.6, y0, y1 };
  } else {
    const W = 1.12 * H;
    loops = [heart(W, H)];
    zone = { x0: -0.3 * W, x1: 0.3 * W, y0: -0.2 * H, y1: 0.14 * H };
  }
  if (zone.x1 - zone.x0 < 6 || zone.y1 - zone.y0 < 4) throw new KernelError(`A ${fmt(H)} mm ${p.shape} has no room for the letters. Make it bigger or the rim narrower.`);

  // The outline: union of the loops, convex tips softened.
  const raw = keep(sectionOf(m, loops, "NonZero"));
  const soft = Math.min(SOFTEN, H / 60);
  const body = keep(keep(raw.offset(-soft, "Round", 2, roundSegments(soft))).offset(soft, "Round", 2, roundSegments(soft)));
  if (body.area() <= 1e-9) throw new KernelError("The ornament outline is empty. Check the size.");

  // The hanging tab: a ring above the top centre with a neck into the shape.
  const holeR = p.holeMm / 2;
  const edge = Math.max(1.6, 0.5 * p.holeMm);
  const top = topAtCentre(body.toPolygons() as Vec2[][]);
  const tabCy = top + holeR;
  const tabLoops: Vec2[][] = [circle(holeR + edge, 0, tabCy), translatePolygons([roundedRect(2 * edge, 3 * edge + holeR, 0.3)], 0, top - 3 * edge + (3 * edge + holeR) / 2)[0]];
  const tab = keep(sectionOf(m, tabLoops, "NonZero"));
  const outline = keep(body.add(tab));

  // Letters: the name, and a smaller second line under it.
  ctx.progress("letters", 0.3);
  const size = Math.max(1, (zone.y1 - zone.y0) * 0.5);
  const line1 = await textPolygons({ kind: "text", text: p.text, font: p.font, sizeMm: size, letterSpacing: 0, align: "center" });
  const second = p.line2.trim();
  let block: Vec2[][];
  if (second) {
    const line2 = await textPolygons({ kind: "text", text: second, font: p.font, sizeMm: size * 0.55, letterSpacing: 0, align: "center" });
    const b1 = polygonBounds(line1), b2 = polygonBounds(line2);
    const gap = size * 0.3;
    const top1 = translatePolygons(line1, -(b1.min[0] + b1.max[0]) / 2, -b1.min[1] + gap / 2);
    const under = translatePolygons(line2, -(b2.min[0] + b2.max[0]) / 2, -b2.max[1] - gap / 2);
    block = [...top1, ...under];
  } else {
    block = line1;
  }
  let bounds = polygonBounds(block);
  const bw = bounds.max[0] - bounds.min[0], bh = bounds.max[1] - bounds.min[1];
  const fit = Math.min(1, (zone.x1 - zone.x0) / bw, (zone.y1 - zone.y0) / bh);
  if (fit < 1) {
    block = scalePolygons(block, fit);
    bounds = polygonBounds(block);
    if (fit < 0.5) warnings.push("The letters were shrunk a lot to fit. Use a shorter name or a bigger ornament.");
  }
  const cx = (zone.x0 + zone.x1) / 2, cy = (zone.y0 + zone.y1) / 2;
  block = translatePolygons(block, cx - (bounds.min[0] + bounds.max[0]) / 2, cy - (bounds.min[1] + bounds.max[1]) / 2);

  let solid = keep(outline.extrude(T));
  const drawn = keep(sectionOf(m, block, "NonZero"));
  if (drawn.area() <= 1e-9) throw new KernelError("The text has no outline to put on the ornament.");
  // Letters stay clear of the edge and the rim, so they never share a face with either.
  const room = keep(body.offset(-(rim + 0.6), "Round", 2, roundSegments(rim + 0.6)));
  const letters = keep(drawn.intersect(room));
  if (letters.area() < drawn.area() * 0.99) warnings.push("Part of the letters ran past the rim and was trimmed. Use a shorter name or a bigger ornament.");
  if (letters.area() <= 1e-9) throw new KernelError("The letters do not fit inside the rim. Make the ornament bigger or the rim narrower.");
  if (p.textStyle === "raised") {
    const raised = keep(keep(letters.extrude(p.textHeightMm + SINK)).translate([0, 0, T - SINK]));
    solid = keep(solid.add(raised));
  } else {
    let depth = p.textHeightMm;
    if (depth > T - FLOOR) {
      depth = T - FLOOR;
      warnings.push(`The engraving was capped at ${fmt(depth)} mm so ${FLOOR} mm of ornament remains under the letters.`);
    }
    const cutter = keep(keep(letters.extrude(depth + 1)).translate([0, 0, T - depth]));
    solid = keep(solid.subtract(cutter));
  }

  // Raised rim along the shape's edge (the tab stays plain).
  const bodyBounds = polygonBounds(body.toPolygons() as Vec2[][]);
  const smallest = Math.min(bodyBounds.max[0] - bodyBounds.min[0], bodyBounds.max[1] - bodyBounds.min[1]);
  if (rim > 0 && rim < smallest / 6) {
    const inset = keep(body.offset(-rim, "Round", 2, roundSegments(rim)));
    // Opening and closing the band by a hair splits any point where it pinches
    // (star tips), which would otherwise extrude to a non-manifold edge.
    const band = keep(body.subtract(inset));
    const ring = keep(keep(band.offset(-0.02, "Miter", 2)).offset(0.02, "Miter", 2));
    const rimHeight = p.textStyle === "raised" ? p.textHeightMm : Math.min(0.8, p.textHeightMm);
    const wall = keep(keep(ring.extrude(rimHeight + SINK)).translate([0, 0, T - SINK]));
    solid = keep(solid.add(wall));
  }

  const drill = keep(keep(Manifold.cylinder(T + p.textHeightMm + 2, holeR, holeR, circleSegments(holeR))).translate([0, tabCy, -1]));
  solid = keep(solid.subtract(drill));
  if (solid.isEmpty()) throw new KernelError("Nothing is left of the ornament. Check the sizes.");
  const pieces = solid.decompose();
  const loose = pieces.length;
  for (const piece of pieces) piece.delete();
  if (loose > 1) warnings.push(`${loose - 1} ${loose === 2 ? "piece is" : "pieces are"} not attached to the ornament.`);
  return solid;
}
