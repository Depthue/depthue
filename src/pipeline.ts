/**
 * The run syntax, written for this tool:
 *
 *   repair | hollow wall=2 drain=4 | drop | check plate=256x256x256 | export part.3mf
 *
 * Steps are split by `|`. A step is a command name, then words: `key=value`
 * settings or plain values in the command's order (`scale 2`, `cut z 50%`).
 * A value with spaces goes in double quotes. `export <file>` writes the model
 * as it is at that point; a run may export more than once. `split` writes its
 * parts and must be the last step; `out=<file>` names them. Nothing is
 * written unless every step succeeds.
 */
import { UsageError } from "./params";

export type RawStep = { command: string; words: string[]; text: string };

function words(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match[1] !== undefined) {
      // key="a b" arrives as `key=` then the quoted part: join them.
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.endsWith("=") && text[match.index - 1] === "=") out[out.length - 1] = prev + match[1];
      else out.push(match[1]);
    } else out.push(match[2]);
  }
  return out;
}

export function parsePipeline(text: string): RawStep[] {
  if (typeof text !== "string" || !text.trim()) throw new UsageError('run needs steps, like "repair | hollow wall=2 | export part.stl".');
  if (text.length > 4000) throw new UsageError("The steps are too long. Use at most 4,000 characters.");
  const parts = text.split("|").map((s) => s.trim());
  if (parts.some((p) => !p)) throw new UsageError("A step is empty. Check for a doubled or trailing |.");
  if (parts.length > 40) throw new UsageError("A run may have at most 40 steps.");
  return parts.map((part) => {
    const [command, ...rest] = words(part);
    return { command: command.toLowerCase(), words: rest, text: part };
  });
}
