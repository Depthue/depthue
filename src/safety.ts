/**
 * The folder fence. An agent runs this tool with a person's files, so every
 * path is resolved to its real location (symlinks followed) and must land
 * inside one of the allowed roots. Outputs never overwrite anything unless
 * told to, never replace the input, never write through a link, and land
 * all together or not at all.
 */
import { closeSync, fstatSync, linkSync, lstatSync, openSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { UsageError } from "./params";

export class Fence {
  readonly roots: string[];
  /** Where relative paths start: the folder the command was typed in, or the first root. */
  readonly base: string;

  constructor(roots: string[], base?: string) {
    if (!roots.length) throw new UsageError("No folder to work in.");
    this.roots = roots.map((root) => {
      let real: string;
      try {
        real = realpathSync(resolve(root));
      } catch {
        throw new UsageError(`The folder ${root} does not exist.`);
      }
      if (!statSync(real).isDirectory()) throw new UsageError(`${root} is not a folder.`);
      if (dirname(real) === real) throw new UsageError("Refusing to work on the whole disk. Start depthue inside a project folder, or pass --root <folder>.");
      return real;
    });
    this.base = base ? resolve(base) : this.roots[0];
  }

  /** True when `real` (an already resolved path) is inside a root. */
  inside(real: string): boolean {
    return this.roots.some((root) => {
      const rel = relative(root, real);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    });
  }

  /** A path as the person should read it: relative to the first root that holds it. */
  show(real: string): string {
    for (const root of this.roots) {
      const rel = relative(root, real);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.split(sep).join("/");
    }
    return real;
  }

  private outside(path: string) {
    return new UsageError(`${path} is outside the allowed folder (${this.roots.join(", ")}). Copy the file into it, or start depthue with --root.`);
  }

  /** An existing file to read, by its real path. */
  input(path: string): string {
    if (!path) throw new UsageError("No input file given.");
    const absolute = resolve(this.base, path);
    let real: string;
    try {
      real = realpathSync(absolute);
    } catch {
      if (!this.inside(absolute)) throw this.outside(path);
      throw new UsageError(`${path} does not exist.`);
    }
    if (!this.inside(real)) throw this.outside(path);
    const stat = statSync(real);
    if (stat.isDirectory()) throw new UsageError(`${path} is a folder, not a file.`);
    if (!stat.isFile()) throw new UsageError(`${path} is not a regular file.`);
    return real;
  }

  /**
   * A file to write. Its folder must exist inside a root. An existing file is
   * refused unless `force`; a link or a folder is always refused.
   */
  output(path: string, force: boolean, inputs: string[] = []): string {
    if (!path) throw new UsageError("No output file given.");
    const absolute = resolve(this.base, path);
    const name = basename(absolute);
    if (!name || name === "." || name === "..") throw new UsageError(`${path} is not a file name.`);
    let folder: string;
    try {
      folder = realpathSync(dirname(absolute));
    } catch {
      throw new UsageError(`The folder for ${path} does not exist.`);
    }
    if (!this.inside(folder)) throw this.outside(path);
    const target = join(folder, name);
    let existing: ReturnType<typeof lstatSync> | null = null;
    try {
      existing = lstatSync(target);
    } catch {
      existing = null;
    }
    if (existing) {
      if (existing.isSymbolicLink()) throw new UsageError(`${path} is a link. Write to a plain file name instead.`);
      if (existing.isDirectory()) throw new UsageError(`${path} is a folder.`);
      for (const input of inputs) {
        const stat = statSync(input);
        if (stat.ino === existing.ino && stat.dev === existing.dev) throw new UsageError(`${path} is the input file. Pick another output name; the input is never overwritten.`);
      }
      if (!force) throw new UsageError(`${path} already exists. Pass --force to replace it, or pick another name.`);
    }
    return target;
  }
}

/** Reads a whole file, refusing it above `cap` bytes before reading a byte of it. */
export function readCapped(real: string, cap: number, what: string): Uint8Array {
  const fd = openSync(real, "r");
  try {
    const size = fstatSync(fd).size;
    if (size === 0) throw new UsageError(`${what} is empty.`);
    if (size > cap) throw new UsageError(`${what} is ${mb(size)}, over the ${mb(cap)} limit.`);
    const out = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const n = readSync(fd, out, at, size - at, at);
      if (n <= 0) break;
      at += n;
    }
    return at === size ? out : out.subarray(0, at);
  } finally {
    closeSync(fd);
  }
}

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

