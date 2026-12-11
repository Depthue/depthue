// GENERATED from Depthue Studio (src/lib/dxf-write.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * DXF writer for 2D outlines: laser cutters, CNC routers and CAD.
 *
 * Writes AutoCAD R12 (AC1009) ASCII DXF, the dialect every importer reads
 * (LightBurn, Inkscape, Fusion, VCarve, AutoCAD, LibreCAD). Outlines become
 * POLYLINE entities, with optional bulge values for arcs; circles become CIRCLE.
 * `$INSUNITS` tells unit-aware importers whether the numbers are millimetres or
 * inches. Coordinates are written as given: DXF is y up, so flip SVG or canvas
 * coordinates (y down) before calling.
 */

export type DxfPath = {
  points: Array<[number, number]>;
  closed: boolean;
  layer?: string;
  /**
   * Optional bulge per vertex (tan of a quarter of the arc's included angle) for
   * the segment that starts at that vertex. 0 or missing is a straight line.
   */
  bulges?: number[];
};
export type DxfCircle = { cx: number; cy: number; r: number; layer?: string };
/** `color` is an AutoCAD Color Index (1 red, 2 yellow, 3 green, 4 cyan, 5 blue, 6 magenta, 7 white/black). */
export type DxfLayer = { name: string; color?: number };

const fmt = (n: number) => {
  if (!Number.isFinite(n)) return "0";
  const s = n.toFixed(6);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
};

/** A DXF-safe layer name: no characters AutoCAD rejects, never empty. */
export function dxfLayerName(name: string): string {
  return name.replace(/[<>/\\":;?*|=`,\s]+/g, "_").slice(0, 64) || "0";
}

export function writeDxf(input: { paths?: DxfPath[]; circles?: DxfCircle[]; layers?: DxfLayer[]; units: "mm" | "in" }): string {
  const paths = input.paths ?? [];
  const circles = input.circles ?? [];
  const out: string[] = [];
  const pair = (code: number, value: string | number) => out.push(String(code), typeof value === "number" ? fmt(value) : value);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const p of paths) for (const [x, y] of p.points) grow(x, y);
  for (const c of circles) {
    grow(c.cx - c.r, c.cy - c.r);
    grow(c.cx + c.r, c.cy + c.r);
  }
  if (minX === Infinity) minX = minY = maxX = maxY = 0;

  const layerNames = new Map<string, number>([["0", 7]]);
  for (const l of input.layers ?? []) layerNames.set(dxfLayerName(l.name), l.color ?? 7);
  for (const p of paths) if (p.layer && !layerNames.has(dxfLayerName(p.layer))) layerNames.set(dxfLayerName(p.layer), 7);
  for (const c of circles) if (c.layer && !layerNames.has(dxfLayerName(c.layer))) layerNames.set(dxfLayerName(c.layer), 7);

  // HEADER
  pair(0, "SECTION");
  pair(2, "HEADER");
  pair(9, "$ACADVER");
  pair(1, "AC1009");
  pair(9, "$INSUNITS");
  pair(70, input.units === "mm" ? "4" : "1");
  pair(9, "$MEASUREMENT");
  pair(70, input.units === "mm" ? "1" : "0");
  pair(9, "$EXTMIN");
  pair(10, minX);
  pair(20, minY);
  pair(30, 0);
  pair(9, "$EXTMAX");
  pair(10, maxX);
  pair(20, maxY);
  pair(30, 0);
  pair(0, "ENDSEC");

  // TABLES: one line type and the layers.
  pair(0, "SECTION");
  pair(2, "TABLES");
  pair(0, "TABLE");
  pair(2, "LTYPE");
  pair(70, "1");
  pair(0, "LTYPE");
  pair(2, "CONTINUOUS");
  pair(70, "0");
  pair(3, "Solid line");
  pair(72, "65");
  pair(73, "0");
  pair(40, "0.0");
  pair(0, "ENDTAB");
  pair(0, "TABLE");
  pair(2, "LAYER");
  pair(70, String(layerNames.size));
  for (const [name, color] of layerNames) {
    pair(0, "LAYER");
    pair(2, name);
    pair(70, "0");
    pair(62, String(Math.max(1, Math.min(255, Math.round(color)))));
    pair(6, "CONTINUOUS");
  }
  pair(0, "ENDTAB");
  pair(0, "ENDSEC");

  // ENTITIES
  pair(0, "SECTION");
  pair(2, "ENTITIES");
  for (const p of paths) {
    if (p.points.length < 2) continue;
    const layer = dxfLayerName(p.layer ?? "0");
    pair(0, "POLYLINE");
    pair(8, layer);
    pair(66, "1");
    pair(70, p.closed ? "1" : "0");
    pair(10, 0);
    pair(20, 0);
    pair(30, 0);
    p.points.forEach(([x, y], i) => {
      pair(0, "VERTEX");
      pair(8, layer);
      pair(10, x);
      pair(20, y);
      pair(30, 0);
      const bulge = p.bulges?.[i] ?? 0;
      if (bulge) pair(42, bulge);
    });
    pair(0, "SEQEND");
    pair(8, layer);
  }
  for (const c of circles) {
    pair(0, "CIRCLE");
    pair(8, dxfLayerName(c.layer ?? "0"));
    pair(10, c.cx);
    pair(20, c.cy);
    pair(30, 0);
    pair(40, c.r);
  }
  pair(0, "ENDSEC");
  pair(0, "EOF");
  return out.join("\n") + "\n";
}

/** Nearest AutoCAD Color Index (1 to 7, the colours every viewer shows the same) for an RGB hex colour. */
export function nearestAci(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 7;
  const n = parseInt(m[1], 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const palette: Array<[number, number[]]> = [
    [1, [255, 0, 0]],
    [2, [255, 255, 0]],
    [3, [0, 255, 0]],
    [4, [0, 255, 255]],
    [5, [0, 0, 255]],
    [6, [255, 0, 255]],
    [7, [0, 0, 0]],
    [8, [128, 128, 128]],
  ];
  let best = 7, dist = Infinity;
  for (const [aci, c] of palette) {
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (d < dist) {
      dist = d;
      best = aci;
    }
  }
  return best;
}
