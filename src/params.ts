/**
 * Settings from the command line (`--wall 2`), a run step (`wall=2`) or an
 * MCP call (`{ "wall": 2 }`) to checked values, with one sentence per
 * mistake. Limits come from spec.ts.
 */
import { AXIS_VALUES, type CommandSpec, type ParamSpec } from "./spec";

export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const fmt = (n: number) => Number(n.toFixed(6)).toString();

/** "drain-size", "drainSize" and "drain_size" are the same setting. */
export const canonical = (name: string) => name.replace(/^-+/, "").replace(/[_\s]+/g, "-").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

export function parseValue(command: string, spec: ParamSpec, raw: unknown): ParamValue {
  const where = `${command} ${spec.name}`;
  if (spec.type === "boolean") {
    if (typeof raw === "boolean") return raw;
    const s = String(raw).toLowerCase();
    if (["yes", "true", "1", "on", ""].includes(s)) return true;
    if (["no", "false", "0", "off"].includes(s)) return false;
    throw new UsageError(`${where} must be yes or no, not "${String(raw)}".`);
  }
  if (spec.type === "axis") {
    const s = String(raw).toLowerCase();
    if (!(AXIS_VALUES as readonly string[]).includes(s)) throw new UsageError(`${where} must be x, y or z, not "${String(raw)}".`);
    return s;
  }
  if (spec.type === "keep") {
    const s = String(raw).toLowerCase();
    if (s !== "above" && s !== "below") throw new UsageError(`${where} must be above or below, not "${String(raw)}".`);
    return s;
  }
  if (spec.type === "text") {
    const s = String(raw);
    if (!s.trim()) throw new UsageError(`${where} is empty.`);
    if (s.length > 200) throw new UsageError(`${where} is too long.`);
    return s;
  }
  if (spec.type === "length") {
    const s = String(raw).trim();
    const percent = /^(-?\d+(?:\.\d+)?)%$/.exec(s);
    if (percent) {
      const p = Number(percent[1]);
      if (!(p >= 0 && p <= 100)) throw new UsageError(`${where} must be between 0% and 100%.`);
      return `${p}%`;
    }
    const n = typeof raw === "number" ? raw : Number(s.replace(/mm$/i, ""));
    if (!Number.isFinite(n) || s === "") throw new UsageError(`${where} must be a number of mm or a percent like 50%, not "${String(raw)}".`);
    if (Math.abs(n) > 100000) throw new UsageError(`${where} is out of range.`);
    return n;
  }
  const n = typeof raw === "number" ? raw : Number(String(raw).trim().replace(/mm$/i, ""));
  if (!Number.isFinite(n) || (typeof raw === "string" && raw.trim() === "")) throw new UsageError(`${where} must be a number, not "${String(raw)}".`);
  if (spec.type === "integer" && !Number.isInteger(n)) throw new UsageError(`${where} must be a whole number.`);
  if (spec.min !== undefined && n < spec.min) throw new UsageError(`${where} must be at least ${fmt(spec.min)}.`);
  if (spec.max !== undefined && n > spec.max) throw new UsageError(`${where} must be at most ${fmt(spec.max)}.`);
  return n;
}

/**
 * Named and positional settings to values. Unknown names are refused with
 * the list of known ones, so an agent learns the right word in one round.
 */
export function parseParams(command: CommandSpec, named: Array<[string, unknown]>, positional: unknown[] = []): Params {
  const out: Params = {};
  const byName = new Map(command.params.map((p) => [p.name, p]));
  for (const [rawName, raw] of named) {
    const name = canonical(rawName);
    const spec = byName.get(name);
    if (!spec) {
      const known = command.params.map((p) => p.name).join(", ");
      throw new UsageError(known ? `${command.name} has no setting "${rawName}". Settings: ${known}.` : `${command.name} takes no settings.`);
    }
    if (name in out) throw new UsageError(`${command.name} ${name} is given twice.`);
    out[name] = parseValue(command.name, spec, raw);
  }
  const free = command.params.filter((p) => p.positional && !(p.name in out));
  if (positional.length > free.length) {
    const extra = positional.slice(free.length).map(String).join(" ");
    throw new UsageError(free.length || command.params.some((p) => p.positional) ? `${command.name} does not know what "${extra}" is. Name the setting, like ${command.params[0]?.name ?? "name"}=value.` : `${command.name} takes no settings, but got "${extra}".`);
  }
  positional.forEach((raw, i) => {
    out[free[i].name] = parseValue(command.name, free[i], raw);
  });
  for (const spec of command.params) if (!(spec.name in out) && spec.default !== undefined) out[spec.name] = spec.default;
  return out;
}

/** `key=value` words (from a run step or a make call) to pairs, and the rest as positionals. */
export function splitWords(words: string[]): { named: Array<[string, string]>; positional: string[] } {
  const named: Array<[string, string]> = [];
  const positional: string[] = [];
  for (const word of words) {
    const eq = word.indexOf("=");
    if (eq > 0) named.push([word.slice(0, eq), word.slice(eq + 1)]);
    else positional.push(word);
  }
  return { named, positional };
}

/** "256x256x256" or "256 x 256 x 256" to three positive numbers. */
export function parsePlate(text: string): [number, number, number] {
  const parts = text.toLowerCase().replace(/mm/g, "").split(/\s*[x*,]\s*/).map(Number);
  if (parts.length !== 3 || !parts.every((n) => Number.isFinite(n) && n >= 10 && n <= 5000))
    throw new UsageError(`plate must be width x depth x height in mm, each 10 to 5000, like 256x256x256. Got "${text}".`);
  return parts as [number, number, number];
}