export type PendingWrite = { target: string; bytes: Uint8Array };

/**
 * Writes every file or none. Each file goes to a fresh temporary name in its
 * own folder first (exclusive create, so nothing is followed or replaced).
 * Then each lands: a hard link that fails if the name was taken meanwhile,
 * or a rename when `force` was given. If one fails, the ones already landed
 * by this call are removed.
 */
export function commitWrites(writes: PendingWrite[], force: boolean): void {
  const temps: string[] = [];
  const landed: string[] = [];
  try {
    for (const w of writes) {
      const temp = join(dirname(w.target), `.${basename(w.target)}.${randomBytes(6).toString("hex")}.depthue-tmp`);
      const fd = openSync(temp, "wx", 0o644);
      temps.push(temp);
      try {
        let at = 0;
        while (at < w.bytes.length) at += writeSync(fd, w.bytes, at, w.bytes.length - at);
      } finally {
        closeSync(fd);
      }
    }
    writes.forEach((w, i) => {
      if (force) {
        let existing: ReturnType<typeof lstatSync> | null = null;
        try {
          existing = lstatSync(w.target);
        } catch {
          existing = null;
        }
        if (existing && (existing.isSymbolicLink() || existing.isDirectory())) throw new UsageError(`${w.target} became a link or a folder while writing.`);
        renameSync(temps[i], w.target);
      } else {
        try {
          linkSync(temps[i], w.target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new UsageError(`${basename(w.target)} appeared while writing. Nothing was written.`);
          throw error;
        }
        unlinkSync(temps[i]);
      }
      temps[i] = "";
      landed.push(w.target);
    });
  } catch (error) {
    if (!force) for (const path of landed) tryUnlink(path);
    throw error;
  } finally {
    for (const temp of temps) if (temp) tryUnlink(temp);
  }
}

function tryUnlink(path: string) {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/**
 * What a zip (a 3MF) says it unpacks to, from its central directory, without
 * unpacking it. Null when the bytes are not a readable zip.
 */
export function zipUnpackedSize(bytes: Uint8Array): { entries: number; bytes: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floor = Math.max(0, bytes.length - 22 - 65535);
  let end = -1;
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  let count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  // ZIP64: the real numbers are in the ZIP64 end record.
  if (count === 0xffff || offset === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || view.getUint32(locator, true) !== 0x07064b50) return null;
    const record = Number(view.getBigUint64(locator + 8, true));
    if (record + 56 > bytes.length || view.getUint32(record, true) !== 0x06064b50) return null;
    count = Number(view.getBigUint64(record + 32, true));
    offset = Number(view.getBigUint64(record + 48, true));
  }
  let total = 0;
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    let size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    if (size === 0xffffffff) {
      // ZIP64 extra field holds the 8-byte uncompressed size first.
      let e = at + 46 + nameLength;
      const stop = e + extraLength;
      size = Number.MAX_SAFE_INTEGER;
      while (e + 4 <= stop) {
        const id = view.getUint16(e, true);
        const length = view.getUint16(e + 2, true);
        if (id === 1 && length >= 8) {
          size = Number(view.getBigUint64(e + 4, true));
          break;
        }
        e += 4 + length;
      }
    }
    total += size;
    at += 46 + nameLength + extraLength + commentLength;
  }
  return { entries: count, bytes: total };
}
