// GENERATED from Depthue Studio (src/lib/studio/kernel/generators/gridfinity-spec.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * The Gridfinity numbers the generator builds to, with no geometry imports,
 * so pages that only plan a layout (/tools/gridfinity-layout-tool/) can share
 * them without loading the kernel. See gridfinity.ts for the sources.
 */

/** Grid pitch: baseplate cells and bin units, mm. */
export const GRID_MM = 42;
/** A bin is this much smaller than its grid, once across the whole bin, mm. */
export const GAP_MM = 0.5;
/** One height unit, mm, counted from the bottom of the feet. */
export const UNIT_HEIGHT = 7;
/** The stacking lip above the wall top, mm. */
export const LIP_HEIGHT = 4.4;
/** An open baseplate's height, mm. */
export const PLATE_HEIGHT = 5;
/** The generator's limits, as in its schema (src/lib/studio/generators.ts). */
export const MAX_UNITS = 10;
export const MIN_HEIGHT_UNITS = 2;
export const MAX_HEIGHT_UNITS = 20;
