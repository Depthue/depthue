# depthue

Fix, change and check 3D models from a terminal or from an AI agent. It runs the same geometry engine as the [Depthue Studio](https://depthue.com/studio/) workspace, on your own computer.

- Reads STL, OBJ, 3MF, GLB and PLY. Writes the same five.
- Every command ends with a few short lines an agent can read without a picture: what the model is now and what changed.
- No account, no upload, no network call of any kind.

```
$ npx depthue repair broken.stl
ok repair: broken.stl -> broken-repaired.stl (1 KB)
model: 12 triangles, 80 x 40 x 30 mm (x -40..40, y -20..20, z 0..30), closed solid, 1 piece, volume 96,000 mm3, area 13,600 mm2
before: 10 triangles, 80 x 40 x 30 mm, open (4 open edges), 1 piece, no volume
changed: now a closed solid; triangles 10 to 12; Repaired: 1 hole filled.
```

## Install

You need Node.js 20 or newer. Nothing else: the package has no dependencies and no install script.

```
npx depthue --help
```

### As an MCP server

**Claude Code** (run it inside your project folder):

```
claude mcp add depthue -- npx -y depthue mcp
```

**Cursor** (`.cursor/mcp.json` in your project, or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "depthue": { "command": "npx", "args": ["-y", "depthue", "mcp", "--root", "/path/to/your/models"] }
  }
}
```

**Claude Desktop** (Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "depthue": { "command": "npx", "args": ["-y", "depthue", "mcp", "--root", "/path/to/your/models"] }
  }
}
```

Give `--root` the folder your models live in. The server works only inside it. When the app shares its own folders with the server (MCP roots), the server narrows to those, inside `--root`.

The server offers eight tools: `inspect`, `check`, `machines`, `repair`, `hollow`, `run`, `make` and `relief`. Every other command is a step inside `run`. The eight tools and the server's instructions come to about 1,150 tokens. `depthue mcp --tools all` offers one tool per command instead (20 tools, about 3,000 tokens).

## Commands

Settings work as flags (`--wall 2`) or as `key=value` (`wall=2`). Paths are relative to the folder you run in. A command that writes picks a name next to the input (`part.stl` to `part-hollow.stl`) unless you give `--out`; the extension picks the format.

| Command | What it does | Example |
|---|---|---|
| `inspect <model>` | Triangles, size, closed or not, pieces, volume, area. | `depthue inspect part.stl` |
| `check <model>` | The workspace's print checks: closed solid, fits the plate, thin walls, overhangs, loose pieces. `--machine <id>` takes the plate and the wall limit from the machine; or `--plate 256x256x256` and `--nozzle 0.4`. | `depthue check part.stl --machine bambu-a1-mini` |
| `machines [kind]` | The printers, lasers and CNC machines the Depthue workspace knows: build size and smallest feature from each maker's own page. `fdm`, `resin`, `laser` or `cnc` to narrow it. | `depthue machines resin` |
| `repair <model>` | Weld, turn flipped faces outward, fill holes, drop tiny loose shells. | `depthue repair broken.stl` |
| `hollow <model>` | Empty the inside and leave a wall. `--wall 2`, `--drain 4` holes of `--drain-size 3` mm. | `depthue hollow part.stl --wall 2 --drain 2` |
| `thicken <model> <mm>` | Grow the solid, or shrink it with a negative distance. | `depthue thicken part.stl 0.5` |
| `scale <model> <factor>` | Scale about the middle of the bottom, so it stays on the plate. `--x --y --z` for one axis. | `depthue scale part.stl 2` |
| `resize <model>` | Scale evenly to one size: `--x`, `--y`, `--z` or `--max` in mm. | `depthue resize part.stl --max 120` |
| `rotate <model>` | Turn by `--x --y --z` degrees about the centre; the lowest point stays where it was. | `depthue rotate part.stl --x 90` |
| `mirror <model> <axis>` | Mirror across x, y or z through the centre. | `depthue mirror part.stl x` |
| `center <model>` | Centre on X and Y at the origin. | `depthue center part.stl` |
| `drop <model>` | Move the lowest point to Z 0. | `depthue drop part.stl` |
| `cut <model> <axis> <at>` | Cut with a flat plane and keep one side. `at` is mm in the file's coordinates or a percent. `--keep above` or `below`. | `depthue cut part.stl z 50% --keep below` |
| `split <model> <parts>` | Equal slices along `--axis`, one file per part. | `depthue split part.stl 2 --axis x` |
| `simplify <model> <mm>` | Fewer triangles, the surface kept within the tolerance. | `depthue simplify scan.stl 0.05` |
| `keep-largest <model>` | Keep the biggest piece, drop loose debris. | `depthue keep-largest scan.stl` |
| `convert <model> --out <file>` | Write another format. | `depthue convert part.stl --out part.3mf` |
| `make <part>` | A ready-made part: vase, gear, keychain, qr, box, sign, ornament, gridfinity. Without `--out` it lists the part's settings. | `depthue make gear teeth=24 --out gear.stl` |
| `relief <png>` | A relief solid from a grey height map, white is high. `--width` mm, `--depth` mm above a `--base`, `--invert`. | `depthue relief height.png --width 100 --depth 3` |
| `run <model> "<steps>"` | Several steps in one call, all or nothing. | see below |
| `open <file>` | Prints the link that opens the Depthue workspace, to drop the file there. | `depthue open part.stl` |
| `mcp` | The MCP server over stdio. | `depthue mcp --root ~/models` |

