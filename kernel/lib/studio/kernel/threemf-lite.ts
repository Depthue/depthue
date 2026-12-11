// GENERATED from Depthue Studio (src/lib/studio/kernel/threemf-lite.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * A 3MF reader that works without DOMParser, for the kernel worker and Node.
 *
 * The full reader in src/lib/threemf.ts needs the DOM. This one scans the
 * model XML with regular expressions, which is enough for the core spec:
 * mesh objects (vertices and triangles), component objects with transforms
 * (also across the Production extension's p:path files) and build items.
 * Output is one triangle soup per build item, in millimetres, like
 * readThreeMf.
 */
import { strFromU8, unzipSync } from "fflate";

export type LitePart = { name: string; triangles: Float32Array };
export type LiteResult = { parts: LitePart[]; unit: string; warnings: string[] };

type Mat = number[]; // 12 numbers, row vector form like the 3MF spec
const IDENTITY: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

const UNIT_TO_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

function parseMatrix(value: string | undefined): Mat {
  if (!value) return IDENTITY;
  const n = value.trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : IDENTITY;
}

/** a then b: a point transformed by `a`, then by `b`. */
function multiply(a: Mat, b: Mat): Mat {
  const r = new Array<number>(12).fill(0);
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 3; col++) {
      let sum = row === 3 ? b[9 + col] : 0;
      for (let k = 0; k < 3; k++) sum += a[row * 3 + k] * b[k * 3 + col];
      r[row * 3 + col] = sum;
    }
  return r;
}

const attr = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match ? match[1] : undefined;
};

const unescape = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+);/g, (_, code: string) => {
    if (code === "lt") return "<";
    if (code === "gt") return ">";
    if (code === "amp") return "&";
    if (code === "quot") return '"';
    if (code === "apos") return "'";
    return String.fromCodePoint(Number(code.slice(1)));
  });

type LiteObject = {
  name: string;
  vertices: Float32Array;
  triangles: Uint32Array;
  components: Array<{ objectId: string; path: string; transform: Mat }>;
};

type LiteModel = { path: string; scale: number; unit: string; objects: Map<string, LiteObject> };

function parseModel(xml: string, path: string): LiteModel {
  const modelTag = /<(?:\w+:)?model\b[^>]*>/.exec(xml)?.[0] ?? "";
  const unit = attr(modelTag, "unit") ?? "millimeter";
  const objects = new Map<string, LiteObject>();
  const objectRe = /<(?:\w+:)?object\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?object>/g;
  let match: RegExpExecArray | null;
  while ((match = objectRe.exec(xml))) {
    const head = match[1];
    const body = match[2];
    const id = attr(head, "id");
    if (!id) continue;
    const verts: number[] = [];
    const vertexRe = /<(?:\w+:)?vertex\b([^>]*)\/?>/g;
    let v: RegExpExecArray | null;
    while ((v = vertexRe.exec(body))) verts.push(Number(attr(v[1], "x")), Number(attr(v[1], "y")), Number(attr(v[1], "z")));
    const tris: number[] = [];
    const triRe = /<(?:\w+:)?triangle\b([^>]*)\/?>/g;
    let t: RegExpExecArray | null;
    while ((t = triRe.exec(body))) tris.push(Number(attr(t[1], "v1")), Number(attr(t[1], "v2")), Number(attr(t[1], "v3")));
    const components: LiteObject["components"] = [];
    const compRe = /<(?:\w+:)?component\b([^>]*)\/?>/g;
    let c: RegExpExecArray | null;
    while ((c = compRe.exec(body))) {
      const objectId = attr(c[1], "objectid");
      if (!objectId) continue;
      components.push({ objectId, path: attr(c[1], "path") ?? path, transform: parseMatrix(attr(c[1], "transform")) });
    }
    objects.set(id, {
      name: unescape(attr(head, "name") ?? ""),
      vertices: Float32Array.from(verts),
      triangles: Uint32Array.from(tris),
      components,
    });
  }
  return { path, scale: UNIT_TO_MM[unit] ?? 1, unit, objects };
}

export function readThreeMfLite(buffer: ArrayBuffer): LiteResult {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buffer), { filter: (f) => /\.model$/i.test(f.name) });
  } catch {
    throw new Error("This file is not a readable 3MF package.");
  }
  const warnings: string[] = [];
  const models = new Map<string, LiteModel>();
  for (const [name, data] of Object.entries(files)) {
    const path = `/${name.replace(/^\/+/, "")}`;
    try {
      models.set(path.toLowerCase(), parseModel(strFromU8(data), path));
    } catch {
      warnings.push(`Could not read ${name}.`);
    }
  }
  const rootName = Object.keys(files).find((f) => /(^|\/)3D\/3dmodel\.model$/i.test(f));
  const root = rootName ? models.get(`/${rootName.replace(/^\/+/, "")}`.toLowerCase()) : [...models.values()][0];
  if (!root) throw new Error("This file does not contain a 3D model. Is it a 3MF?");

  const find = (path: string, id: string) => {
    const model = models.get(path.toLowerCase());
    const object = model?.objects.get(id);
    return model && object ? { model, object } : null;
  };

  const collect = (path: string, id: string, transform: Mat, out: number[], depth: number) => {
    if (depth > 16) {
      warnings.push("Stopped following a component chain that was too deep.");
      return;
    }
    const found = find(path, id);
    if (!found) {
      warnings.push(`Missing object ${id} in ${path}.`);
      return;
    }
    const { model, object } = found;
    const s = model.scale;
    const m = transform;
    const verts = object.vertices;
    const point = (i: number) => {
      const x = verts[i * 3] * s, y = verts[i * 3 + 1] * s, z = verts[i * 3 + 2] * s;
      return [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
    };
    const count = verts.length / 3;
    for (let t = 0; t + 2 < object.triangles.length; t += 3) {
      const a = object.triangles[t], b = object.triangles[t + 1], c = object.triangles[t + 2];
      if (a >= count || b >= count || c >= count) continue;
      out.push(...point(a), ...point(b), ...point(c));
    }
    for (const comp of object.components) collect(comp.path, comp.objectId, multiply(comp.transform, transform), out, depth + 1);
  };

  const xml = strFromU8(files[rootName ?? Object.keys(files)[0]]);
  const build = /<(?:\w+:)?build\b[^>]*>([\s\S]*?)<\/(?:\w+:)?build>/.exec(xml)?.[1] ?? "";
  const items: Array<{ id: string; transform: Mat }> = [];
  const itemRe = /<(?:\w+:)?item\b([^>]*)\/?>/g;
  let item: RegExpExecArray | null;
  while ((item = itemRe.exec(build))) {
    const id = attr(item[1], "objectid");
    if (id) items.push({ id, transform: parseMatrix(attr(item[1], "transform")) });
  }
  if (!items.length) {
    warnings.push("No build items found; reading every object instead.");
    for (const id of root.objects.keys()) items.push({ id, transform: IDENTITY });
  }
  const parts: LitePart[] = [];
  items.forEach((it, index) => {
    const out: number[] = [];
    collect(root.path, it.id, it.transform, out, 0);
    if (!out.length) return;
    const name = find(root.path, it.id)?.object.name || `object-${index + 1}`;
    parts.push({ name, triangles: Float32Array.from(out) });
  });
  if (!parts.length) throw new Error("No printable geometry was found in this 3MF.");
  return { parts, unit: root.unit, warnings };
}
