/**
 * Swapped in for src/lib/cad-step.ts when the package is bundled (see
 * scripts/build.mjs). STEP and IGES are not part of this tool, so the
 * OpenCascade loader and the STEP writer stay out of the bundle.
 */
export type CadFormat = "step" | "iges";
export type CadPart = { name: string; triangles: Float32Array };
export type StepResult = { bytes: Uint8Array; faces: number; solids: number; surfaces: number; skipped: number };

const NOT_HERE = "STEP and IGES are not part of this tool. Use STL, OBJ, 3MF, GLB or PLY.";

export function cadFormat(name: string): CadFormat | null {
  void name;
  return null;
}

export async function readCad(name: string, buffer: ArrayBuffer, kind: CadFormat, fine = false): Promise<{ parts: CadPart[]; warnings: string[]; faces: Array<number | undefined> }> {
  void [name, buffer, kind, fine];
  throw new Error(NOT_HERE);
}

export function writeStep(parts: CadPart[], stem: string, date = new Date()): StepResult {
  void [parts, stem, date];
  throw new Error(NOT_HERE);
}
