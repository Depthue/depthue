// GENERATED from Depthue Studio (src/lib/studio/text.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
import * as opentype from "opentype.js";
import type { Recipe } from "./model";
import { DEFAULT_FONT, fontById } from "./fonts";

/** Where the lettering font is served from, relative to the site origin. */
export const FONT_URL = fontById(DEFAULT_FONT).url;

/** Reads the bytes of a font by its site-relative URL. */
export type FontLoader = (url: string) => Promise<ArrayBuffer>;

const faces = new Map<string, Promise<opentype.Font>>();
let loader: FontLoader = (url) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error("The font could not be loaded.");
    return r.arrayBuffer();
  });

/**
 * Replace how font bytes are read. Node tests read the file from disk,
 * because fetch of a site relative URL has no origin there. Call before the
 * first `font()`; a later call drops every cached face.
 */
export function setFontLoader(load: FontLoader) {
  loader = load;
  faces.clear();
}

/** A parsed bundled font by id (see fonts.ts), cached for the worker's life. */
export function fontFace(id: string = DEFAULT_FONT) {
  const def = fontById(id);
  let face = faces.get(def.id);
  if (!face) {
    face = loader(def.url)
      .then((buffer) => opentype.parse(buffer))
      .catch((error) => {
        faces.delete(def.id);
        throw error;
      });
    faces.set(def.id, face);
  }
  return face;
}

/** The lettering font (reliefs always use the default face). */
export async function font(load?: FontLoader) {
  if (load) setFontLoader(load);
  return fontFace(DEFAULT_FONT);
}

type Canvas2d = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A square 2D canvas on the main thread or in a worker (OffscreenCanvas). */
function squareCanvas(size: number): Canvas2d {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    return canvas.getContext("2d", { willReadFrequently: true })!;
  }
  if (typeof OffscreenCanvas === "undefined")
    throw new Error("Lettering needs a canvas, which this environment does not have.");
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Lettering needs a 2D canvas, which this environment does not have.");
  return ctx;
}

/** Bundled, licensed font paths. The baked field is saved with the revision. */
export async function addLettering(
  field: Float32Array,
  size: number,
  recipe: Recipe,
) {
  if (!recipe.topText && !recipe.bottomText) return field;
  const face = await font();
  const ctx = squareCanvas(size);
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, size, size);
  const px = (recipe.textSize / recipe.widthMm) * size;
  const radius = (recipe.textRadius * size) / 2;
  const draw = (text: string, bottom: boolean) => {
    for (const character of text) {
      if (face.charToGlyph(character).index === 0)
        throw new Error(
          `The included font cannot render "${character}". Choose supported lettering before saving or exporting.`,
        );
    }
    const glyphs = face.stringToGlyphs(text);
    const advance = (g: opentype.Glyph) =>
      ((g.advanceWidth || face.unitsPerEm / 2) / face.unitsPerEm) * px;
    const total = glyphs.reduce((sum, g) => sum + advance(g), 0);
    if (
      total > (recipe.shape === "coin" ? Math.PI * radius * 0.9 : size * 0.88)
    )
      throw new Error(
        "The lettering does not fit. Shorten the text or reduce its size.",
      );
    let cursor = -total / 2;
    for (const glyph of glyphs) {
      const width = advance(glyph),
        mid = cursor + width / 2;
      ctx.save();
      if (recipe.shape === "coin") {
        const angle = mid / radius;
        ctx.translate(
          size / 2 + Math.sin(angle) * radius,
          size / 2 + (bottom ? 1 : -1) * Math.cos(angle) * radius,
        );
        ctx.rotate(bottom ? -angle : angle);
      } else {
        ctx.translate(size / 2 + mid, bottom ? size * 0.91 : size * 0.13);
        // The field spans the plaque's width across and its height down, so one
        // millimetre is taller than it is wide on a tall plaque. Undo that here,
        // or the letters print stretched by the plaque's proportions.
        ctx.scale(1, recipe.widthMm / recipe.heightMm);
      }
      const path = glyph.getPath(-width / 2, bottom ? 0 : px * 0.5, px);
      path.fill = "white";
      path.draw(ctx as CanvasRenderingContext2D);
      ctx.restore();
      cursor += width;
    }
  };
  draw(recipe.topText, false);
  draw(recipe.bottomText, true);
  const pixels = ctx.getImageData(0, 0, size, size).data;
  const out = Float32Array.from(field);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.max(out[i], (pixels[i * 4] / 255) * recipe.textHeight);
  return out;
}
