/**
 * The observation: what the model is now and what changed, in a few short
 * lines an agent can read without a picture. Same shape every time:
 *
 *   ok <command>: <input> -> <output> (<size>)
 *   model: <triangles>, <size> mm (<x, y, z ranges>), <closed or open>, <pieces>, <volume>, <area>
 *   before: <the same, shorter>          (when the command changes the model)
 *   changed: <what moved>; <the engine's own notes>
 *
 * A failure is one line: `error <command>: <why>. Nothing was written.`
 */
import type { CheckResult, Facts, JobResult } from "./engine";

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const num = (n: number) => `${Number(n.toFixed(2))}`;
const vol = (n: number) => (Math.abs(n) >= 100 ? int(n) : num(n));
const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
export const kb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const size = (f: Facts) => `${num(f.size[0])} x ${num(f.size[1])} x ${num(f.size[2])} mm`;
const ranges = (f: Facts) => `x ${num(f.min[0])}..${num(f.max[0])}, y ${num(f.min[1])}..${num(f.max[1])}, z ${num(f.min[2])}..${num(f.max[2])}`;

function state(f: Facts): string {
  if (f.closed) return "closed solid";
  const bits = [plural(f.openEdges, "open edge")];
  if (f.badEdges) bits.push(`${int(f.badEdges)} shared by 3+ faces`);
  if (f.flippedEdges) bits.push(`${int(f.flippedEdges)} flipped`);
  return `open (${bits.join(", ")})`;
}

/** The full line for the model as it is now. */
export function modelLine(f: Facts): string {
  return [
    plural(f.triangles, "triangle"),
    `${size(f)} (${ranges(f)})`,
    state(f),
    plural(f.pieces, "piece"),
    f.volume === null ? "no volume (open)" : `volume ${vol(f.volume)} mm3`,
    `area ${vol(f.area)} mm2`,
  ].join(", ");
}

/** A shorter line for the model before a change. */
export function shortLine(f: Facts): string {
  return [plural(f.triangles, "triangle"), size(f), state(f), plural(f.pieces, "piece"), f.volume === null ? "no volume" : `volume ${vol(f.volume)} mm3`].join(", ");
}

const sameSize = (a: Facts, b: Facts) => a.size.every((v, i) => Math.abs(v - b.size[i]) < 0.005);
const samePlace = (a: Facts, b: Facts) => a.min.every((v, i) => Math.abs(v - b.min[i]) < 0.005) && sameSize(a, b);

/** What moved between two states, in words. Empty when nothing did. */
export function diff(a: Facts, b: Facts): string[] {
  const out: string[] = [];
  if (a.closed !== b.closed) out.push(b.closed ? "now a closed solid" : "now open");
  else if (!b.closed && a.openEdges !== b.openEdges) out.push(`open edges ${int(a.openEdges)} to ${int(b.openEdges)}`);
  if (a.triangles !== b.triangles) out.push(`triangles ${int(a.triangles)} to ${int(b.triangles)}`);
  if (!sameSize(a, b)) out.push(`size ${size(a)} to ${size(b)}`);
  else if (!samePlace(a, b)) out.push(`moved to ${ranges(b)}`);
  if (a.pieces !== b.pieces) out.push(`pieces ${int(a.pieces)} to ${int(b.pieces)}`);
  if (a.volume !== null && b.volume !== null && Math.abs(a.volume - b.volume) > Math.max(0.01, Math.abs(a.volume) * 1e-4)) {
    const pct = a.volume ? Math.round((100 * (b.volume - a.volume)) / a.volume) : 0;
    out.push(`volume ${vol(a.volume)} to ${vol(b.volume)} mm3 (${pct > 0 ? "+" : ""}${pct}%)`);
  }
  return out;
}

export function checkLines(c: CheckResult): string[] {
  const wall = c.thinWall === null ? "thinnest wall not measured" : `thinnest wall about ${num(c.thinWall)} mm (needs ${num(c.minWall)})`;
  const lines = [`checks: closed solid ${c.closed ? "yes" : "no"}; fits the plate ${c.fits ? "yes" : "no"}; ${wall}; overhangs ${num(c.overhangPercent)}% of the surface; ${plural(c.pieces, "piece")}`];
  const errors = c.problems.filter((p) => p.level === "error").length;
  const warnings = c.problems.length - errors;
  if (!c.problems.length) lines.push("verdict: ready to print.");
  else lines.push(`verdict: ${[errors ? plural(errors, "problem") : "", warnings ? plural(warnings, "warning") : ""].filter(Boolean).join(", ")}. ${c.problems.map((p) => p.text).join(" ")}`);
  return lines;
}

