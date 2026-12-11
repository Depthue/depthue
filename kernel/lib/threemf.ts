// GENERATED from Depthue Studio (src/lib/threemf.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
import { strFromU8, unzipSync, zipSync } from "fflate";
import { weld } from "./mesh";

/**
 * A 3MF reader that turns a project into plain triangle soups, one per build
 * item, in millimetres.
 *
 * 3MF is a zip of XML. The parts that matter for geometry:
 *
 *   3D/3dmodel.model                    the root model and the <build> list
 *   <object><mesh>                      vertices + triangles
 *   <object><components><component>    references to other objects, each
 *                                       with its own transform, optionally in
 *                                       another .model file (p:path, the
 *                                       Production extension Bambu Studio,
 *                                       OrcaSlicer and PrusaSlicer use)
 *   <build><item objectid transform>    what is actually on the plate
 *
 * Transforms are 3x4 matrices in row-vector form: "m00 m01 m02 m10 m11 m12
 * m20 m21 m22 m30 m31 m32", applied as [x y z 1] · M.
 */

export type Part = { name: string; triangles: Float32Array };
export type ThreeMfResult = { parts: Part[]; unit: string; warnings: string[] };

type Mat = number[]; // 12 numbers
const IDENTITY: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function parseMatrix(value: string | null): Mat {
  if (!value) return IDENTITY;
  const n = value.trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : IDENTITY;
}

/**
 * A transform written in a model file whose unit is not millimetres, in millimetres: the move
 * (m30, m31, m32) is a distance in that file's unit, while the vertices are already scaled to mm.
 * The turn and scale part has no unit. A millimetre file keeps the very same matrix.
 */
function inMm(m: Mat, scale: number): Mat {
  if (scale === 1) return m;
  const r = m.slice();
  r[9] *= scale;
  r[10] *= scale;
  r[11] *= scale;
  return r;
}

/** a then b: a point transformed by `a`, then by `b`. */
function multiply(a: Mat, b: Mat): Mat {
  const r = new Array(12).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      let sum = row === 3 ? b[9 + col] : 0;
      for (let k = 0; k < 3; k++) sum += a[row * 3 + k] * b[k * 3 + col];
      r[row * 3 + col] = sum;
    }
  }
  return r;
}

const UNIT_TO_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

type ModelDoc = { doc: Document; path: string; scale: number };

function localName(el: Element) {
  return el.localName || el.nodeName.split(":").pop() || "";
}

function children(el: Element, name: string): Element[] {
  return Array.from(el.children).filter((c) => localName(c) === name);
}

function child(el: Element, name: string): Element | undefined {
  return children(el, name)[0];
}

function attr(el: Element, name: string): string | null {
  if (el.hasAttribute(name)) return el.getAttribute(name);
  // Namespaced attributes such as p:path.
  for (const a of Array.from(el.attributes)) if (a.localName === name.split(":").pop()) return a.value;
  return null;
}

