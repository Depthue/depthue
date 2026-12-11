// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/gear.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Involute spur gear. Module m, teeth z and pressure angle a give the pitch
 * radius r = m z / 2, the base radius rb = r cos a, the tip r + m and the
 * root r - 1.25 m (profile shift x moves both by x m). A flank point at
 * radius rho sits at the polar angle theta_s + inv(a) - inv(acos(rb / rho))
 * from the tooth centre, where theta_s is the half tooth thickness angle at
 * the pitch circle and inv(a) = tan a - a. Below the base circle the flank is
 * radial (undercut). One polygon for the whole gear, root fillets by an
 * offset closing, backlash by an inward offset, bore and keyway subtracted,
 * then extruded. A ring gear subtracts the matching tooth shape from a disc.
 */
import type { Vec2 } from "manifold-3d/manifold";
import type { GeneratorContext } from "./index";
import { circle, circleSegments, fmt, roundSegments, sectionOf } from "./index";
import { KernelError } from "../evaluate";
import type { CrossSectionClass, ManifoldSolid } from "../manifold";

const inv = (a: number) => Math.tan(a) - a;

type Outline = {
  polygon: Vec2[];
  /** The tip radius actually used (lower when the teeth come to a point). */
  tipRadius: number;
  pointed: boolean;
  undercut: boolean;
  /** Arc length of the space between two teeth at the root. */
  rootSpace: number;
};

/**
 * The gear outline, counter-clockwise, teeth centred on angle 0 and every
 * 2 pi / z. `tip` and `root` are radii; for the shape that is subtracted to
 * make a ring gear the roles are swapped by the caller.
 */
function gearOutline(teeth: number, pitchRadius: number, baseRadius: number, pressureRad: number, halfThicknessAngle: number, tip: number, root: number): Outline {
  const flankAngle = (rho: number) => {
    if (rho <= baseRadius) return halfThicknessAngle + inv(pressureRad);
    return halfThicknessAngle + inv(pressureRad) - inv(Math.acos(baseRadius / rho));
  };
  let tipRadius = tip;
  let pointed = false;
  if (flankAngle(tip) < 0.002) {
    // The flanks meet before the tip: find where the tooth comes to a point.
    let lo = pitchRadius, hi = tip;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (flankAngle(mid) > 0.002) lo = mid;
      else hi = mid;
    }
    tipRadius = lo;
    pointed = true;
  }
  const undercut = baseRadius > root + 1e-9;
  const flankStart = Math.max(root, baseRadius);
  const rootAngle = flankAngle(flankStart);
  const halfPitch = Math.PI / teeth;
  const rootSpace = 2 * root * Math.max(0, halfPitch - rootAngle);
  const flankSamples = Math.min(40, Math.max(6, Math.ceil((tipRadius - flankStart) / 0.25)));
  const tipAngle = flankAngle(tipRadius);
  const tipSegments = Math.max(2, Math.ceil((tipRadius * 2 * tipAngle) / 0.3));
  const rootSegments = Math.max(1, Math.ceil((root * (halfPitch - rootAngle)) / 0.3));
  const polygon: Vec2[] = [];
  const push = (radius: number, angle: number) => polygon.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
  for (let k = 0; k < teeth; k++) {
    const beta = (2 * Math.PI * k) / teeth;
    // Mid-space point and the root arc up to the right flank.
    for (let j = 0; j < rootSegments; j++) push(root, beta - halfPitch + ((halfPitch - rootAngle) * j) / rootSegments);
    push(root, beta - rootAngle);
    if (undercut) push(baseRadius, beta - rootAngle);
    // Right flank, root to tip.
    for (let i = 1; i <= flankSamples; i++) {
      const rho = flankStart + ((tipRadius - flankStart) * i) / flankSamples;
      push(rho, beta - flankAngle(rho));
    }
    // Tip arc.
    for (let j = 1; j <= tipSegments; j++) push(tipRadius, beta - tipAngle + ((2 * tipAngle) * j) / tipSegments);
    // Left flank, tip to root.
    for (let i = flankSamples - 1; i >= 1; i--) {
      const rho = flankStart + ((tipRadius - flankStart) * i) / flankSamples;
      push(rho, beta + flankAngle(rho));
    }
    if (undercut) push(baseRadius, beta + rootAngle);
    push(root, beta + rootAngle);
    // Root arc towards the next mid-space point (which the next tooth emits).
    for (let j = 1; j < rootSegments; j++) push(root, beta + rootAngle + ((halfPitch - rootAngle) * j) / rootSegments);
  }
  return { polygon, tipRadius, pointed, undercut, rootSpace };
}

