// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/vase.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Vase: a smooth profile from a preset's control radii, revolved about Z.
 * Hollow vases revolve the wall's own cross-section (outer curve up, rim,
 * inner curve down, floor), so one revolve gives a closed solid with a floor
 * and no boolean. Ribs are a radial displacement and the twist a rotation
 * growing with height, applied together in one refine and warp.
 */
import type { Vec2 } from "manifold-3d/manifold";
import type { VASE_PROFILES } from "../../generators";
import { KernelError } from "../evaluate";
import type { GeneratorContext } from "./index";
import { fmt } from "./index";
import { warpSolid } from "./warp";

type Profile = (typeof VASE_PROFILES)[number];
/** [height fraction, radius as a fraction of the half width]; "neck" takes the neck ratio. */
type Control = [number, number | "neck"];

/**
 * The presets. Each is normalised so its widest point is the full width; the
 * neck ratio sets the narrow end: the top opening for classic, bulb and
 * straight, the waist for the hourglass, the base for flare and bowl.
 */
const PROFILES: Record<Profile, Control[]> = {
  classic: [
    [0, 0.56],
    [0.18, 0.84],
    [0.4, 1],
    [0.68, 0.84],
    [0.86, 0.64],
    [1, "neck"],
  ],
  bulb: [
    [0, 0.5],
    [0.14, 0.9],
    [0.3, 1],
    [0.5, 0.8],
    [0.7, 0.5],
    [0.86, 0.44],
    [1, "neck"],
  ],
  flare: [
    [0, "neck"],
    [0.35, 0.62],
    [0.65, 0.76],
    [0.88, 0.94],
    [1, 1],
  ],
  hourglass: [
    [0, 1],
    [0.22, 0.86],
    [0.5, "neck"],
    [0.78, 0.86],
    [1, 1],
  ],
  straight: [
    [0, 1],
    [1, "neck"],
  ],
  bowl: [
    [0, "neck"],
    [0.3, 0.8],
    [0.6, 0.96],
    [0.85, 1],
    [1, 0.96],
  ],
};

