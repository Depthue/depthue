// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/sign.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Sign: up to three centred lines of text on a rounded or oval plate that
 * follows the text with a margin. Letters are raised from a hair inside the
 * plate or engraved to a capped depth; mounting holes sit in the margin; the
 * frame is a rim as high as the letters.
 */
import type { Vec2 } from "manifold-3d/manifold";
import { KernelError, textPolygons } from "../evaluate";
import type { ManifoldSolid } from "../manifold";
import type { GeneratorContext } from "./index";
import { circleSegments, ellipse, fmt, polygonBounds, roundedRect, roundSegments, sectionOf, translatePolygons } from "./index";

const SINK = 0.05;
const FLOOR = 0.8;
const MIN_W = 30, MIN_H = 15;

export async function buildSign(ctx: GeneratorContext<"sign">): Promise<ManifoldSolid> {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const lines = [p.line1, p.line2, p.line3].map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new KernelError("Type at least one line of text.");
  const pitch = p.letterMm * p.lineSpacing;
  let text: Vec2[][] = [];
  for (let i = 0; i < lines.length; i++) {
    const polygons = await textPolygons({ kind: "text", text: lines[i], font: p.font, sizeMm: p.letterMm, letterSpacing: 0, align: "center" });
    text.push(...translatePolygons(polygons, 0, ((lines.length - 1) / 2 - i) * pitch));
  }
  let bounds = polygonBounds(text);
  const tw = bounds.max[0] - bounds.min[0], th = bounds.max[1] - bounds.min[1];
  text = translatePolygons(text, -(bounds.min[0] + bounds.max[0]) / 2, -(bounds.min[1] + bounds.max[1]) / 2);
  bounds = polygonBounds(text);

  // Holes need room in the margin: at least the hole plus 1.5 mm each side.
  let margin = p.marginMm;
  if (p.holes !== "none" && margin < p.holeMm + 3) {
    margin = p.holeMm + 3;
    warnings.push(`The margin was raised to ${fmt(margin)} mm to make room for the holes.`);
  }
  let W = Math.max(MIN_W, tw + 2 * margin), H = Math.max(MIN_H, th + 2 * margin);
  let outline: Vec2[];
  const holes: Vec2[] = [];
  const hr = p.holeMm / 2;
  const rim = p.frame ? Math.max(1, Math.min(2.5, margin * 0.3)) : 0;
  if (p.plateShape === "oval") {
    // The smallest ellipse of the plate's proportions that keeps the text block, margin included, inside.
    const a0 = W / 2, b0 = H / 2;
    const s = Math.max(1, Math.sqrt((tw / 2 / a0) ** 2 + (th / 2 / b0) ** 2) * 1.08);
    let a = a0 * s, b = b0 * s;
    if (p.holes === "two") {
      // The oval narrows at its ends: put each hole just clear of the letters and grow the plate until
      // the hole, the rim and 1.5 mm of material fit beside it.
      const hx = bounds.max[0] + hr + 1;
      const need = hr + 1.5 + rim;
      if (a < hx + need) {
        const grow = (hx + need) / a;
        a *= grow;
        b *= grow;
      }
      holes.push([-hx, 0], [hx, 0]);
    }
    W = 2 * a;
    H = 2 * b;
    outline = ellipse(W, H);
    if (p.holes === "four") {
      const k = 0.62;
      holes.push([-k * a, -k * b], [k * a, -k * b], [-k * a, k * b], [k * a, k * b]);
    }
  } else {
    const corner = Math.min(margin * 0.8, H / 4, 12);
    outline = roundedRect(W, H, corner);
    if (p.holes === "two") {
      const cx = W / 2 - margin / 2;
      holes.push([-cx, 0], [cx, 0]);
    } else if (p.holes === "four") {
      const c = margin / 2;
      holes.push([-(W / 2 - c), -(H / 2 - c)], [W / 2 - c, -(H / 2 - c)], [-(W / 2 - c), H / 2 - c], [W / 2 - c, H / 2 - c]);
    }
  }
  // A hole that would touch the letters is dropped, with a note.
  const safe = holes.filter(([hx, hy]) => {
    const dx = Math.max(bounds.min[0] - hx, 0, hx - bounds.max[0]), dy = Math.max(bounds.min[1] - hy, 0, hy - bounds.max[1]);
    return Math.hypot(dx, dy) >= hr + 1;
  });
  if (safe.length < holes.length) warnings.push(`${holes.length - safe.length} of the holes would cut into the letters and ${holes.length - safe.length === 1 ? "was" : "were"} left out. Raise the margin.`);

  const plateSection = keep(sectionOf(m, [outline]));
  let solid = keep(plateSection.extrude(p.plateMm));
  ctx.progress("letters", 0.4);
  const letters = keep(sectionOf(m, text, "NonZero"));
  if (letters.area() <= 1e-9) throw new KernelError("The text has no outline to put on the sign.");
  if (p.textStyle === "raised") {
    const raised = keep(keep(letters.extrude(p.textHeightMm + SINK)).translate([0, 0, p.plateMm - SINK]));
    solid = keep(solid.add(raised));
  } else {
    let depth = p.textHeightMm;
    if (depth > p.plateMm - FLOOR) {
      depth = p.plateMm - FLOOR;
      warnings.push(`The engraving was capped at ${fmt(depth)} mm so ${FLOOR} mm of plate remains under the letters.`);
    }
    const cutter = keep(keep(letters.extrude(depth + 1)).translate([0, 0, p.plateMm - depth]));
    solid = keep(solid.subtract(cutter));
  }
  if (p.frame) {
    const inset = keep(plateSection.offset(-rim, "Round", 2, roundSegments(rim)));
    const ring = keep(plateSection.subtract(inset));
    const frame = keep(keep(ring.extrude(p.textHeightMm + SINK)).translate([0, 0, p.plateMm - SINK]));
    solid = keep(solid.add(frame));
  }
  for (const [hx, hy] of safe) {
    const drill = keep(keep(Manifold.cylinder(p.plateMm + p.textHeightMm + 2, hr, hr, circleSegments(hr))).translate([hx, hy, -1]));
    solid = keep(solid.subtract(drill));
  }
  return solid;
}
