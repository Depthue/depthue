// GENERATED from Depthue Studio (src/lib/studio/kernel/manifold.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * Loads the Manifold geometry kernel (manifold-3d, Apache-2.0).
 *
 * In the browser the Emscripten loader and the wasm are served from
 * /wasm/ (copied by `npm run wasm:sync`), so the bundler never sees the
 * loader's Node-only branches. In Node (tests, scripts) the package is
 * imported directly. Either way `manifold()` resolves once per thread to a
 * ready module with `setup()` already called.
 */
import type { ManifoldToplevel } from "manifold-3d/manifold";

export type { ManifoldToplevel };
export type ManifoldModule = ManifoldToplevel;
export type ManifoldClass = ManifoldToplevel["Manifold"];
export type ManifoldSolid = InstanceType<ManifoldClass>;
export type ManifoldMesh = InstanceType<ManifoldToplevel["Mesh"]>;
export type CrossSectionClass = ManifoldToplevel["CrossSection"];

export const MANIFOLD_PUBLIC_PATH = "/wasm/manifold.js";

let loading: Promise<ManifoldModule> | null = null;

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined" && typeof self === "undefined";

export function manifold(): Promise<ManifoldModule> {
  loading ??= (async () => {
    type Factory = (options?: Record<string, unknown>) => Promise<ManifoldModule>;
    let factory: Factory;
    if (isNode) {
      factory = (await import("manifold-3d")).default as unknown as Factory;
    } else {
      const url = MANIFOLD_PUBLIC_PATH;
      // Served as a static file. The comments keep Turbopack and webpack from trying to bundle it.
      const loaded = (await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ url)) as { default: Factory };
      factory = loaded.default;
    }
    const ready = await factory();
    ready.setup();
    return ready;
  })().catch((error) => {
    loading = null;
    throw error instanceof Error ? error : new Error("The geometry engine could not be loaded. Reload the page.");
  });
  return loading;
}

export const MANIFOLD_VERSION = "3.5.4";