/** Cubic Hermite through the controls with Catmull-Rom tangents; r as a function of t in [0, 1]. */
function profileCurve(controls: Array<[number, number]>): (t: number) => number {
  const n = controls.length;
  const tangents = controls.map((_, i) => {
    const prev = controls[Math.max(0, i - 1)], next = controls[Math.min(n - 1, i + 1)];
    return (next[1] - prev[1]) / Math.max(1e-6, next[0] - prev[0]);
  });
  return (t) => {
    if (t <= controls[0][0]) return controls[0][1];
    if (t >= controls[n - 1][0]) return controls[n - 1][1];
    let i = 0;
    while (i < n - 2 && t > controls[i + 1][0]) i++;
    const [t0, r0] = controls[i], [t1, r1] = controls[i + 1];
    const span = t1 - t0;
    const u = (t - t0) / span;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    return h00 * r0 + h10 * span * tangents[i] + h01 * r1 + h11 * span * tangents[i + 1];
  };
}

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export async function buildVase(ctx: GeneratorContext<"vase">) {
  const { m, params: p, scope, warnings } = ctx;
  const keep = <T extends { delete(): void }>(v: T) => scope.keep(v);
  const halfWidth = p.widthMm / 2;
  const controls = PROFILES[p.profile].map(([t, r]) => [t, r === "neck" ? p.neckRatio : r] as [number, number]);
  const curve = profileCurve(controls);
  // Rows every 1.5 mm or so, between 24 and 160, plus every control height so the presets keep their shape.
  const rows = Math.min(160, Math.max(24, Math.round(p.heightMm / 1.5)));
  const ts = new Set<number>();
  for (let k = 0; k <= rows; k++) ts.add(k / rows);
  for (const [t] of controls) ts.add(t);
  const heights = [...ts].sort((a, b) => a - b);
  const minRadius = Math.max(1.5, 0.12 * halfWidth);
  const outer: Vec2[] = heights.map((t) => [Math.max(minRadius, Math.min(1.3 * halfWidth, curve(t) * halfWidth)), t * p.heightMm] as Vec2);

  let wall = p.wallMm;
  let solidVase = wall <= 0;
  if (!solidVase && wall < 0.8) warnings.push(`A ${fmt(wall)} mm wall prints as a single line. Use 0 for the slicer's vase mode, or at least 0.8 mm for two walls.`);
  if (p.bottomMm >= p.heightMm - 1) throw new KernelError("The floor is as thick as the vase is tall. Lower the floor thickness or raise the height.");

  let profile: Vec2[];
  if (!solidVase) {
    // Inner curve: the outer curve moved inward along its 2D normal, so the wall is the same thickness on shoulders as on vertical parts.
    const narrowest = Math.min(...outer.map(([r]) => r));
    if (narrowest - wall < 0.6) {
      const capped = Math.max(0, narrowest - 0.6);
      if (capped < 0.4) {
        warnings.push(`The vase is too narrow for a ${fmt(wall)} mm wall, so it was built solid.`);
        solidVase = true;
      } else {
        warnings.push(`The wall was capped at ${fmt(capped)} mm so the neck stays open.`);
        wall = capped;
      }
    }
  }
  if (solidVase) {
    profile = [[0, 0], ...outer, [0, p.heightMm]];
  } else {
    const inner: Vec2[] = [];
    for (let i = 0; i < outer.length; i++) {
      const prev = outer[Math.max(0, i - 1)], next = outer[Math.min(outer.length - 1, i + 1)];
      let tx = next[0] - prev[0], ty = next[1] - prev[1];
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      // Outward normal of a curve travelling upward: (ty, -tx).
      const r = outer[i][0] - wall * ty, z = outer[i][1] + wall * tx;
      inner.push([Math.max(0.4, r), Math.min(p.heightMm - 0.01, Math.max(0.01, z))]);
    }
    // Keep the rim flat: the top inner point sits at the top height.
    inner[inner.length - 1][1] = p.heightMm;
    const floor = p.bottomMm;
    const above = inner.filter(([, z]) => z > floor + 0.05);
    if (above.length < 2) throw new KernelError("The floor leaves no room for the inside of the vase. Lower the floor thickness.");
    // Where the inner curve meets the floor.
    const first = above[0];
    const below = inner[inner.indexOf(first) - 1] ?? [first[0], 0];
    const u = (floor - below[1]) / Math.max(1e-6, first[1] - below[1]);
    const meet: Vec2 = [below[0] + (first[0] - below[0]) * u, floor];
    profile = [[0, 0], ...outer, ...above.reverse(), meet, [0, floor]];
  }
  // A single simple polygon, counter-clockwise in the (r, z) plane; Clipper cleans any self-touching from a tight wall.
  const section = keep(new m.CrossSection([profile], "Positive"));
  if (section.area() <= 1e-6) throw new KernelError("The vase profile has no area. Check the width and the wall.");
  ctx.progress("revolving", 0.2);
  let vase = keep(m.Manifold.revolve(section, p.segments));
  if (vase.status() !== "NoError" || vase.isEmpty()) throw new KernelError("The vase profile could not be revolved into a closed solid. Try a thinner wall or a wider neck.");

  const ribs = p.ribs > 0 && p.ribDepthMm > 0;
  const twist = p.twistDeg !== 0;
  if (ribs || twist) {
    ctx.checkAbort();
    const maxRadius = Math.max(...outer.map(([r]) => r));
    const rate = (p.twistDeg * Math.PI) / 180 / p.heightMm;
    const depth = p.ribDepthMm;
    const n = p.ribs;
    const fade = Math.max(2 * depth, 2);
    let edge = Math.min(3, Math.max(1, p.heightMm / 40));
    if (twist) edge = Math.min(edge, Math.max(0.5, Math.sqrt(0.4 / maxRadius) / Math.abs(rate)));
    if (ribs) edge = Math.min(edge, Math.max(0.4, (2 * Math.PI * maxRadius) / n / 6));
    const map = (q: Float64Array) => {
      const x = q[0], y = q[1], z = q[2];
      const r = Math.hypot(x, y);
      if (r < 1e-9) return;
      let theta = Math.atan2(y, x);
      let radius = r;
      if (ribs) radius = r + depth * (0.5 + 0.5 * Math.cos(n * theta)) * smoothstep(0, fade, r);
      if (twist) theta += rate * z;
      q[0] = radius * Math.cos(theta);
      q[1] = radius * Math.sin(theta);
    };
    ctx.progress(ribs && twist ? "ribs and twist" : ribs ? "ribs" : "twisting", 0.5);
    const label = ribs && twist ? "Ribs and twist" : ribs ? "Ribs" : "Twist";
    const outcome = await warpSolid(scope, vase, edge, map, label, "Use a smaller twist, a shallower rib depth or fewer ribs.", ctx.yield);
    warnings.push(...outcome.warnings);
    if (outcome.solid) vase = keep(outcome.solid);
  }
  return vase;
}
