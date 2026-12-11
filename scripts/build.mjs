/**
 * Builds the package into integrations/agent/dist:
 *
 *   depthue.mjs            the command line, the MCP server and the engine, one file
 *   manifold.wasm          the Manifold geometry kernel (Apache-2.0)
 *   fonts/                 the Studio text fonts with their OFL notices
 *   THIRD_PARTY_NOTICES.md every bundled package with its licence text
 *   bundle.json            what went in: our source files, packages, Node built-ins
 *
 * The workspace's kernel is imported from src/lib/studio, never copied. Two
 * of its imports are swapped for stubs: STEP and IGES (OpenCascade) and the
 * scripted-part runner, neither of which this tool uses. The build fails if a
 * bundled package has a licence outside MIT, Apache-2.0, BSD, ISC or 0BSD, if
 * anything from src/lib/meshcad gets in, or if the bundle imports a Node
 * module that can reach the network or start a process.
 *
 * It runs in two layouts with the same result:
 *   - inside the Depthue repo: the kernel is src/ of the repo, the fonts are
 *     in public/; `node integrations/agent/scripts/build.mjs`;
 *   - in the public repo made by scripts/export-public.mjs: the kernel is the
 *     generated kernel/ folder and the fonts are in assets/; `npm run build`.
 * The `// path` comments esbuild writes above each module are removed, so the
 * two layouts give the same bundle byte for byte.
 */
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, "..");
/** The public repo carries the kernel as a generated snapshot in kernel/. */
const publicLayout = existsSync(join(pkgDir, "kernel", "SNAPSHOT.json"));
const repo = publicLayout ? pkgDir : resolve(pkgDir, "../..");
const kernelRoot = publicLayout ? join(pkgDir, "kernel") : join(repo, "src");
const fontRoot = publicLayout ? join(pkgDir, "assets") : join(repo, "public");
const dist = join(pkgDir, "dist");
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const ALLOWED_LICENCES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"]);
/** Node modules the bundle may import. Nothing that opens a socket or starts a process. */
const ALLOWED_BUILTINS = new Set(["node:fs", "fs", "node:path", "path", "node:url", "url", "node:worker_threads", "node:crypto", "crypto", "node:module", "module", "node:process", "process"]);

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const stubs = {
  name: "depthue-stubs",
  setup(b) {
    b.onResolve({ filter: /(^|\/)cad-step$/ }, () => ({ path: join(pkgDir, "src/stubs/cad-step.ts") }));
    b.onResolve({ filter: /^\.\/script$/ }, (args) => (args.importer.endsWith(join("kernel", "evaluate.ts")) ? { path: join(pkgDir, "src/stubs/script.ts") } : undefined));
  },
};

const result = await build({
  entryPoints: [join(pkgDir, "src/main.ts")],
  outfile: join(dist, "depthue.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  absWorkingDir: repo,
  alias: { "@": kernelRoot },
  plugins: [stubs],
  define: { __DEPTHUE_VERSION__: JSON.stringify(pkg.version) },
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __depthueRequire } from 'node:module';\nconst require = __depthueRequire(import.meta.url);" },
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
});

const inputs = Object.keys(result.metafile.inputs);
const ours = inputs.filter((i) => !i.includes("node_modules/")).sort();
if (ours.some((i) => i.includes("src/lib/meshcad"))) throw new Error("src/lib/meshcad must never be in this package.");
if (ours.some((i) => i.endsWith("lib/cad-step.ts") || i.endsWith("lib/studio/kernel/script.ts"))) throw new Error("The STEP and script stubs were not applied.");

const output = Object.values(result.metafile.outputs)[0];
const builtins = [...new Set(output.imports.filter((i) => i.external).map((i) => i.path))].sort();
const refused = builtins.filter((b) => !ALLOWED_BUILTINS.has(b));
if (refused.length) throw new Error(`The bundle imports Node modules it must not: ${refused.join(", ")}`);

