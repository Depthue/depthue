// GENERATED from Depthue Studio (src/lib/studio/fonts.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The bundled fonts for solid text, embossing and lettering. Every one is
 * under the SIL Open Font License 1.1 (notice next to each file under
 * public/fonts), so the glyph outlines can be extruded into products. Pure
 * data: the kernel worker, the inspector, the copilot and the public tools
 * read this list.
 */
export type StudioFont = {
  id: string;
  name: string;
  /** A few words on the look, for menus. */
  note: string;
  /** Site-relative URL of the TTF. */
  url: string;
  /** Capitals only: lower case letters render as capitals. */
  capitalsOnly?: boolean;
};

export const STUDIO_FONTS: readonly StudioFont[] = [
  { id: "anton", name: "Anton", note: "Condensed, bold", url: "/fonts/studio/Anton-Regular.ttf" },
  { id: "archivo-black", name: "Archivo Black", note: "Heavy sans", url: "/fonts/tools/archivo-black/ArchivoBlack-Regular.ttf" },
  { id: "bebas-neue", name: "Bebas Neue", note: "Tall capitals", url: "/fonts/tools/bebas-neue/BebasNeue-Regular.ttf", capitalsOnly: true },
  { id: "lilita-one", name: "Lilita One", note: "Rounded, friendly", url: "/fonts/studio/lilita-one/LilitaOne-Regular.ttf" },
  { id: "righteous", name: "Righteous", note: "Rounded display", url: "/fonts/studio/righteous/Righteous-Regular.ttf" },
  { id: "alfa-slab-one", name: "Alfa Slab One", note: "Heavy slab serif", url: "/fonts/studio/alfa-slab-one/AlfaSlabOne-Regular.ttf" },
  { id: "zilla-slab", name: "Zilla Slab Bold", note: "Slab serif", url: "/fonts/tools/zilla-slab/ZillaSlab-Bold.ttf" },
  { id: "cinzel-decorative", name: "Cinzel Decorative", note: "Roman capitals", url: "/fonts/studio/cinzel-decorative/CinzelDecorative-Bold.ttf" },
  { id: "lobster", name: "Lobster", note: "Bold script", url: "/fonts/studio/lobster/Lobster-Regular.ttf" },
  { id: "pacifico", name: "Pacifico", note: "Joined script", url: "/fonts/tools/pacifico/Pacifico-Regular.ttf" },
  { id: "bangers", name: "Bangers", note: "Comic capitals", url: "/fonts/studio/bangers/Bangers-Regular.ttf" },
  { id: "creepster", name: "Creepster", note: "Horror", url: "/fonts/studio/creepster/Creepster-Regular.ttf" },
  { id: "rye", name: "Rye", note: "Western", url: "/fonts/studio/rye/Rye-Regular.ttf" },
  { id: "black-ops-one", name: "Black Ops One", note: "Military stencil", url: "/fonts/studio/black-ops-one/BlackOpsOne-Regular.ttf" },
  { id: "stardos-stencil", name: "Stardos Stencil", note: "Stencil, bridged", url: "/fonts/studio/stardos-stencil/StardosStencil-Bold.ttf" },
  { id: "audiowide", name: "Audiowide", note: "Techno", url: "/fonts/studio/audiowide/Audiowide-Regular.ttf" },
  { id: "press-start-2p", name: "Press Start 2P", note: "Pixel", url: "/fonts/studio/press-start-2p/PressStart2P-Regular.ttf" },
];

export const DEFAULT_FONT = "anton";
export const FONT_IDS = STUDIO_FONTS.map((f) => f.id) as [string, ...string[]];
export const fontById = (id: string): StudioFont => STUDIO_FONTS.find((f) => f.id === id) ?? STUDIO_FONTS[0];
/** "Anton, Archivo Black, ..." for descriptions. */
export const fontNames = () => STUDIO_FONTS.map((f) => f.name).join(", ");