const FEATURE_WORD = { fdm: "nozzle", resin: "pixel", laser: "spot", cnc: "bit" } as const;
export const featureText = (c: Pick<CheckResult, "kind" | "featureMm" | "featureFrom">) => `${num(c.featureMm)} mm ${FEATURE_WORD[c.kind]}${c.featureFrom === "typical" ? " (typical, not stated by the maker)" : ""}`;
export const plateText = (c: Pick<CheckResult, "plate" | "plateName" | "kind" | "featureMm" | "featureFrom">) => `${c.plateName ? `${c.plateName}, ` : ""}${num(c.plate[0])} x ${num(c.plate[1])} x ${num(c.plate[2])} mm plate, ${featureText(c)}`;

/** The hint for the next move, when there is an obvious one. */
export function nextHint(f: Facts): string | null {
  if (!f.closed) return "next: repair closes it; hollow, cut, split and thicken need a closed solid.";
  if (f.pieces > 1) return "next: keep-largest drops loose pieces, if they are debris.";
  return null;
}

export type Written = { path: string; bytes: number };

/** One command's observation. */
export function commandText(command: string, input: string | null, result: JobResult, written: Written[], changes: boolean): string {
  const steps = result.steps;
  const last = steps[steps.length - 1];
  const final = last ? last.after : result.start;
  const head = `ok ${command}: ${input ?? "new part"}${written.length ? ` -> ${written.map((w) => `${w.path} (${kb(w.bytes)})`).join(", ")}` : ""}`;
  const lines = [head];
  const main = steps.find((s) => s.name === command) ?? steps[0];
  if (main?.check) lines[0] += ` on ${main.check.plateName ? "" : "a "}${plateText(main.check)} (placed centred, standing on the plate)`;
  if (command === "split") {
    main.outputs.forEach((id, i) => {
      const output = result.outputs.find((o) => o.id === id);
      if (output) lines.push(`part ${i + 1}: ${shortLine(output.facts)}`);
    });
    lines.push(`whole: ${shortLine(result.start)}`);
  } else {
    lines.push(`model: ${modelLine(final)}`);
  }
  if (changes && main && command !== "split") {
    lines.push(`before: ${shortLine(main.before)}`);
    const moved = diff(main.before, main.after);
    const changed = [...moved, ...main.notes];
    lines.push(`changed: ${changed.length ? changed.join("; ") : "nothing"}`);
  } else if (main?.notes.length) {
    lines.push(`notes: ${main.notes.join(" ")}`);
  }
  if (main?.check) lines.push(...checkLines(main.check));
  const startNotes = result.startNotes.filter(Boolean);
  if (startNotes.length) lines.push(`read: ${startNotes.join(" ")}`);
  if (command === "inspect") {
    const hint = nextHint(final);
    if (hint) lines.push(hint);
  }
  return lines.join("\n");
}

/** A whole run's observation: one line per step, then the model as it ended. */
export function runText(input: string, result: JobResult, written: Written[]): string {
  const lines = [`ok run: ${input}, ${plural(result.steps.length, "step")}${written.length ? `, wrote ${written.map((w) => `${w.path} (${kb(w.bytes)})`).join(", ")}` : ", nothing written"}`];
  result.steps.forEach((s, i) => {
    let effect: string;
    const files = s.outputs.map((id) => written[result.outputs.findIndex((o) => o.id === id)]).filter(Boolean);
    if (s.check) effect = checkLines(s.check).join("; ").replace(/^checks: /, "");
    else if (s.name === "export") effect = files.map((w) => kb(w.bytes)).join(", ");
    else if (s.name === "split") effect = files.map((w) => `${w.path} (${kb(w.bytes)})`).join(", ");
    else if (s.name === "inspect") effect = shortLine(s.after);
    else {
      const moved = diff(s.before, s.after);
      effect = moved.length ? moved.join(", ") : "no change";
    }
    const notes = s.notes.length && s.name !== "export" ? ` ${s.notes.join(" ")}` : "";
    lines.push(`${i + 1} ${s.summary}: ${effect.replace(/\.$/, "")}.${notes}`);
  });
  const last = result.steps[result.steps.length - 1];
  lines.push(`model: ${modelLine(last ? last.after : result.start)}`);
  if (result.startNotes.length) lines.push(`read: ${result.startNotes.join(" ")}`);
  return lines.join("\n");
}

export function errorText(command: string, message: string, wroteNothing: boolean): string {
  const clean = message.trim().replace(/\s+/g, " ");
  const end = /[.!?]$/.test(clean) ? "" : ".";
  return `error ${command}: ${clean}${end}${wroteNothing ? " Nothing was written." : ""}`;
}
