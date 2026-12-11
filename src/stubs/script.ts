/**
 * Swapped in for src/lib/studio/kernel/script.ts when the package is bundled
 * (see scripts/build.mjs). The workspace's scripted parts run code a person
 * typed; this tool never makes a scripted part, so that runner stays out.
 */
import type { ManifoldModule, ManifoldSolid } from "@/lib/studio/kernel/manifold";

export type ScriptRun = { ok: true; solid: ManifoldSolid; status: string; ms: number; created: number } | { ok: false; message: string };

export function runScript(m: ManifoldModule, code: string, params: Record<string, number>): ScriptRun {
  void m;
  void code;
  void params;
  return { ok: false, message: "Scripted parts are not part of this tool." };
}
