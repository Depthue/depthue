/**
 * depthue for agents: every command on a corpus made by the workspace's own
 * kernel, each written file read back and checked by the same kernel, the run
 * syntax, the ready-made parts, the relief, the hostile inputs, the no-network
 * promise and the MCP server through the official SDK client.
 *
 *   npm run test:agent        (builds dist first, then runs this)
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { BIN, box, cli, greyPng, inward, join3, PKG, readBack, soupOfNode, sphere, stl, type CliResult } from "./lib";

const root = realpathSync(mkdtempSync(join(tmpdir(), "depthue-agent-")));
const outside = realpathSync(mkdtempSync(join(tmpdir(), "depthue-outside-")));
const transcriptLines: string[] = [];

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  const started = Date.now();
  try {
    await fn();
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
  passed++;
  console.log(`PASS ${name} (${Date.now() - started} ms)`);
}

const near = (actual: number, expected: number, tolerance: number, what: string) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} vs ${expected} (tolerance ${tolerance})`);
const within = (actual: number, expected: number, fraction: number, what: string) => near(actual, expected, Math.abs(expected) * fraction, what);
const files = (dir = root) => readdirSync(dir).sort();
const write = (name: string, bytes: Uint8Array | string) => writeFileSync(join(root, name), bytes);

function ok(r: CliResult, what: string) {
  assert.equal(r.code, 0, `${what} should succeed. stderr: ${r.stderr} stdout: ${r.stdout}`);
  return r;
}
function fails(r: CliResult, code: number, pattern: RegExp, what: string) {
  assert.equal(r.code, code, `${what} should exit ${code}. stdout: ${r.stdout} stderr: ${r.stderr}`);
  assert.match(r.stderr + r.stdout, pattern, what);
  assert.match(r.stderr + r.stdout, /Nothing was written/, `${what} says nothing was written`);
}
const facts = (r: CliResult) => (r.json as { model: { closed: boolean; volume: number | null; size: number[]; min: number[]; max: number[]; pieces: number; triangles: number; openEdges: number } }).model;
const run = (...args: string[]) => cli(root, args);
const json = (...args: string[]) => cli(root, [...args, "--json"]);
function transcript(title: string, r: CliResult, args: string[]) {
  transcriptLines.push(`$ depthue ${args.join(" ")}`, (r.stdout || r.stderr).trim(), "");
  void title;
}

// ---------------------------------------------------------------- the corpus

const CLEAN = [40, 30, 20] as const;
const CLEAN_VOLUME = 40 * 30 * 20;

async function corpus() {
  const clean = await soupOfNode(box(...CLEAN));
  write("clean.stl", stl(clean));
  // Two triangles of the top face removed: a mesh with a hole.
  const top = clean.slice();
  const keep: number[] = [];
  for (let t = 0; t < top.length; t += 9) if (!(top[t + 2] > 19.99 && top[t + 5] > 19.99 && top[t + 8] > 19.99)) keep.push(t);
  const holed = new Float32Array(keep.length * 9);
  keep.forEach((t, i) => holed.set(top.subarray(t, t + 9), i * 9));
  write("holes.stl", stl(holed));
  write("inward.stl", stl(inward(clean)));
  write("pieces.stl", stl(join3(clean, await soupOfNode(box(10, 10, 10), [], [60, 0, 0]), await soupOfNode(box(1, 1, 1), [], [-50, 0, 0]))));
  write("thin.stl", stl(await soupOfNode(box(40, 40, 20), [{ id: "h", type: "hollow", enabled: true, params: { wallMm: 0.5, drainHoles: 2, drainDiameterMm: 4, resolutionMm: 0.25 } }])));
  write("big.stl", stl(await soupOfNode(box(300, 40, 20))));
  write("ball.stl", stl(await soupOfNode(sphere(20, 128))));
}

// ---------------------------------------------------------------- run

async function main() {
  assert.ok(existsSync(BIN), "dist/depthue.mjs exists: build first (npm run test:agent does)");
  await corpus();
  console.log(`corpus in ${root}`);

  await test("the bundle has no meshcad, no STEP reader, no script runner, and only safe Node modules", () => {
    const bundle = JSON.parse(readFileSync(join(PKG, "dist/bundle.json"), "utf8")) as { ourFiles: string[]; nodeModules: string[]; packages: Array<{ licence: string }> };
    assert.ok(!bundle.ourFiles.some((f) => f.includes("meshcad")), "no meshcad");
    // The kernel is src/lib in the Depthue repo and kernel/lib in the public one.
    assert.ok(!bundle.ourFiles.some((f) => f.endsWith("lib/cad-step.ts")), "no cad-step");
    assert.ok(!bundle.ourFiles.some((f) => f.endsWith("lib/studio/kernel/script.ts")), "no script runner");
    assert.ok(bundle.ourFiles.some((f) => /^(src|kernel)\/lib\/studio\/kernel\/evaluate\.ts$/.test(f)), "the workspace kernel is in");
    for (const m of bundle.nodeModules) assert.ok(!/(^|:)(net|http|https|http2|tls|dns|dgram|child_process|cluster|inspector)$/.test(m), `no ${m}`);
    for (const p of bundle.packages) assert.ok(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"].includes(p.licence), p.licence);
    const source = readFileSync(BIN, "utf8");
    assert.ok(!/occt-import-js/.test(source), "no OpenCascade loader in the bundle");
  });

  await test("help and version", () => {
    const help = ok(run("--help"), "help");
    assert.match(help.stdout, /Makes no network calls/);
    for (const c of ["inspect", "check", "machines", "repair", "hollow", "thicken", "scale", "resize", "rotate", "mirror", "center", "drop", "cut", "split", "simplify", "keep-largest", "convert", "make", "relief", "run", "open", "mcp"]) assert.match(help.stdout, new RegExp(`\\n  ${c}`), c);
    assert.match(ok(run("help", "hollow"), "help hollow").stdout, /--wall 2/);
    assert.match(ok(run("--version"), "version").stdout, /^\d+\.\d+\.\d+/);
  });

  await test("inspect: a clean part, a part with holes, inward faces, pieces", () => {
    const clean = facts(ok(json("inspect", "clean.stl"), "inspect clean"));
    assert.ok(clean.closed);
    near(clean.volume!, CLEAN_VOLUME, 1e-3, "volume");
    assert.deepEqual(clean.size.map((v) => +v.toFixed(3)), [40, 30, 20]);
    const holes = facts(ok(json("inspect", "holes.stl"), "inspect holes"));
    assert.ok(!holes.closed && holes.openEdges > 0 && holes.volume === null);
    const text = ok(run("inspect", "holes.stl"), "inspect text");
    assert.match(text.stdout, /^ok inspect: holes\.stl\nmodel: 10 triangles, 40 x 30 x 20 mm \(x -20\.\.20, y -15\.\.15, z 0\.\.20\), open \(4 open edges\)/);
    assert.match(text.stdout, /next: repair/);
    const inwardFacts = facts(ok(json("inspect", "inward.stl"), "inspect inward"));
    assert.ok(inwardFacts.closed, "the kernel turns an inward closed mesh outward");
    near(inwardFacts.volume!, CLEAN_VOLUME, 1e-3, "inward volume is positive");
    assert.match(ok(run("inspect", "inward.stl"), "inward text").stdout, /faces pointed inward/);
    assert.equal(facts(ok(json("inspect", "pieces.stl"), "inspect pieces")).pieces, 3);
    assert.deepEqual(files().filter((f) => !/\.stl$/.test(f) || /-/.test(f)), [], "inspect writes nothing");
  });

  await test("repair closes holes, says what it did, and the file reads back closed", async () => {
    const args = ["repair", "holes.stl"];
    const r = ok(run(...args), "repair");
    transcript("repair", r, args);
    assert.match(r.stdout, /-> holes-repaired\.stl/);
    assert.match(r.stdout, /changed: now a closed solid; .*Repaired: 1 hole filled/);
    const back = await readBack(join(root, "holes-repaired.stl"));
    assert.ok(back.e.report.manifold, "closed");
    within(back.e.report.volumeMm3, CLEAN_VOLUME, 1e-4, "volume");
    assert.match(ok(run("repair", "clean.stl", "--out", "clean-r.stl"), "repair clean").stdout, /Already a closed solid/);
  });

  await test("check: ready, too big, thin walls, pieces, open, plate and machine flags", () => {
    const clean = ok(run("check", "clean.stl"), "check clean");
    assert.match(clean.stdout, /on a 256 x 256 x 256 mm plate, 0\.4 mm nozzle/);
    assert.match(clean.stdout, /verdict: ready to print\./);
    const big = ok(json("check", "big.stl"), "check big").json as { check: { fits: boolean; problems: Array<{ level: string; text: string }> } };
    assert.equal(big.check.fits, false);
    assert.match(big.check.problems[0].text, /300 mm wide|300\.0 mm wide/);
    assert.equal((ok(json("check", "big.stl", "--plate", "400x400x400"), "big on a big plate").json as { check: { fits: boolean } }).check.fits, true);
    const cnc = ok(json("check", "clean.stl", "--machine", "sainsmart-genmitsu-3018-pro"), "machine").json as { check: { plate: number[]; plateName: string; kind: string; minWall: number } };
    assert.equal(cnc.check.plateName, "SainSmart Genmitsu 3018-PRO");
    assert.deepEqual(cnc.check.plate, [300, 180, 45]);
    assert.equal(cnc.check.kind, "cnc");
    near(cnc.check.minWall, 0.8, 1e-9, "the workspace's limit off a filament printer");
    const a1 = ok(json("check", "thin.stl", "--machine", "bambu-a1", "--nozzle", "0.2"), "machine and nozzle").json as { check: { minWall: number; plate: number[] } };
    near(a1.check.minWall, 0.4, 1e-9, "two widths of the given nozzle");
    assert.deepEqual(a1.check.plate, [256, 256, 256]);
    assert.equal((ok(json("check", "big.stl", "--machine", "xtool-p2s"), "big on the P2S").json as { check: { fits: boolean } }).check.fits, true, "300 mm fits a 600 x 305 mm laser bed");
    fails(run("check", "clean.stl", "--machine", "xtool-p2s", "--nozzle", "0.4"), 2, /nozzle is for filament printers/, "nozzle on a laser");
    fails(run("check", "clean.stl", "--machine", "bambu-a1", "--plate", "100x100x100"), 2, /machine or plate, not both/, "machine and plate");
    fails(run("check", "clean.stl", "--machine", "nope"), 2, /No machine "nope"/, "unknown machine");
    fails(run("check", "clean.stl", "--plate", "12x"), 2, /plate must be/, "bad plate");
    const thin = ok(json("check", "thin.stl"), "check thin").json as { check: { thinWall: number; problems: Array<{ text: string }> } };
    assert.ok(thin.check.thinWall < 0.8, `thin wall measured ${thin.check.thinWall}`);
    assert.ok(thin.check.problems.some((p) => /Thin walls/.test(p.text)));
    const fine = ok(json("check", "thin.stl", "--nozzle", "0.2"), "thin with 0.2 nozzle").json as { check: { minWall: number } };
    near(fine.check.minWall, 0.4, 1e-9, "two widths of the nozzle");
    assert.match(ok(run("check", "pieces.stl"), "check pieces").stdout, /3 separate pieces/);
    assert.match(ok(run("check", "holes.stl"), "check holes").stdout, /Not a closed solid: 4 open edges.*Run repair/);
  });

  await test("machines: the workspace's own list, every id and number", async () => {
    const { MACHINES, machineById } = await import("@/lib/studio/machine-list");
    const listed = (ok(json("machines"), "machines").json as { machines: Array<{ id: string; areaMm: number[]; featureMm: number; minWallMm: number; source: string }> }).machines;
    assert.deepEqual(listed.map((m) => m.id).sort(), MACHINES.map((m) => m.id).sort(), "same ids");
    for (const m of listed) {
      const w = machineById(m.id)!;
      assert.deepEqual(m.areaMm, w.areaMm, `${m.id} area`);
      assert.equal(m.featureMm, w.featureMm, `${m.id} feature`);
      assert.equal(m.minWallMm, w.minWallMm, `${m.id} wall`);
      assert.equal(m.source, w.url, `${m.id} source`);
    }
    const lasers = ok(run("machines", "laser"), "lasers").stdout;
    assert.match(lasers, /^ok machines: \d+ machines/);
    assert.ok(!/bambu/.test(lasers), "only lasers");
    assert.match(lasers, /height not stated; checks use 50/);
    fails(run("machines", "boat"), 2, /kind must be fdm, resin, laser or cnc/, "bad kind");
  });

  await test("hollow: wall, drain holes, sealed cavity note, needs a solid", async () => {
    const args = ["hollow", "clean.stl", "--wall", "2", "--drain", "2"];
    const r = ok(run(...args), "hollow");
    transcript("hollow", r, args);
    const back = await readBack(join(root, "clean-hollow.stl"));
    assert.ok(back.e.report.manifold);
    within(back.e.report.volumeMm3, CLEAN_VOLUME - 36 * 26 * 16, 0.03, "a 2 mm wall leaves about the shell");
    assert.equal(back.e.report.shells, 1, "drain holes join the cavity to the outside");
    const sealed = ok(run("hollow", "clean.stl", "--out", "sealed.stl"), "hollow sealed");
    assert.match(sealed.stdout, /sealed cavity/);
    fails(run("hollow", "holes.stl"), 1, /needs a closed solid.*Run repair first/, "hollow open");
    fails(run("hollow", "clean.stl", "--wall", "15", "--out", "x.stl"), 1, /fills a shape only 20\.0 mm thick/, "wall too thick");
    assert.ok(!existsSync(join(root, "x.stl")));
  });

  await test("thicken grows the solid", async () => {
    ok(run("thicken", "clean.stl", "0.5"), "thicken");
    const back = await readBack(join(root, "clean-thick.stl"));
    assert.ok(back.e.report.manifold);
    near(back.size[0], 41, 0.2, "grown by 0.5 mm a side");
    fails(run("thicken", "clean.stl", "--out", "t.stl"), 2, /thicken needs a distance/, "no distance");
  });

  await test("scale, resize, rotate, mirror, center, drop", async () => {
    ok(run("scale", "clean.stl", "2"), "scale");
    let back = await readBack(join(root, "clean-scaled.stl"));
    within(back.e.report.volumeMm3, CLEAN_VOLUME * 8, 1e-4, "scale 2 volume");
    near(back.e.bounds.min[2], 0, 1e-4, "stays on the plate");
    ok(run("scale", "clean.stl", "--z", "0.5", "--out", "flat.stl"), "scale z");
    back = await readBack(join(root, "flat.stl"));
    near(back.size[2], 10, 1e-3, "z halved");
    fails(run("scale", "clean.stl", "2", "--x", "3", "--out", "s.stl"), 2, /either one factor/, "both");
    const resized = facts(ok(json("resize", "clean.stl", "--max", "80"), "resize"));
    near(Math.max(...resized.size), 80, 1e-3, "max side");
    near(resized.size[2], 40, 1e-3, "proportions kept");
    fails(run("resize", "clean.stl", "--x", "10", "--y", "10", "--out", "r.stl"), 2, /exactly one/, "two sizes");
    const turned = facts(ok(json("rotate", "clean.stl", "--x", "90"), "rotate"));
    near(turned.size[1], 20, 1e-3, "y becomes the old z");
    near(turned.size[2], 30, 1e-3, "z becomes the old y");
    near(turned.min[2], 0, 1e-3, "lowest point kept");
    const mirrored = facts(ok(json("mirror", "clean.stl", "x"), "mirror"));
    assert.ok(mirrored.closed);
    near(mirrored.volume!, CLEAN_VOLUME, 1e-3, "mirror keeps the volume");
    const moved = facts(ok(json("center", "pieces.stl"), "center"));
    near(moved.min[0] + moved.max[0], 0, 1e-3, "x centred");
    near(moved.min[1] + moved.max[1], 0, 1e-3, "y centred");
    ok(run("run", "clean.stl", "rotate x=180 | scale z=1 | export lifted.stl"), "lift");
    const dropped = facts(ok(json("drop", "lifted.stl"), "drop"));
    near(dropped.min[2], 0, 1e-6, "dropped");
    assert.match(ok(run("drop", "clean.stl", "--out", "d2.stl"), "already").stdout, /Already on the plate/);
  });

  await test("cut and split, read back closed with volumes that add up", async () => {
    const half = facts(ok(json("cut", "clean.stl", "z", "50%", "--keep", "below"), "cut"));
    assert.ok(half.closed);
    near(half.volume!, CLEAN_VOLUME / 2, 1e-2, "half");
    near(half.size[2], 10, 1e-4, "half height");
    fails(run("cut", "clean.stl", "z", "50", "--out", "c.stl"), 1, /misses the model/, "plane outside");
    const r = ok(json("split", "clean.stl", "3", "--axis", "x"), "split");
    const outs = (r.json as { outputs: Array<{ path: string }> }).outputs.map((o) => o.path);
    assert.deepEqual(outs, ["clean-part-1.stl", "clean-part-2.stl", "clean-part-3.stl"]);
    let total = 0;
    for (const o of outs) {
      const back = await readBack(join(root, o));
      assert.ok(back.e.report.manifold, `${o} closed`);
      near(back.size[0], 40 / 3, 1e-3, `${o} width`);
      total += back.e.report.volumeMm3;
    }
    within(total, CLEAN_VOLUME, 1e-4, "parts add up");
    assert.match(ok(run("split", "clean.stl", "2", "--out", "halves.stl"), "split named").stdout, /halves-1\.stl.*halves-2\.stl/);
  });

  await test("simplify and keep-largest", async () => {
    const before = facts(ok(json("inspect", "ball.stl"), "ball"));
    const after = facts(ok(json("simplify", "ball.stl", "0.2"), "simplify"));
    assert.ok(after.triangles < before.triangles, `${after.triangles} < ${before.triangles}`);
    assert.ok(after.closed);
    const largest = facts(ok(json("keep-largest", "pieces.stl"), "keep-largest"));
    assert.equal(largest.pieces, 1);
    near(largest.volume!, CLEAN_VOLUME, 1e-3, "the big box is kept");
  });

  await test("convert to every format and back, same solid", async () => {
    for (const ext of ["3mf", "obj", "glb", "ply", "stl"]) {
      ok(run("convert", "clean.stl", "--out", `conv.${ext}`), `convert ${ext}`);
      const back = await readBack(join(root, `conv.${ext}`));
      assert.ok(back.e.report.manifold, `${ext} closed`);
      within(back.e.report.volumeMm3, CLEAN_VOLUME, 1e-4, `${ext} volume`);
      assert.equal(back.e.report.triangles, 12, `${ext} triangles`);
    }
    // Read by this tool again: the OBJ header's unit and up axis are honoured.
    for (const ext of ["3mf", "obj", "glb", "ply"]) {
      const f = facts(ok(json("inspect", `conv.${ext}`), `inspect ${ext}`));
      assert.deepEqual(f.size.map((v) => +v.toFixed(2)), [40, 30, 20], `${ext} size and orientation survive`);
    }
    fails(run("convert", "clean.stl"), 2, /convert needs an output/, "no out");
    fails(run("convert", "clean.stl", "--out", "x.step"), 2, /extension this tool writes/, "step out");
  });

  await test("make: every ready-made part is a closed solid; settings help; bad settings", async () => {
    assert.match(ok(run("make"), "make list").stdout, /vase, gear, keychain, qr, box, sign, ornament, gridfinity/);
    const gear = ok(run("make", "gear"), "make gear help");
    assert.match(gear.stdout, /teeth=20 \(Teeth, 6 to 200\)/);
    assert.deepEqual(files().filter((f) => f.startsWith("gear")), [], "help writes nothing");
    const parts: Array<[string, string[]]> = [
      ["vase", []],
      ["gear", ["teeth=30", "module=1.5"]],
      ["keychain", ["text=DEX"]],
      ["qr", ["content=https://depthue.com"]],
      ["box", ["part=box"]],
      ["sign", ["line1=HELLO"]],
      ["ornament", []],
      ["gridfinity", []],
      ["gridfinity", ["part=baseplate", "unitsX=3"]],
    ];
    for (const [i, [part, settings]] of parts.entries()) {
      const out = `made-${i}-${part}.3mf`;
      const r = ok(run("make", part, ...settings, "--out", out), `make ${part}`);
      assert.match(r.stdout, new RegExp(`ok make: new part -> ${out}`));
      const back = await readBack(join(root, out));
      assert.ok(back.e.report.manifold, `${part} closed`);
      assert.ok(back.e.report.volumeMm3 > 0, `${part} volume`);
    }
    const gearBack = await readBack(join(root, "made-1-gear.3mf"));
    near(gearBack.size[0], 1.5 * 32, 0.5, "outside diameter m(z+2)");
    fails(run("make", "gear", "teeth=500", "--out", "g.stl"), 1, /Teeth must be at most 200/, "out of range");
    fails(run("make", "gear", "colour=red", "--out", "g.stl"), 2, /gear has no setting "colour"/, "unknown setting");
    fails(run("make", "rocket", "--out", "g.stl"), 2, /No ready-made part "rocket"/, "unknown part");
  });

  await test("relief from 8-bit and 16-bit grey PNGs", async () => {
    write("map.png", greyPng(64, 32, (x) => x / 63));
    const r = ok(json("relief", "map.png", "--width", "100", "--depth", "3", "--base", "2"), "relief");
    const f = facts(r);
    assert.ok(f.closed);
    near(f.size[0], 100, 1e-3, "width");
    near(f.size[1], 50, 1e-3, "height follows the image");
    near(f.size[2], 5, 0.05, "base plus depth");
    write("map16.png", greyPng(40, 40, (x, y) => (x + y) / 78, 16));
    const sixteen = facts(ok(json("relief", "map16.png", "--width", "60", "--invert"), "relief 16"));
    assert.ok(sixteen.closed);
    write("tiny.png", greyPng(8, 8, () => 1));
    fails(run("relief", "tiny.png"), 1, /at least 16/, "too small image");
    write("fake.png", "not a png");
    fails(run("relief", "fake.png", "--out", "f.stl"), 1, /not a PNG/, "fake png");
    fails(run("relief", "map.png", "--width", "20", "--out", "w.stl"), 1, /15 to 400 mm/, "too short");
  });

  await test("run: one call, all steps, all or nothing", async () => {
    const steps = "repair | hollow wall=2 drain=4 | drop | check plate=256x256x256 | export holes-done.3mf";
    const r = ok(run("run", "holes.stl", steps), "run");
    transcript("run", r, ["run", "holes.stl", `"${steps}"`]);
    assert.match(r.stdout, /^ok run: holes\.stl, 5 steps, wrote holes-done\.3mf/);
    assert.match(r.stdout, /\n1 repair: now a closed solid/);
    assert.match(r.stdout, /\n2 hollow wall=2 drain=4: .*volume 24,000 to/);
    assert.match(r.stdout, /\n4 check: closed solid yes; fits the plate yes/);
    const back = await readBack(join(root, "holes-done.3mf"));
    assert.ok(back.e.report.manifold);
    const before = files();
    const bad = run("run", "holes.stl", "repair | export early.stl | hollow wall=50 | export late.stl");
    fails(bad, 1, /step 3 \(hollow\)/, "failing step");
    assert.deepEqual(files(), before, "nothing written, not even the early export");
    fails(run("run", "holes.stl", "repair | hollow"), 2, /writes nothing\. End it with export/, "no export");
    fails(run("run", "holes.stl", "repair | lay-flat | export a.stl"), 2, /step 2 \(lay-flat\): lay-flat is not in this version/, "lay-flat");
    fails(run("run", "holes.stl", "repair | convert | export a.stl"), 2, /convert is not a step/, "convert in run");
    fails(run("run", "holes.stl", "repair || export a.stl"), 2, /A step is empty/, "empty step");
    fails(run("run", "holes.stl", "split 2 | export a.stl"), 2, /must be the last step/, "split not last");
    const splitRun = ok(run("run", "holes.stl", "repair | split 2 out=pair.stl"), "split in run");
    assert.match(splitRun.stdout, /pair-1\.stl.*pair-2\.stl/);
    const twice = ok(run("run", "clean.stl", "export a1.stl | scale 2 | export a2.obj"), "two exports");
    assert.match(twice.stdout, /wrote a1\.stl .*a2\.obj/);
  });

  await test("open prints the workspace link and uploads nothing", () => {
    const r = ok(run("open", "clean.stl"), "open");
    assert.match(r.stdout, /https:\/\/app\.depthue\.com\/workspace\/new\/\?kind=model/);
    fails(run("lay-flat", "clean.stl"), 2, /rotate.*drop/, "lay-flat command");
  });

  // ---------------------------------------------------------------- hostile

  await test("hostile files: random bytes, empty, lying header, zip in disguise, zip bomb, huge, too many triangles", () => {
    const before = files();
    const noise = new Uint8Array(5000);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    write("noise.stl", noise);
    fails(run("repair", "noise.stl"), 1, /could not be read as a STL model/, "random bytes");
    write("empty.stl", new Uint8Array());
    fails(run("inspect", "empty.stl"), 2, /empty\.stl is empty/, "empty file");
    // A binary STL that claims a billion triangles but holds two.
    const two = readFileSync(join(root, "clean.stl")).subarray(0, 84 + 2 * 50);
    const liar = new Uint8Array(two);
    new DataView(liar.buffer).setUint32(80, 1_000_000_000, true);
    write("liar.stl", liar);
    const lied = ok(run("inspect", "liar.stl"), "lying header");
    assert.match(lied.stdout, /2 triangles/);
    assert.match(lied.stdout, /promised 1,000,000,000 triangles; 2 were read/);
    const headerOnly = liar.slice(0, 84);
    write("liar-empty.stl", headerOnly);
    fails(run("inspect", "liar-empty.stl"), 1, /empty or damaged/, "header only");
    write("zipped.stl", zipSync({ "a.stl": readFileSync(join(root, "clean.stl")) }));
    fails(run("inspect", "zipped.stl"), 2, /is a zip archive, not a \.stl file/, "zip as stl");
    write("plain.3mf", readFileSync(join(root, "clean.stl")));
    fails(run("inspect", "plain.3mf"), 2, /is not a 3MF/, "stl as 3mf");
    // A 3MF whose zip directory says it unpacks to almost 4 GB.
    const bomb = zipSync({ "3D/3dmodel.model": new Uint8Array(1000) });
    const view = new DataView(bomb.buffer);
    for (let i = bomb.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 0xfffffff0, true);
        break;
      }
    }
    write("bomb.3mf", bomb);
    fails(run("inspect", "bomb.3mf"), 2, /unpacks to .* MB, over the 1024 MB limit/, "zip bomb");
    // 121 MB, refused before a byte is read (a sparse file, so the test is cheap).
    writeFileSync(join(root, "huge.stl"), "");
    truncateSync(join(root, "huge.stl"), 121 * 1024 * 1024);
    const started = Date.now();
    fails(run("inspect", "huge.stl"), 2, /121 MB, over the 120 MB limit/, "huge");
    assert.ok(Date.now() - started < 5000, "refused fast");
    // An OBJ with 2.6 million faces over three corners: small file, too many triangles.
    const obj = `v 0 0 0\nv 1 0 0\nv 0 1 0\n${"f 1 2 3\n".repeat(2_600_000)}`;
    write("many.obj", obj);
    fails(run("inspect", "many.obj"), 1, /2,600,000 triangles, over the 2,500,000 limit/, "triangle cap");
    write("x.step", "ISO-10303-21;");
    fails(run("inspect", "x.step"), 2, /CAD file/, "step input");
    rmSync(join(root, "huge.stl"));
    rmSync(join(root, "many.obj"));
    assert.deepEqual(files().filter((f) => !before.includes(f)).sort(), ["bomb.3mf", "empty.stl", "liar-empty.stl", "liar.stl", "noise.stl", "plain.3mf", "x.step", "zipped.stl"].sort(), "only the test's own inputs were added");
  });

  await test("the folder fence: climbing out, absolute paths, symlinks out, links as outputs, the input never overwritten", () => {
    writeFileSync(join(outside, "secret.stl"), readFileSync(join(root, "clean.stl")));
    fails(run("inspect", "../" + outside.split("/").pop() + "/secret.stl"), 2, /outside the allowed folder/, "climb out");
    fails(run("inspect", join(outside, "secret.stl")), 2, /outside the allowed folder/, "absolute outside");
    symlinkSync(join(outside, "secret.stl"), join(root, "link.stl"));
    fails(run("inspect", "link.stl"), 2, /outside the allowed folder/, "symlink to a file outside");
    symlinkSync(outside, join(root, "door"));
    fails(run("repair", "holes.stl", "--out", "door/escaped.stl"), 2, /outside the allowed folder/, "symlinked folder as output");
    assert.ok(!existsSync(join(outside, "escaped.stl")), "nothing landed outside");
    fails(run("repair", "holes.stl", "--out", "../escaped.stl"), 2, /outside the allowed folder/, "output climbing out");
    symlinkSync(join(root, "clean.stl"), join(root, "inner-link.stl"));
    fails(run("convert", "holes.stl", "--out", "inner-link.stl", "--force"), 2, /is a link/, "link as output, even with force");
    fails(run("scale", "clean.stl", "2", "--out", "clean.stl", "--force"), 2, /is the input file/, "input never overwritten");
    fails(run("scale", "clean.stl", "2", "--out", "clean-scaled.stl"), 2, /already exists\. Pass --force/, "no overwrite without force");
    const forced = ok(run("scale", "clean.stl", "3", "--out", "clean-scaled.stl", "--force"), "force");
    assert.match(forced.stdout, /clean-scaled\.stl/);
    fails(run("repair", "holes.stl", "--out", "nofolder/x.stl"), 2, /folder for nofolder\/x\.stl does not exist/, "missing folder");
    mkdirSync(join(root, "sub"));
    ok(cli(join(root, "sub"), ["inspect", "../clean.stl", "--root", root]), "--root widens to the given folder");
    fails(cli(join(root, "sub"), ["inspect", "../clean.stl"]), 2, /outside the allowed folder/, "started in sub, root is sub");
    fails(cli("/", ["inspect", "clean.stl"]), 2, /whole disk/, "refuses the disk root");
    assert.deepEqual(readdirSync(outside), ["secret.stl"], "the outside folder is untouched");
  });

  await test("time limit: stops, says so, writes nothing", () => {
    const before = files();
    const r = run("hollow", "big.stl", "--wall", "1", "--resolution", "0.1", "--timeout", "1", "--out", "slow.stl");
    fails(r, 1, /Stopped at the 1 s time limit/, "timeout");
    assert.deepEqual(files(), before);
  });

  await test("no network: every command under a socket, DNS, HTTP and process trap", () => {
    const logFile = join(outside, "net.log");
    const trapped = (args: string[]) => cli(root, args, { nodeArgs: ["--import", join(PKG, "test/no-network.mjs")], env: { DEPTHUE_NET_LOG: logFile } });
    const calls = [
      ["inspect", "holes.stl"],
      ["check", "clean.stl"],
      ["repair", "holes.stl", "--out", "net-1.stl"],
      ["hollow", "clean.stl", "--drain", "1", "--out", "net-2.glb"],
      ["make", "sign", "line1=NET", "--out", "net-3.3mf"],
      ["relief", "map.png", "--out", "net-4.obj"],
      ["run", "holes.stl", "repair | scale 2 | split 2 out=net-5.ply"],
      ["open", "clean.stl"],
    ];
    for (const args of calls) ok(trapped(args), `trapped ${args[0]}`);
    const log = readFileSync(logFile, "utf8").trim().split("\n");
    const attempts = log.filter((l) => !l.startsWith("loaded"));
    assert.deepEqual(attempts, [], "no network or process attempt");
    assert.ok(log.filter((l) => l === "loaded worker").length >= calls.length - 1, "the trap ran inside the engine worker too");
  });

  await test("MCP server: core and full tool sets, every tool over stdio, errors, roots", async () => {
    const connect = async (args: string[] = []) => {
      const client = new Client({ name: "depthue-test", version: "1.0.0" });
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", ...args], cwd: root, stderr: "pipe" }));
      return client;
    };
    const mcpLines: string[] = [];
    const caller = (client: Client) => {
      const call = async (name: string, args: Record<string, unknown>) => {
        const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text: string }>; isError?: boolean };
        return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
      };
      const expectOk = async (name: string, args: Record<string, unknown>) => {
        const r = await call(name, args);
        assert.ok(!r.isError, `${name}: ${r.text}`);
        assert.match(r.text, new RegExp(`^ok ${name}`));
        if (["inspect", "repair", "hollow", "check", "convert", "run"].includes(name) && /m-|holes/.test(JSON.stringify(args))) mcpLines.push(`> ${name} ${JSON.stringify(args)}`, r.text, "");
        return r.text;
      };
      return { call, expectOk };
    };

    const client = await connect();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["check", "hollow", "inspect", "machines", "make", "relief", "repair", "run"]);
    writeFileSync(join(outside, "tools-core.json"), JSON.stringify(tools));
    const init = client.getInstructions() ?? "";
    writeFileSync(join(outside, "instructions.txt"), init);
    console.log(`  core tool list: ${tools.length} tools, ${JSON.stringify(tools).length} characters; instructions ${init.length} characters`);
    const { call, expectOk } = caller(client);
    await expectOk("inspect", { file: "holes.stl" });
    await expectOk("repair", { file: "holes.stl", out: "m-repaired.stl" });
    await expectOk("hollow", { file: "m-repaired.stl", wall: 2, drain: 4, out: "m-hollow.stl" });
    await expectOk("check", { file: "m-hollow.stl", plate: "256x256x256", nozzle: 0.4 });
    assert.match(await expectOk("machines", { kind: "resin" }), /elegoo-mars-5-ultra/);
    assert.match(await expectOk("check", { file: "m-hollow.stl", machine: "bambu-a1-mini" }), /on Bambu Lab A1 mini, 180 x 180 x 180 mm plate/);
    await expectOk("run", { file: "m-hollow.stl", steps: "export m-hollow.3mf" });
    const settings = await expectOk("make", { part: "box" });
    assert.match(settings, /innerWidthMm=60/);
    await expectOk("make", { part: "box", settings: { innerWidthMm: 50, part: "box" }, out: "m-box.stl" });
    await expectOk("relief", { image: "map.png", width: 80, out: "m-relief.stl" });
    await expectOk("run", { file: "holes.stl", steps: "repair | hollow wall=2 drain=4 | drop | check | export m-run.3mf" });
    await expectOk("run", { file: "clean.stl", steps: "thicken by=0.4 | scale 2 | resize max=100 | rotate y=90 | mirror y | center | drop | simplify 0.1 | keep-largest | cut z at=25% keep=above | split 2 axis=y out=m-chain.stl" });

    const full = await connect(["--tools", "all"]);
    const all = (await full.listTools()).tools;
    assert.deepEqual(all.map((t) => t.name).sort(), ["center", "check", "convert", "cut", "drop", "hollow", "inspect", "keep-largest", "machines", "make", "mirror", "relief", "repair", "resize", "rotate", "run", "scale", "simplify", "split", "thicken"].sort());
    writeFileSync(join(outside, "tools-all.json"), JSON.stringify(all));
    console.log(`  full tool list: ${all.length} tools, ${JSON.stringify(all).length} characters`);
    const f = caller(full);
    await f.expectOk("convert", { file: "m-hollow.stl", out: "m-hollow.obj" });
    await f.expectOk("thicken", { file: "clean.stl", by: 0.4, out: "m-thick.stl" });
    await f.expectOk("scale", { file: "clean.stl", factor: 2, out: "m-scale.stl" });
    await f.expectOk("resize", { file: "clean.stl", max: 100, out: "m-resize.stl" });
    await f.expectOk("rotate", { file: "clean.stl", y: 90, out: "m-rotate.stl" });
    await f.expectOk("mirror", { file: "clean.stl", axis: "y", out: "m-mirror.stl" });
    await f.expectOk("center", { file: "pieces.stl", out: "m-center.stl" });
    await f.expectOk("drop", { file: "lifted.stl", out: "m-drop.stl" });
    await f.expectOk("cut", { file: "clean.stl", axis: "z", at: "25%", keep: "above", out: "m-cut.stl" });
    await f.expectOk("split", { file: "clean.stl", parts: 2, axis: "y", out: "m-split.stl" });
    await f.expectOk("simplify", { file: "ball.stl", tolerance: 0.1, out: "m-simple.stl" });
    await f.expectOk("keep-largest", { file: "pieces.stl", out: "m-largest.stl" });
    await full.close();
    for (const name of ["m-repaired.stl", "m-hollow.3mf", "m-hollow.obj", "m-split-1.stl", "m-split-2.stl", "m-chain-1.stl", "m-box.stl", "m-relief.stl", "m-run.3mf"]) assert.ok((await readBack(join(root, name))).e.report.manifold, `${name} closed`);
    const climb = await call("inspect", { file: "../x.stl" });
    assert.ok(climb.isError && /outside the allowed folder/.test(climb.text));
    const clobber = await call("repair", { file: "holes.stl", out: "m-repaired.stl" });
    assert.ok(clobber.isError && /already exists/.test(clobber.text));
    const unknown = await call("scale", { file: "clean.stl", factor: 2 });
    assert.ok(unknown.isError && /no such tool/.test(unknown.text), "scale is a run step in the core set");
    const explode = await call("explode", {});
    assert.ok(explode.isError);
    const badArg = await call("hollow", { file: "clean.stl", wall: "thick" });
    assert.ok(badArg.isError && /hollow wall must be a number/.test(badArg.text));
    await client.close();
    writeFileSync(join(outside, "mcp-transcript.txt"), mcpLines.join("\n"));

    // A client that shares roots: the server narrows to them.
    const sub = join(root, "shared");
    mkdirSync(sub);
    writeFileSync(join(sub, "in.stl"), readFileSync(join(root, "clean.stl")));
    const rooted = new Client({ name: "depthue-roots", version: "1.0.0" }, { capabilities: { roots: { listChanged: true } } });
    rooted.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: `file://${sub}`, name: "shared" }] }));
    await rooted.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], cwd: root, stderr: "pipe" }));
    await new Promise((r) => setTimeout(r, 300));
    const inRoot = (await rooted.callTool({ name: "inspect", arguments: { file: "in.stl" } })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(!inRoot.isError, inRoot.content[0].text);
    const outRoot = (await rooted.callTool({ name: "inspect", arguments: { file: join(root, "clean.stl") } })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(outRoot.isError && /outside the allowed folder/.test(outRoot.content[0].text), "outside the client's root is refused");
    await rooted.close();

    // Started at the disk root (as some desktop apps do) with no roots from the client: it answers, but refuses to work.
    const atDisk = new Client({ name: "depthue-disk", version: "1.0.0" });
    await atDisk.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], cwd: "/", stderr: "pipe" }));
    const refused = (await atDisk.callTool({ name: "inspect", arguments: { file: "x.stl" } })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(refused.isError && /whole disk.*--root/.test(refused.content[0].text), refused.content[0].text);
    await atDisk.close();
  });

  writeFileSync(join(outside, "cli-transcript.txt"), transcriptLines.join("\n"));
  console.log(`\n${passed} tests passed. Transcripts and the tool list in ${outside}`);
  rmSync(root, { recursive: true, force: true });
  if (process.env.DEPTHUE_KEEP_OUT) console.log(`kept ${outside}`);
}

main().catch((error) => {
  console.error(error);
  console.error(`corpus kept in ${root}`);
  process.exit(1);
});
