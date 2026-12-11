// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/box.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Box with a lid, sized from the inside. The box is an outer rounded block
 * minus the inner cavity. A slip lid is a shallow tray whose inside is the
 * box's outside plus the clearance; an inset lid is a plate with a hollow lip
 * that drops into the opening. Both print open side up as built. "Both"
 * composes the two parts side by side with a 10 mm gap: one node, two shells.
 */
import { KernelError } from "../evaluate";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circleSegments, fmt, roundedRect, sectionOf } from "./index";

const GAP = 10;
const SINK = 0.05;

export function buildBox(ctx: GeneratorContext<"box">): ManifoldSolid {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const wall = p.wallMm, floor = p.bottomMm, gap = p.clearanceMm;
  const W = p.innerWidthMm + 2 * wall, D = p.innerDepthMm + 2 * wall, H = p.innerHeightMm + floor;
  const corner = Math.min(p.cornerMm, Math.min(W, D) / 2 - 0.01);
  const innerCorner = Math.max(0, corner - wall);
  if (wall < 0.8) warnings.push("Walls under 0.8 mm print as a single line.");

  const notchFor = (span: number, height: number) => Math.min(8, span / 5, height * 0.6);
  /** A half-round notch cut down from the top edge of the front wall (y negative side). */
  const notch = (solid: ManifoldSolid, depthY: number, outerD: number, top: number, radius: number) => {
    if (radius < 1.5) return solid;
    const bit = keep(keep(keep(Manifold.cylinder(depthY + 2, radius, radius, circleSegments(radius))).rotate([-90, 0, 0])).translate([0, -outerD / 2 - 1, top]));
    return keep(solid.subtract(bit));
  };

  let box: ManifoldSolid | null = null;
  if (p.part !== "lid") {
    const outer = keep(sectionOf(m, [roundedRect(W, D, corner)]));
    const cavity = keep(keep(keep(sectionOf(m, [roundedRect(p.innerWidthMm, p.innerDepthMm, innerCorner)])).extrude(p.innerHeightMm + 1)).translate([0, 0, floor]));
    box = keep(keep(outer.extrude(H)).subtract(cavity));
    if (p.fingerNotch && p.lidStyle === "inset") box = notch(box, wall, D, H, notchFor(W, p.innerHeightMm));
  }

  let lid: ManifoldSolid | null = null;
  let lidWidth = 0;
  if (p.part !== "box") {
    if (p.lidStyle === "slip") {
      let skirt = p.lidHeightMm;
      if (skirt > H) {
        skirt = H;
        warnings.push(`The lid was capped at ${fmt(H)} mm, the height of the box.`);
      }
      const innerW = W + 2 * gap, innerD = D + 2 * gap;
      lidWidth = innerW + 2 * wall;
      const lidD = innerD + 2 * wall;
      const outer = keep(sectionOf(m, [roundedRect(lidWidth, lidD, corner + gap + wall)]));
      const pocket = keep(keep(keep(sectionOf(m, [roundedRect(innerW, innerD, corner + gap)])).extrude(skirt + 1)).translate([0, 0, floor]));
      lid = keep(keep(outer.extrude(skirt + floor)).subtract(pocket));
      if (p.fingerNotch) lid = notch(lid, wall, lidD, skirt + floor, notchFor(lidWidth, skirt));
    } else {
      let lip = p.lidHeightMm;
      if (lip > p.innerHeightMm - 1) {
        lip = Math.max(1, p.innerHeightMm - 1);
        warnings.push(`The lip was capped at ${fmt(lip)} mm so the lid sits on the box.`);
      }
      const lipW = p.innerWidthMm - 2 * gap, lipD = p.innerDepthMm - 2 * gap;
      if (lipW <= 2 * wall + 1 || lipD <= 2 * wall + 1) throw new KernelError("The box is too small inside for an inset lip at this wall and clearance.");
      lidWidth = W;
      const plate = keep(keep(sectionOf(m, [roundedRect(W, D, corner)])).extrude(floor));
      const lipOuter = keep(sectionOf(m, [roundedRect(lipW, lipD, Math.max(0, innerCorner - gap))]));
      const lipInner = keep(sectionOf(m, [roundedRect(lipW - 2 * wall, lipD - 2 * wall, Math.max(0, innerCorner - gap - wall))]));
      const ring = keep(lipOuter.subtract(lipInner));
      const lipSolid = keep(keep(ring.extrude(lip + SINK)).translate([0, 0, floor - SINK]));
      lid = keep(plate.add(lipSolid));
    }
  }

  if (box && lid) {
    const total = W + GAP + lidWidth;
    const boxAt = keep(box.translate([-total / 2 + W / 2, 0, 0]));
    const lidAt = keep(lid.translate([total / 2 - lidWidth / 2, 0, 0]));
    return keep(Manifold.compose([boxAt, lidAt]));
  }
  const part = box ?? lid;
  if (!part) throw new KernelError("Nothing to build.");
  return part;
}