Every command takes `--json` for the same facts as data, `--force` to replace an existing output, and `--timeout <seconds>`. `depthue help <command>` lists a command's settings with their limits.

What the commands print, on an 80 x 40 x 30 mm block:

```
$ depthue check broken-repaired.stl
ok check: broken-repaired.stl on a 256 x 256 x 256 mm plate, 0.4 mm nozzle (placed centred, standing on the plate)
model: 12 triangles, 80 x 40 x 30 mm (x -40..40, y -20..20, z 0..30), closed solid, 1 piece, volume 96,000 mm3, area 13,600 mm2
checks: closed solid yes; fits the plate yes; thinnest wall about 30 mm (needs 0.8); overhangs 0% of the surface; 1 piece
verdict: ready to print.

$ depthue hollow broken-repaired.stl --wall 2 --drain 2
ok hollow: broken-repaired.stl -> broken-repaired-hollow.stl (6.0 MB)
model: 126,372 triangles, 80 x 40 x 30 mm (x -40..40, y -20..20, z 0..30), closed solid, 1 piece, volume 24,874 mm3, area 24,851 mm2
before: 12 triangles, 80 x 40 x 30 mm, closed solid, 1 piece, volume 96,000 mm3
changed: triangles 12 to 126,372; volume 96,000 to 24,874 mm3 (-74%)

$ depthue split part.stl 2 --axis x
ok split: part.stl -> part-part-1.stl (1 KB), part-part-2.stl (1 KB)
part 1: 12 triangles, 40 x 40 x 30 mm, closed solid, 1 piece, volume 48,000 mm3
part 2: 12 triangles, 40 x 40 x 30 mm, closed solid, 1 piece, volume 48,000 mm3
whole: 12 triangles, 80 x 40 x 30 mm, closed solid, 1 piece, volume 96,000 mm3
notes: Volumes of the parts add up to 100% of the whole.
```

A failure is one line and changes nothing on disk:

```
$ depthue hollow broken.stl
error hollow: Hollow needs a closed solid, and this model is open (4 open edges, 0 shared by more than two faces). Run repair first. Nothing was written.
```

Exit codes: 0 done, 1 the input or a step failed, 2 the call itself was wrong (a setting, a path, a limit).

## run: a whole job in one call

```
$ depthue run broken.stl "repair | hollow wall=2 drain=4 | drop | check plate=256x256x256 | export broken.3mf"
ok run: broken.stl, 5 steps, wrote broken.3mf (986 KB)
1 repair: now a closed solid, triangles 10 to 12. Repaired: 1 hole filled.
2 hollow wall=2 drain=4: triangles 12 to 126,664, volume 96,000 to 24,846 mm3 (-74%).
3 drop: no change. Already on the plate.
4 check: closed solid yes; fits the plate yes; thinnest wall about 2 mm (needs 0.8); overhangs 11% of the surface; 1 piece; verdict: ready to print.
5 export broken.3mf: 986 KB.
model: 126,664 triangles, 80 x 40 x 30 mm (x -40..40, y -20..20, z 0..30), closed solid, 1 piece, volume 24,846 mm3, area 24,860 mm2
```