export function buildGear(ctx: GeneratorContext<"gear">): ManifoldSolid {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const { Manifold } = m;
  const mod = p.moduleMm, z = p.teeth, x = p.profileShift;
  const alpha = (Number(p.pressureAngleDeg) * Math.PI) / 180;
  const r = (mod * z) / 2;
  const rb = r * Math.cos(alpha);
  const halfThickness = (Math.PI / 2 + 2 * x * Math.tan(alpha)) / z;
  const thickness = p.thicknessMm;
  const angleLabel = `${p.pressureAngleDeg} degrees`;
  // Undercut happens when a rack cutter would dig into the flank below the base circle:
  // fewer than 2 (1 - x) / sin^2(alpha) teeth (17 at 20 degrees, 32 at 14.5, 12 at 25).
  // A root circle inside the base circle on its own is normal and only gives a short
  // straight flank, which the outline draws without comment.
  const minTeeth = (2 * (1 - x)) / Math.sin(alpha) ** 2;
  const undercut = z < minTeeth - 1e-9;

  let body: InstanceType<CrossSectionClass>;
  let tipRadius: number;
  let outerRadius: number;
  if (!p.internal) {
    const tip = r + mod * (1 + x), root = r - mod * (1.25 - x);
    if (root <= 0.5) throw new KernelError("The root circle collapses at this mod and tooth count. Use more teeth or a smaller mod.");
    const outline = gearOutline(z, r, rb, alpha, halfThickness, tip, root);
    if (outline.pointed) warnings.push(`The teeth come to a point at ${fmt(outline.tipRadius * 2)} mm instead of the full tip diameter. Use less profile shift or more teeth.`);
    if (undercut) warnings.push(`With ${z} teeth at ${angleLabel} the rack cutter would undercut the tooth root (fewer than ${fmt(minTeeth)} teeth), so the flanks below the base circle are straight and the teeth are weaker. More teeth, a larger pressure angle or a positive profile shift avoids it.`);
    let cs = keep(sectionOf(m, [outline.polygon], "Positive"));
    const fillet = Math.min(0.3 * mod, 0.35 * outline.rootSpace);
    if (fillet >= 0.05) {
      const segs = roundSegments(fillet);
      cs = keep(keep(keep(cs.offset(fillet, "Round", 2, segs)).offset(-fillet, "Round", 2, segs)).simplify(1e-3));
    }
    if (p.backlashMm > 0) cs = keep(keep(cs.offset(-p.backlashMm / 2, "Round", 2, 8)).simplify(1e-3));
    body = cs;
    tipRadius = outline.tipRadius - p.backlashMm / 2;
    outerRadius = tipRadius;
  } else {
    // The space between the ring's teeth has the shape of an external tooth: tip at the ring's root, root at the ring's tip.
    const ringRoot = r + 1.25 * mod, ringTip = r - mod;
    if (ringTip <= 0.5) throw new KernelError("The ring gear's teeth collapse at this mod and tooth count. Use more teeth or a smaller mod.");
    const outline = gearOutline(z, r, rb, alpha, halfThickness, ringRoot, ringTip);
    if (undercut) warnings.push(`With ${z} teeth at ${angleLabel} the ring's teeth would be undercut (fewer than ${fmt(minTeeth)} teeth). Ring gears want many teeth.`);
    let negative = keep(sectionOf(m, [outline.polygon], "Positive"));
    const fillet = Math.min(0.3 * mod, 0.35 * outline.rootSpace);
    if (fillet >= 0.05) {
      const segs = roundSegments(fillet);
      // An opening rounds the negative's convex corners, which are the ring's root corners.
      negative = keep(keep(keep(negative.offset(-fillet, "Round", 2, segs)).offset(fillet, "Round", 2, segs)).simplify(1e-3));
    }
    if (p.backlashMm > 0) negative = keep(keep(negative.offset(p.backlashMm / 2, "Round", 2, 8)).simplify(1e-3));
    // The outline's teeth are the ring's spaces: half a pitch around puts a ring tooth at angle 0, like an external gear.
    negative = keep(negative.rotate(180 / z));
    outerRadius = ringRoot + p.rimMm;
    const disc = keep(sectionOf(m, [circle(outerRadius)]));
    body = keep(disc.subtract(negative));
    tipRadius = ringTip + p.backlashMm / 2;
    if (p.boreMm > 0) warnings.push("A ring gear has no bore: the inside is the teeth. The bore setting was ignored.");
    if (p.hubDiameterMm > 0 && p.hubHeightMm > 0) warnings.push("A ring gear has no hub. The hub settings were ignored.");
  }
  if (body.area() <= 1e-6) throw new KernelError("The gear outline has no area. Check the mod and the tooth count.");

  ctx.progress("extruding", 0.4);
  let solid = keep(body.extrude(thickness));

  // Chamfer the tooth edges at both faces: intersect with a revolved profile that leans in by c at each face.
  if (p.chamferMm > 0) {
    let c = p.chamferMm;
    if (c > thickness / 2 - 0.2) {
      c = Math.max(0, thickness / 2 - 0.2);
      warnings.push(`The chamfer was capped at ${fmt(c)} mm so the two faces keep some flat tooth between them.`);
    }
    if (c > 0.01) {
      const profile: Vec2[] = p.internal
        ? [
            [tipRadius + c, 0],
            [outerRadius + 1, 0],
            [outerRadius + 1, thickness],
            [tipRadius + c, thickness],
            [tipRadius, thickness - c],
            [tipRadius, c],
          ]
        : [
            [0, 0],
            [tipRadius - c, 0],
            [tipRadius, c],
            [tipRadius, thickness - c],
            [tipRadius - c, thickness],
            [0, thickness],
          ];
      const cutter = keep(Manifold.revolve([profile], circleSegments(outerRadius)));
      solid = keep(solid.intersect(cutter));
    }
  }

  if (!p.internal) {
    const rootRadius = r - mod * (1.25 - x);
    // Hub on top, before the bore so the bore runs through both.
    if (p.hubDiameterMm > 0 && p.hubHeightMm > 0) {
      let hub = p.hubDiameterMm;
      if (hub <= p.boreMm + 1) {
        warnings.push("The hub must be at least 1 mm wider than the bore, so it was skipped.");
        hub = 0;
      } else if (hub / 2 >= rootRadius - 0.5) {
        hub = 2 * rootRadius - 1;
        warnings.push(`The hub was capped at ${fmt(hub)} mm so it stays inside the root circle.`);
      }
      if (hub > 0) {
        const post = keep(keep(Manifold.cylinder(p.hubHeightMm + 0.05, hub / 2, hub / 2, circleSegments(hub / 2))).translate([0, 0, thickness - 0.05]));
        solid = keep(solid.add(post));
      }
    }
    const height = thickness + p.hubHeightMm + 2;
    if (p.boreMm > 0) {
      if (p.boreMm / 2 >= rootRadius - 0.6) throw new KernelError(`A ${fmt(p.boreMm)} mm bore leaves no gear around it (root diameter ${fmt(2 * rootRadius)} mm). Lower the bore or use a larger mod.`);
      const drill = keep(keep(Manifold.cylinder(height, p.boreMm / 2, p.boreMm / 2, circleSegments(p.boreMm / 2))).translate([0, 0, -1]));
      solid = keep(solid.subtract(drill));
      if (p.keywayMm > 0) {
        let reach = p.boreMm / 2 + p.keywayMm / 2;
        if (reach >= rootRadius - 0.6) {
          reach = rootRadius - 0.6;
          warnings.push("The keyway was made shallower so some gear remains above it.");
        }
        const slot: Vec2[] = [
          [0, -p.keywayMm / 2],
          [reach, -p.keywayMm / 2],
          [reach, p.keywayMm / 2],
          [0, p.keywayMm / 2],
        ];
        const key = keep(keep(keep(sectionOf(m, [slot])).extrude(height)).translate([0, 0, -1]));
        solid = keep(solid.subtract(key));
      }
    } else if (p.keywayMm > 0) warnings.push("A keyway needs a bore, so it was skipped.");
  }
  return solid;
}
