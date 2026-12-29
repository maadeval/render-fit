---
name: render-fit
description: Turn a SketchUp .skp into a walkable web space, or reopen a built render-fit space, using the render-fit CLI. Use when the person wants to convert a SketchUp model into a 3D page they can walk through, or serve a space that was already built.
---

# render-fit

Use the `render-fit` CLI. The person talks; you run the commands and report what they need to decide. Do not ask them to type commands.

If the person only wants to reopen a space that was already built, skip to step 8 with their folder as `<dir>`.

## Procedure

### 0. Check for a newer version (best effort)

Run `render-fit version --check` with a short timeout (about 3 seconds).

- If the command is not installed or fails to run, continue at step 1.
- If the JSON says `"update_available": true`, ask the person one question: whether to download the newer version (name both the installed and the latest version). If they say yes, run `render-fit update`, then read every refreshed `SKILL.md` path that `update` prints and follow that updated procedure before continuing at step 1. If `update` fails, tell them the installed version was left untouched and continue with it. If they say no, continue at step 1 and do not ask again in this run.
- If the JSON says `"update_available": false` or `{"unknown":true,"reason":"..."}`, or the check times out, continue at step 1 without asking.

### 1. Install the CLI when it is missing

If `render-fit` is not found, run the installer for this OS and tell the person you are installing it once (it can take a few minutes):

- macOS: `curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh`
- Windows (PowerShell): `irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex`
- Local checkout: run its `install.sh` (macOS) or `install.ps1` (Windows) instead of the remote line.

The installer puts Node and the app in `~/.local/render-fit` (macOS) or `%LOCALAPPDATA%\render-fit` (Windows), creates the `render-fit` launcher (`render-fit.cmd` on Windows) and runs `render-fit doctor --install`. Never use sudo or ask for admin rights. If `render-fit` is still not on `PATH`, call the launcher by its full path.

### 2. Check tools and install what is missing

Run `render-fit doctor --json`. All five checks must report `"ok": true`: `node`, `uv`, `python`, `blender` (5.3) and `web`.

If any is false, run `render-fit doctor --install` (it installs uv, portable Node, portable Blender 5.3, the Python environment and the web viewer into the user's own directories; it is safe to repeat), then run `render-fit doctor --json` again. If something still fails, stop and show the person which check failed and the reason; do not try to repair system-level failures.

### 3. Ask where to save the space

Ask the person where to save the space every time, even if the same `.skp` was converted before. Do not choose a default yourself. Use their answer as an absolute `<dir>` and create it if needed.

### 4. Draft the config

Pick `<name>` from the `.skp` file name when the person has no preference: lowercase, without the `.skp` extension, words joined with hyphens. Then run:

`render-fit draft <file.skp> <name> --out <dir>`

This writes `<dir>/<name>.json` and puts intermediates in `<dir>/.work/<name>/`. It never overwrites an existing `<dir>/<name>.json` unless given `--force`; ask the person before using `--force`. Tell them the config path.

### 5. Read the `look at` lines

Read every `[draft] look at ...` line in the output. Those are the things the geometry does not say. Fix in `<dir>/<name>.json` what you can verify, or ask the person one concise question about what matters most: place names or framing, sun azimuth, or doubtful doors and materials. Do not ask about guesses the person cannot know.

### 6. Quick build and review in the browser

Run:

`render-fit preview <dir>/<name>.json --out <dir>`

This runs the quick build (the same as `render-fit build <dir>/<name>.json --preview --out <dir>`) and serves it on `http://localhost:<port>`, opening the default browser. Give the person the printed URL. Ask one concise question about adjusting place names or framing, the sun, or the doubtful doors and materials from step 5. If they want changes, edit `<dir>/<name>.json`, run `render-fit preview <dir>/<name>.json --out <dir>` again, and repeat until they are happy. `preview` keeps running until interrupted; stop it before starting the full build.

### 7. Full quality build

Run:

`render-fit build <dir>/<name>.json --out <dir>`

Tell the person this is the long step: it can take 5–12 minutes and needs enough memory (large models need several GB). It publishes the final space into `<dir>/<name>/`. If it fails, the previously published space stays as it was and the full log is `<dir>/.work/<name>/blender.log`; show the last lines and that path.

### 8. Open the built space

Run:

`render-fit preview <dir>`

With a directory, `preview` serves every built space inside `<dir>` that has a `<dir>/<name>/space.json`. It serves on `http://localhost:<port>`, opens the browser, prints the URL and keeps running until interrupted. Report the printed URL to the person. No account, deploy or backend is involved.

## Folder layout

With `--out <dir>`, the person's folder holds `<dir>/<name>.json`, `<dir>/<name>/` and `<dir>/.work/<name>/`:

```
<dir>/
  <name>.json            # config to edit between previews: source, bounds, places, doors, lamps, sun, materials, bake
  <name>/                # published space: space.json, scene.glb, collision.glb, lightmap.webp, sunlight.webp, drawing.bin, probe-*
  .work/<name>/          # intermediates and blender.log
```

- `<dir>/<name>.json` is the config to edit between previews.
- `<dir>/<name>/` is the built space that `render-fit preview <dir>` serves.
- `<dir>/.work/<name>/` holds intermediates and `blender.log`.

Without `--out`, commands use the repository layout (`spaces/<name>.json`, `web/public/spaces/<name>/`, `work/<name>/`). For a person's own folder, always pass `--out <dir>`.

## What to tell the person

- After the draft: the config path and the `look at` items in plain words.
- At the preview: the localhost URL, plus one question about names or framing, the sun, or doubtful doors and materials.
- Before the full build: it can take 5–12 minutes and needs memory.
- After the full build: the final localhost URL; nothing is uploaded or published to the internet.
- At step 0, if a newer version exists: ask whether to download it.