The syntax, all of it:

1. Steps are split by `|` and run in order on the model.
2. A step is a command name and its settings: `hollow wall=2 drain=4`.
3. Settings may also be plain values in the command's order: `scale 2`, `cut z 50%`, `mirror x`.
4. A value with spaces goes in double quotes: `export "my part.3mf"`.
5. Steps: repair, hollow, thicken, scale, resize, rotate, mirror, center, drop, cut, split, simplify, keep-largest, check, inspect, export.
6. `export <file>` writes the model as it is at that point. A run may export more than once.
7. `split 3 out=parts.stl` writes parts-1.stl to parts-3.stl and must be the last step.
8. A run that changes the model must write something.
9. If any step fails, nothing is written, and the answer names the step and why.
10. The answer has one line per step, then the model as it ended.

## Safety

An agent runs this with your files, so:

- It reads and writes only inside one folder: the one it was started in, or `--root`. Paths are resolved to their real location: `..` that climbs out, absolute paths elsewhere and symlinks that lead out are refused. Over MCP, the folders your app shares take the place of the start folder; with `--root` set, only shared folders inside that root are used.
- It never replaces an existing file unless you pass `--force`, never writes over its own input, never writes through a symlink, and lands all of a call's files together or none of them.
- Input is capped at 120 MB (the workspace's own limit) and 2,500,000 triangles. A 3MF is checked for what it unpacks to (1 GB at most) before it is opened. Each call runs in a worker thread with a time limit (120 seconds unless you pass `--timeout`); when the limit is hit, the work stops and nothing is written.
- No network call of any kind, no telemetry, no install script, no dependencies. The bundle imports no network or process module, and the tests run every command with sockets, DNS, HTTP and child processes trapped, inside the engine thread too.
- It refuses to treat the whole disk as its folder.

## Limits and what it does not do

Measured on an Apple M1 Pro with 32 GB, Node 24, spheres 100 mm across:

| Triangles | inspect | repair | hollow, 2 mm wall |
|---|---|---|---|
| 20,000 | 0.27 s, 139 MB | 0.42 s, 163 MB | 4.6 s, 702 MB |
| 100,352 | 0.45 s, 223 MB | 0.74 s, 298 MB | 5.1 s, 889 MB |
| 326,432 | 1.2 s, 440 MB | 2.1 s, 602 MB | 13.2 s, 1,055 MB |
| 996,872 | 3.0 s, 1,110 MB | 6.5 s, 1,258 MB | 11.1 s, 1,977 MB |

Hollowing and thickening rebuild the surface from a voxel grid, so their output has many more triangles than a simple input.

- OBJ and GLB are read as Y up, their usual habit, and turned to Z up; an OBJ written by this tool or the Depthue workspace says its unit and up axis in its header, and that is honoured. `--unit` and `--up` override.
- Not here: STEP or IGES files, slicing to G-code, automatic orientation (use `rotate`, then `drop`), photo to depth, and anything that needs a server.
- `check` places the model as a slicer would (centred, standing on the plate). On a filament printer whose maker states the nozzle, or with `--nozzle`, a wall is thin under two nozzle widths; on other machines under 0.8 mm, as in the workspace. Overhangs are faces pointing down steeper than 45 degrees, flagged above 30% of the surface.

## Source

The source is at [github.com/Depthue/depthue](https://github.com/Depthue/depthue). `src/` is the command line and the MCP server. `kernel/` is the Depthue Studio geometry engine, generated from Studio's own code; `kernel/SNAPSHOT.json` names the Studio commit and every file's checksum. Changes to `kernel/` are made in Studio and exported, so report them as issues. `npm install && npm test` there builds `dist/` and runs the checks; the build gives the same `dist/depthue.mjs` as the published package.

## Licence

Apache-2.0. See LICENSE and NOTICE. The bundled open source packages and fonts keep their own licences, listed with their texts in `dist/THIRD_PARTY_NOTICES.md`; the geometry kernel is [Manifold](https://github.com/elalish/manifold) (Apache-2.0).

Depthue is a brand of FunnelSlayer LLC. [depthue.com](https://depthue.com/)
