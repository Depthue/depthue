// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/keychain.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Keychain: a plate (rounded rectangle, pill, circle, dog tag or heart) with
 * a ring hole at the left end, text fitted into the room that is left, and
 * an optional raised rim. Raised letters are unioned to the plate from a hair
 * below its top; engraved letters are cut to a depth that never reaches the
 * underside, so no letter can come loose.
 */
import type { Vec2 } from "manifold-3d/manifold";
import { KernelError, textPolygons } from "../evaluate";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circle, circleSegments, fmt, heart, polygonBounds, roundedRect, roundedRectCorners, roundSegments, scalePolygons, sectionOf, translatePolygons } from "./index";

/** How far raised letters start inside the plate so they fuse with it. */
const SINK = 0.05;
/** Material kept under an engraving. */
const FLOOR = 0.8;

export async function buildKeychain(ctx: GeneratorContext<"keychain">): Promise<ManifoldSolid> {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const H = p.heightMm, T = p.thicknessMm;
  const rim = p.borderMm;
  const pad = rim + 1.2;
  const edge = Math.max(1.6, 0.5 * p.holeMm);
  const holeZone = 2 * edge + p.holeMm;

  // Letters at half the height, then fitted to the room on the plate.
  let text = await textPolygons({ kind: "text", text: p.text, font: p.font, sizeMm: Math.max(1, H * 0.5), letterSpacing: 0, align: "center" });
  let bounds = polygonBounds(text);
  const fitTo = (width: number, height: number, reason?: string) => {
    const tw = bounds.max[0] - bounds.min[0], th = bounds.max[1] - bounds.min[1];
    const s = Math.min(1, width / tw, height / th);
    if (s < 1) {
      text = scalePolygons(text, s);
      bounds = polygonBounds(text);
      if (reason && s < 0.75) warnings.push(reason);
    }
  };
  fitTo(Infinity, H - 2 * pad);

  let outline: Vec2[];
  let W: number;
  let holeCentre: Vec2;
  let zone: { x0: number; x1: number; y0: number; y1: number };
  const shrinkNote = "The text was shrunk to fit the fixed width. Use 0 for an automatic width.";
  if (p.shape === "circle") {
    W = H;
    const R = H / 2;
    holeCentre = [-R + edge + p.holeMm / 2, 0];
    const x0 = -R + holeZone, x1 = R - pad;
    if (x1 - x0 < 4) throw new KernelError("The circle is too small for the hole and the text. Raise the height or lower the hole size.");
    const yh = Math.sqrt(Math.max(0, R * R - Math.max(x0 * x0, x1 * x1))) - pad * 0.5;
    zone = { x0, x1, y0: -yh, y1: yh };
    fitTo(x1 - x0, 2 * yh);
    outline = circle(R);
  } else if (p.shape === "heart") {
    W = p.widthMm > 0 ? p.widthMm : 1.12 * H;
    outline = heart(W, H);
    holeCentre = [-0.26 * W, 0.24 * H];
    zone = { x0: -0.3 * W, x1: 0.3 * W, y0: -0.16 * H, y1: 0.16 * H };
    fitTo(zone.x1 - zone.x0, zone.y1 - zone.y0, p.widthMm > 0 ? shrinkNote : undefined);
  } else {
    const tw = bounds.max[0] - bounds.min[0];
    W = p.widthMm > 0 ? p.widthMm : Math.max(25, holeZone + tw + pad + 1);
    if (p.widthMm > 0 && W < holeZone + pad + 4) throw new KernelError(`A ${fmt(W)} mm wide tag has no room for the hole and the text. Use 0 for an automatic width or a wider tag.`);
    const x0 = -W / 2 + holeZone, x1 = W / 2 - pad;
    zone = { x0, x1, y0: -(H / 2 - pad), y1: H / 2 - pad };
    fitTo(x1 - x0, H - 2 * pad, p.widthMm > 0 ? shrinkNote : undefined);
    holeCentre = [-W / 2 + edge + p.holeMm / 2, 0];
    outline = p.shape === "pill" ? roundedRect(W, H, H / 2) : p.shape === "dogtag" ? roundedRectCorners(W, H, [H / 5, H / 5, H / 2, H / 2]) : roundedRect(W, H, Math.min(4, H / 4));
  }
  // Letters centred in the zone.
  const cx = (zone.x0 + zone.x1) / 2, cy = (zone.y0 + zone.y1) / 2;
  text = translatePolygons(text, cx - (bounds.min[0] + bounds.max[0]) / 2, cy - (bounds.min[1] + bounds.max[1]) / 2);

  const plateSection = keep(sectionOf(m, [outline]));
  let solid = keep(plateSection.extrude(T));
  ctx.progress("letters", 0.4);
  const letters = keep(sectionOf(m, text, "NonZero"));
  if (letters.area() <= 1e-9) throw new KernelError("The text has no outline to put on the tag.");
  if (p.textStyle === "raised") {
    const raised = keep(keep(letters.extrude(p.textHeightMm + SINK)).translate([0, 0, T - SINK]));
    solid = keep(solid.add(raised));
  } else {
    let depth = p.textHeightMm;
    if (depth > T - FLOOR) {
      depth = T - FLOOR;
      warnings.push(`The engraving was capped at ${fmt(depth)} mm so ${FLOOR} mm of tag remains under the letters.`);
    }
    const cutter = keep(keep(letters.extrude(depth + 1)).translate([0, 0, T - depth]));
    solid = keep(solid.subtract(cutter));
  }
  if (rim > 0 && rim < Math.min(W, H) / 4) {
    const inset = keep(plateSection.offset(-rim, "Round", 2, roundSegments(rim)));
    const ring = keep(plateSection.subtract(inset));
    const rimHeight = p.textStyle === "raised" ? p.textHeightMm : Math.min(0.8, p.textHeightMm);
    const wall = keep(keep(ring.extrude(rimHeight + SINK)).translate([0, 0, T - SINK]));
    solid = keep(solid.add(wall));
  }
  const drill = keep(keep(Manifold.cylinder(T + p.textHeightMm + 2, p.holeMm / 2, p.holeMm / 2, circleSegments(p.holeMm / 2))).translate([holeCentre[0], holeCentre[1], -1]));
  solid = keep(solid.subtract(drill));
  if (solid.isEmpty()) throw new KernelError("Nothing is left of the tag. Check the sizes.");
  const pieces = solid.decompose();
  const loose = pieces.length;
  for (const piece of pieces) piece.delete();
  if (loose > 1) warnings.push(`${loose - 1} ${loose === 2 ? "piece is" : "pieces are"} not attached to the tag.`);
  return solid;
}