export function readThreeMf(buffer: ArrayBuffer): ThreeMfResult {
  const files = unzipSync(new Uint8Array(buffer));
  const warnings: string[] = [];
  const models = new Map<string, ModelDoc>();
  const parser = new DOMParser();

  for (const [name, data] of Object.entries(files)) {
    if (!/\.model$/i.test(name)) continue;
    const path = `/${name.replace(/^\/+/, "")}`;
    const doc = parser.parseFromString(strFromU8(data), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      warnings.push(`Could not read ${name}. It was skipped.`);
      continue;
    }
    const unit = doc.documentElement.getAttribute("unit") ?? "millimeter";
    models.set(path.toLowerCase(), { doc, path, scale: UNIT_TO_MM[unit] ?? 1 });
  }

  const rootPath = Object.keys(files).find((f) => /(^|\/)3D\/3dmodel\.model$/i.test(f));
  const root = rootPath ? models.get(`/${rootPath}`.toLowerCase()) : [...models.values()][0];
  if (!root) throw new Error("This file does not contain a 3D model. Is it a 3MF?");

  const objectCache = new Map<string, Element>();
  const findObject = (path: string, id: string): { el: Element; model: ModelDoc } | null => {
    const model = models.get(path.toLowerCase());
    if (!model) return null;
    const key = `${path.toLowerCase()}#${id}`;
    let el = objectCache.get(key);
    if (!el) {
      // By local name in any namespace: never walk every vertex element.
      el = Array.from(model.doc.getElementsByTagNameNS("*", "object")).find((e) => e.getAttribute("id") === id);
      if (el) objectCache.set(key, el);
    }
    return el ? { el, model } : null;
  };

  const collect = (path: string, id: string, transform: Mat, out: number[], depth = 0) => {
    if (depth > 16) {
      warnings.push("Stopped after 16 levels of objects inside objects. The rest was skipped.");
      return;
    }
    const found = findObject(path, id);
    if (!found) {
      warnings.push(`Object ${id} is missing from ${path}. It was skipped.`);
      return;
    }
    const { el, model } = found;
    const mesh = child(el, "mesh");
    if (mesh) {
      const s = model.scale;
      const verts: number[] = [];
      const vertsEl = child(mesh, "vertices");
      for (const v of vertsEl ? children(vertsEl, "vertex") : []) {
        verts.push(Number(v.getAttribute("x")) * s, Number(v.getAttribute("y")) * s, Number(v.getAttribute("z")) * s);
      }
      const trisEl = child(mesh, "triangles");
      const m = transform;
      const tx = (i: number) => {
        const x = verts[i * 3], y = verts[i * 3 + 1], z = verts[i * 3 + 2];
        return [
          x * m[0] + y * m[3] + z * m[6] + m[9],
          x * m[1] + y * m[4] + z * m[7] + m[10],
          x * m[2] + y * m[5] + z * m[8] + m[11],
        ];
      };
      for (const t of trisEl ? children(trisEl, "triangle") : []) {
        const a = tx(Number(t.getAttribute("v1")));
        const b = tx(Number(t.getAttribute("v2")));
        const c = tx(Number(t.getAttribute("v3")));
        out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      }
    }
    const comps = child(el, "components");
    for (const comp of comps ? children(comps, "component") : []) {
      const target = attr(comp, "p:path") ?? path;
      // the component's move is in the unit of the file it is written in
      const local = inMm(parseMatrix(comp.getAttribute("transform")), model.scale);
      collect(target, comp.getAttribute("objectid") ?? "", multiply(local, transform), out, depth + 1);
    }
  };

  const parts: Part[] = [];
  const build = root.doc.getElementsByTagNameNS("*", "build")[0];
  const items = build ? children(build, "item") : [];
  if (items.length === 0) warnings.push("This 3MF has no build list, so every object was converted.");

  const list = items.length
    ? items.map((item) => ({ id: item.getAttribute("objectid") ?? "", transform: inMm(parseMatrix(item.getAttribute("transform")), root.scale) }))
    : Array.from(root.doc.getElementsByTagNameNS("*", "object")).map((e) => ({
        id: e.getAttribute("id") ?? "",
        transform: IDENTITY,
      }));

  list.forEach((item, index) => {
    const out: number[] = [];
    collect(root.path, item.id, item.transform, out);
    if (!out.length) return;
    const obj = findObject(root.path, item.id)?.el;
    const name = obj?.getAttribute("name") || `object-${index + 1}`;
    parts.push({ name, triangles: new Float32Array(out) });
  });

  if (!parts.length) throw new Error("No printable geometry was found in this 3MF.");
  return { parts, unit: root.doc.documentElement.getAttribute("unit") ?? "millimeter", warnings };
}

export type ThreeMfObject = {
  name: string;
  /** Triangle soup in millimetres, counter-clockwise seen from outside. */
  triangles: Float32Array;
  /** Display colour as #rrggbb, written as a base material. */
  color?: string;
};

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
const num = (n: number) => {
  const s = n.toFixed(4);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
};

/**
 * A 3MF package (core spec, millimetres) with one object and one build item per
 * input, so slicers keep the parts separate: one part per colour or filament.
 * Vertices are welded so each object is a proper indexed mesh.
 */
export function writeThreeMf(objects: ThreeMfObject[], title = "Depthue export"): Uint8Array {
  const enc = new TextEncoder();
  const colored = objects.some((o) => o.color);
  const parts: string[] = [];
  parts.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    ` <metadata name="Title">${xml(title)}</metadata>\n <metadata name="Application">depthue.com</metadata>\n <resources>\n`,
  );
  if (colored) {
    parts.push('  <basematerials id="1">\n');
    objects.forEach((o, i) => parts.push(`   <base name="${xml(o.name || `Part ${i + 1}`)}" displaycolor="${(o.color ?? "#cccccc").toUpperCase()}FF" />\n`));
    parts.push("  </basematerials>\n");
  }
  objects.forEach((o, i) => {
    const id = i + 2;
    const { positions, indices } = weld(o.triangles);
    parts.push(`  <object id="${id}" type="model" name="${xml(o.name || `Part ${i + 1}`)}"${colored ? ` pid="1" pindex="${i}"` : ""}>\n   <mesh>\n    <vertices>\n`);
    const v: string[] = [];
    for (let k = 0; k < positions.length; k += 3) v.push(`     <vertex x="${num(positions[k])}" y="${num(positions[k + 1])}" z="${num(positions[k + 2])}" />`);
    parts.push(v.join("\n"), "\n    </vertices>\n    <triangles>\n");
    const t: string[] = [];
    for (let k = 0; k < indices.length; k += 3) {
      const a = indices[k], b = indices[k + 1], c = indices[k + 2];
      if (a === b || b === c || a === c) continue;
      t.push(`     <triangle v1="${a}" v2="${b}" v3="${c}" />`);
    }
    parts.push(t.join("\n"), "\n    </triangles>\n   </mesh>\n  </object>\n");
  });
  parts.push(" </resources>\n <build>\n");
  objects.forEach((_, i) => parts.push(`  <item objectid="${i + 2}" />\n`));
  parts.push(" </build>\n</model>\n");

  return zipSync({
    "[Content_Types].xml": enc.encode(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" /><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" /></Types>\n',
    ),
    "_rels/.rels": enc.encode(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" /></Relationships>\n',
    ),
    "3D/3dmodel.model": enc.encode(parts.join("")),
  });
}
