/**
 * The files behind the README's examples: a 80 x 40 x 30 mm block made by the
 * kernel, the same block with its top face missing, and a grey height map.
 *
 *   node --import tsx integrations/agent/test/demo.ts <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { box, greyPng, soupOfNode, stl } from "./lib";

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("Give a folder.");
  mkdirSync(dir, { recursive: true });
  const clean = await soupOfNode(box(80, 40, 30));
  writeFileSync(join(dir, "part.stl"), stl(clean));
  const keep: number[] = [];
  for (let t = 0; t < clean.length; t += 9) if (!(clean[t + 2] > 29.99 && clean[t + 5] > 29.99 && clean[t + 8] > 29.99)) keep.push(t);
  const holed = new Float32Array(keep.length * 9);
  keep.forEach((t, i) => holed.set(clean.subarray(t, t + 9), i * 9));
  writeFileSync(join(dir, "broken.stl"), stl(holed));
  writeFileSync(join(dir, "height.png"), greyPng(200, 100, (x, y) => (Math.sin(x / 12) * Math.cos(y / 9) + 1) / 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