// Every bundled package, with its licence, from its own package.json.
const packages = new Map();
for (const input of inputs) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input);
  if (!match) continue;
  const dir = join(repo, match[1]);
  if (packages.has(dir)) continue;
  const meta = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const licence = typeof meta.license === "string" ? meta.license : meta.license?.type ?? "UNKNOWN";
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  let text = file ? readFileSync(join(dir, file), "utf8").trim() : null;
  if (!text) {
    // No licence file: take the copyright lines from the bundled source itself, then the licence's standard text.
    const head = readFileSync(join(repo, input), "utf8").split("\n").slice(0, 40);
    const lines = [...new Set(head.filter((l) => /copyright|licen[cs]ed under/i.test(l)).map((l) => l.replace(/^\s*(\/\/|\*|\/\*)\s?/, "").trim()))];
    if (lines.length && licence === "MIT") text = `${lines.join("\n")}\n\n${MIT_TEXT}`;
  }
  packages.set(dir, { name: meta.name, version: meta.version, licence, text });
}
const bad = [...packages.values()].filter((p) => !ALLOWED_LICENCES.has(p.licence));
if (bad.length) throw new Error(`Bundled packages with a licence outside the allowed list: ${bad.map((p) => `${p.name} (${p.licence})`).join(", ")}`);
const missingText = [...packages.values()].filter((p) => !p.text);

// The kernel's wasm, next to the bundle (its loader finds it by import.meta.url).
copyFileSync(join(repo, "node_modules/manifold-3d/manifold.wasm"), join(dist, "manifold.wasm"));

// esbuild names each module's source path in a comment; the paths differ between the two layouts, the code does not.
const bundlePath = join(dist, "depthue.mjs");
let text = readFileSync(bundlePath, "utf8").replace(/^\/\/ (?:src|kernel|integrations|node_modules)\/[^\n]*\.(?:ts|tsx|js|mjs|cjs)\n/gm, "");
// It also names lazily started modules by path. Here those names take the public layout's paths.
if (!publicLayout) text = text.replace(/"(integrations\/agent\/src|src)\/([\w./-]+\.ts)"/g, (_, top, rest) => `"${top === "src" ? "kernel" : "src"}/${rest}"`);
writeFileSync(bundlePath, text);

// The fonts the ready-made parts use, each with its OFL notice.
const fontsSource = readFileSync(join(kernelRoot, "lib/studio/fonts.ts"), "utf8");
const fontUrls = [...fontsSource.matchAll(/url: "(\/fonts\/[^"]+\.ttf)"/g)].map((m) => m[1]);
if (fontUrls.length < 10) throw new Error("Could not read the font list from src/lib/studio/fonts.ts.");
for (const url of fontUrls) {
  const from = join(fontRoot, url);
  const to = join(dist, url);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  const ofl = join(dirname(from), "OFL.txt");
  if (!existsSync(ofl)) throw new Error(`No OFL.txt next to ${url}.`);
  copyFileSync(ofl, join(dirname(to), "OFL.txt"));
}

const notices = [
  "# Third-party notices",
  "",
  `depthue ${pkg.version} bundles the packages below into dist/depthue.mjs and ships dist/manifold.wasm from manifold-3d. Each keeps its own licence, reproduced here.`,
  "",
  `The fonts in dist/fonts are unmodified files from the Google Fonts repository under the SIL Open Font License 1.1; each folder holds its OFL.txt. Fonts: ${fontUrls.map((u) => u.split("/").pop()).join(", ")}.`,
  "",
  ...[...packages.values()].sort((a, b) => a.name.localeCompare(b.name)).flatMap((p) => [`## ${p.name} ${p.version} (${p.licence})`, "", p.text ?? `Licence: ${p.licence}. The package ships no licence file.`, ""]),
].join("\n");
writeFileSync(join(dist, "THIRD_PARTY_NOTICES.md"), notices);

writeFileSync(
  join(dist, "bundle.json"),
  JSON.stringify({ version: pkg.version, layout: publicLayout ? "public" : "depthue", ourFiles: ours, packages: [...packages.values()].map(({ name, version, licence }) => ({ name, version, licence })), nodeModules: builtins, fonts: fontUrls }, null, 2),
);

const bytes = readFileSync(join(dist, "depthue.mjs")).length;
console.log(`built ${relative(repo, join(dist, "depthue.mjs"))} (${(bytes / 1024 / 1024).toFixed(2)} MB), ${ours.length} Depthue source files, ${packages.size} packages: ${[...packages.values()].map((p) => `${p.name} ${p.licence}`).join(", ")}`);
console.log(`Node modules imported: ${builtins.join(", ")}`);
if (missingText.length) console.log(`No licence file in: ${missingText.map((p) => p.name).join(", ")} (named in the notices by licence)`);
