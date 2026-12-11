/**
 * Timing probe: spheres of about 20,000, 100,000, 330,000 and 1,000,000
 * triangles, made by the kernel, through inspect, repair (on a copy with a
 * hole, so repair has work to do) and hollow, each as the shipped command
 * line under /usr/bin/time -l (macOS): wall seconds and peak memory of the
 * whole process, the engine worker included.
 *
 *   node --import tsx integrations/agent/test/timing.ts [out.md]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BIN, soupOfNode, sphere, stl } from "./lib";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "depthue-timing-")));
const TARGETS = process.env.DEPTHUE_TIMING_TARGETS ? process.env.DEPTHUE_TIMING_TARGETS.split(",").map(Number) : [20_000, 100_000, 330_000, 1_000_000];

/** Manifold's sphere has about 2 * segments^2 / ... triangles; find the segments by trying. */
async function sphereNear(target: number) {
  let lo = 8, hi = 4096, best: Float32Array | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const soup = await soupOfNode(sphere(50, mid));
    const n = soup.length / 9;
    if (!best || Math.abs(n - target) < Math.abs(best.length / 9 - target)) best = soup;
    if (Math.abs(n - target) / target < 0.03) return soup;
    if (n < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return best!;
}

function timed(args: string[]) {
  const run = spawnSync("/usr/bin/time", ["-l", process.execPath, BIN, ...args, "--timeout", "3600"], { cwd: dir, encoding: "utf8", maxBuffer: 1 << 26 });
  const real = /([\d.]+) real/.exec(run.stderr);
  const rss = /(\d+)\s+maximum resident set size/.exec(run.stderr);
  const firstLine = (run.stdout || run.stderr).split("\n")[0];
  return { ok: run.status === 0, seconds: real ? Number(real[1]) : NaN, peakMb: rss ? Number(rss[1]) / 1024 / 1024 : NaN, line: firstLine, out: run.stdout };
}

async function main() {
  const rows: string[] = ["| Triangles | Command | Seconds | Peak memory | Result |", "|---|---|---|---|---|"];
  for (const target of TARGETS) {
    const soup = await sphereNear(target);
    const n = soup.length / 9;
    const name = `sphere-${target}.stl`;
    writeFileSync(join(dir, name), stl(soup));
    // The same sphere with 10 triangles taken out near the top: open, so repair works.
    const holed = soup.slice(0, soup.length - 90);
    writeFileSync(join(dir, `holed-${target}.stl`), stl(holed));
    for (const [label, args] of [
      ["inspect", ["inspect", name]],
      ["repair", ["repair", `holed-${target}.stl`, "--out", `repaired-${target}.stl`]],
      ["hollow wall=2", ["hollow", name, "--wall", "2", "--out", `hollow-${target}.stl`]],
    ] as Array<[string, string[]]>) {
      const r = timed(args);
      const after = /model: ([\d,]+) triangles.*?(closed solid|open[^,]*)/.exec(r.out);
      rows.push(`| ${n.toLocaleString("en-US")} | ${label} | ${r.seconds.toFixed(2)} | ${Math.round(r.peakMb)} MB | ${r.ok ? `ok${after ? `, ${after[1]} triangles, ${after[2]}` : ""}` : r.line} |`);
      console.log(rows[rows.length - 1]);
    }
  }
  const table = rows.join("\n");
  if (process.argv[2]) writeFileSync(process.argv[2], `${table}\n`);
  rmSync(dir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
