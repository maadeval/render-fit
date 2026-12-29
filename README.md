# render-fit

<p align="center">
  <a href="https://render-fit.madeval.dev">
    <img src="docs/media/banner.png" alt="render-fit — Turn any SketchUp .skp file into a walkable Three.js web space with light baked in Blender Cycles" width="100%" />
  </a>
</p>

<p align="center">
  <strong>Turn a SketchUp <code>.skp</code> file into a web page where a character walks inside the space, with global illumination baked in Blender Cycles.</strong><br />
  100% local on macOS &amp; Windows · No SketchUp app required · No accounts or cloud uploads
</p>

<p align="center">
  <a href="https://render-fit.madeval.dev"><strong>🌐 Live Landing &amp; Interactive 3D Demo</strong></a> ·
  <a href="#share-with-an-agent"><strong>Install in Your Agent</strong></a> ·
  <a href="#setup"><strong>Manual CLI Setup</strong></a> ·
  <a href="#add-a-space"><strong>Auto-Draft Config</strong></a> ·
  <a href="#heavy-models"><strong>Heavy Models</strong></a> ·
  <a href="LICENSE"><strong>MIT License</strong></a>
</p>

---

## Walkthrough Preview

<p align="center">
  <img src="docs/media/walkthrough.gif" alt="Animated walkthrough of Atelier Solar: aerial orbit with flat CAD floor plans, walking through an auto-opening hinged oak door into a Cycles-lit studio" width="760" />
</p>

<p align="center">
  <sub>
    <strong>Real output from the pipeline</strong> (<em>Atelier Solar</em>, 0.90 MB total) —
    <a href="https://render-fit.madeval.dev/#demo">walk it live in your browser</a> or
    <a href="docs/media/walkthrough.mp4">download the full-res MP4 video</a>.
  </sub>
</p>

## How It Works

<p align="center">
  <img src="docs/media/pipeline.png" alt="Three-stage pipeline: 01 openskp + draft reads .skp geometry, 02 Blender 5.3 Cycles validates and bakes WebP lightmaps and HDR probes, 03 Three.js + BVH serves a local walkable space" width="100%" />
</p>

```
.skp ──openskp──▶ Blender (Cycles) ──▶ web/public/spaces/<name> ──▶ Three.js page
     geometry,      cleanup, materials,   compressed GLB,           character, camera,
     materials      light bake            lightmap, reflections     collisions
```

<p align="center">
  <img src="docs/media/views-grid.png" alt="Four views of a baked space: aerial orbit with flat CAD plans, automatic hinged doorway, Cycles lightmap with skylight louver shadows, and first-person gallery with HDR probes" width="100%" />
</p>

---

## Share with an agent

The easiest way to run `render-fit` — especially for architects and designers who do not want to memorize terminal flags — is through a coding agent. You install it once, type `/render-fit` (or just ask in plain language), and answer simple questions while the agent handles Blender, Python, and `localhost`.

### Supported agents at a glance

| Agent | One-time setup | Invoke |
| --- | --- | --- |
| **Claude Code** | Plugin commands below (or OS installer for bare `/render-fit`) | `/render-fit` or `/render-fit:render-fit` |
| **Codex CLI** | macOS / Windows installer below | `$render-fit` (or `/skills`) |
| **opencode** | macOS / Windows installer below | `/render-fit` |
| **Pi** | macOS / Windows installer below | `/render-fit` |
| **Gemini CLI** | macOS / Windows installer below | `/render-fit` |

> **Zero-terminal option:** Paste this single sentence directly into your coding agent chat and let the agent install everything for you:
>
> `Install render-fit from https://github.com/maadeval/render-fit (using install.sh on macOS or install.ps1 on Windows) and help me turn a SketchUp .skp file into a walkable web page.`

### Direct install

In **Claude Code**, add the plugin marketplace and install the plugin:

```
/plugin marketplace add maadeval/render-fit
/plugin install render-fit@render-fit-marketplace
```

The plugin exposes `/render-fit:render-fit` and the `render-fit` skill. For **opencode**, **Codex CLI**, **Pi**, **Gemini CLI** and any other agent with a shell, install the CLI once — it puts the skill where the agent reads it and registers `/render-fit` where the agent supports custom commands (Codex CLI uses `$render-fit` or `/skills`):

```bash
curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh          # macOS
```

```powershell
irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex                # Windows
```

*(Everything installs inside your user folder — `~/.local/render-fit` on macOS, `%LOCALAPPDATA%\render-fit` on Windows — without `sudo` or administrator privileges, including portable Node, `uv`, Python 3.13 and Blender 5.3 if missing.)*

Running the installer once also registers the bare `/render-fit` personal skill and command in Claude Code. Then in the agent, type `/render-fit` (or just ask to turn a `.skp` into a walkable space); the person talks and does not type CLI commands.

### What the agent conversation does (`skill/SKILL.md`)

1. `render-fit version --check` (best effort, short timeout). When a newer version exists the agent asks whether to download it; on yes it runs `render-fit update`, re-reads the refreshed `SKILL.md` paths that `update` prints and continues. On no it keeps the installed version and does not ask again in that run; on unknown or offline it continues.
2. If the CLI is not installed, the agent runs the installer for the OS. Then `render-fit doctor --json`, and `render-fit doctor --install` if something is missing.
3. The agent asks where to save the space on every conversion and calls it `<dir>`.
4. `render-fit draft <file.skp> <name> --out <dir>` writes `<dir>/<name>.json` and prints the `[draft] look at ...` lines.
5. `render-fit preview <dir>/<name>.json --out <dir>` runs a quick build, serves it on localhost and opens the browser. The agent asks one question about place names or framing, the sun, or doubtful doors and materials; edits go in `<dir>/<name>.json` and the preview repeats.
6. `render-fit build <dir>/<name>.json --out <dir>` builds at full quality; it can take 5–12 minutes and needs memory.
7. `render-fit preview <dir>` serves the built space(s) and opens the browser on localhost. The agent reports the URL.

With `--out <dir>`, the chosen folder holds `<dir>/<name>.json`, `<dir>/<name>/` and `<dir>/.work/<name>/`:

```
<dir>/
  <name>.json            # config: source, bounds, places, doors, lamps, sun, materials, bake
  <name>/                # published space: space.json, scene.json, scene.glb, collision.glb, lightmap.webp, sunlight.webp, drawing.bin, probe-*
  .work/<name>/          # intermediates and blender.log
```

`render-fit update` downloads the release tarball from the repo, checks its sha256 and swaps versions atomically; a failed update leaves the installed version untouched, and a successful one refreshes the skill and command copies and reuses tools whose pinned version did not change.

---

## Setup

For contributors or direct CLI usage from a local checkout — needs Node, [uv](https://docs.astral.sh/uv/) and Blender 5.3. SketchUp is not needed; files must be SketchUp 2021 or later.

```bash
npm install
uv venv --python 3.13 && uv pip install -r requirements.txt
```

Blender is expected at `/Applications/Blender.app` on macOS (or discovered from `PATH` / portable tools). Set `BLENDER=/path/to/blender` if it is elsewhere.

## Use

```bash
npm run draft -- input/house.skp                  # writes spaces/house.json and prints what to look at
npm run space -- spaces/house.json --preview      # quick and rough, to adjust the config
npm run space -- spaces/house.json                # full quality
npm run dev                                       # open the URL it prints
npm run build                                     # static site in web/dist
```

`.skp` files go in `input/`, which git ignores. Generated spaces can live in `<dir>` via `--out <dir>` or in `web/public/spaces/<name>` inside a checkout. The page opens the first entry of `web/public/spaces/index.json`; `?space=<name>` or the selector opens another.

| Control | Keyboard and mouse | Touch |
| --- | --- | --- |
| Walk | `WASD` or arrows | Left stick |
| Run | `Shift` | Stick pushed to the edge |
| Look | Drag | Drag |
| Zoom | Wheel | Pinch |
| First person | Button | Button |
| Jump to a place, see it from above | Buttons at the top | Buttons at the top |

Doors open automatically when the character comes near.

---

## Add a space

1. `npm run draft -- input/<file>.skp [name]` writes `spaces/<name>.json`, by default with the name of the file. It builds as it is. It never overwrites a config unless given `--force`.
2. Read the lines that start with `look at`: they are what the geometry does not say.
3. Build with `--preview`, open the page, edit the config and repeat. Coordinates are SketchUp's, in metres, Z up. `.venv/bin/python -I scripts/inspect_skp.py input/<file>.skp` lists what the file contains.
4. Build without `--preview`. The space is published in `web/public/spaces/<name>`, next to the others.

### What `draft` works out automatically, and what to review

| Drafted | From | Review |
| --- | --- | --- |
| `bounds` | Whatever stands up; small things far from the rest are left out | That nothing is missing |
| `places` | One per closed room of 3 m² or more on each floor, one in front of each loose piece, at most 12 | Names, which are guessed from the objects in the room or just numbered, and framing |
| `doors` | A thin upright panel with a handle, in a part the size of a door | Doors drawn without a handle stay closed |
| `lamps` | One in the middle of each room with a ceiling | Position and power |
| `sun` | The most open side | Azimuth: the model does not say where north is |
| `materials` | Words in their names, in Spanish, English or Portuguese | Glass, metals and anything that looks wrong |

Before baking, `npm run space` checks the config against the geometry and stops if the spawn or a place is inside something solid or closed off from the spawn, has no floor or is out of reach.

### Space config reference

| Field | Meaning |
| --- | --- |
| `source`, `title` | The `.skp` and the page title |
| `bounds` | Box with the 3D part: it is lit and walked into. The rest is dropped, or drawn flat with `drawings` |
| `drawings` | `true` to show the lines and flat faces outside `bounds`, such as CAD plans |
| `spawn` | Where the character starts and looks. Must be in open air: visible faces are found from here |
| `stage` | Floor disc around the space. The character stays within 0.6 of `radius` from `center`, so `radius` must reach the farthest place with room to spare. `baked_radius` is how much of the disc is baked; beyond it the rim light repeats |
| `places` | Buttons to jump to: `position` and `look` to stand there, `target` and `distance` to see it from above. The page opens on the first one |
| `doors` | SketchUp names of a `door`, its moving `leaf` (one name, or a list of the parts that make it) and its `handle`. The hinge goes on the side away from the handle |
| `lamps` | Extra warm lights for rooms the sun does not reach: `position`, `power`, `color` |
| `character_height` | Metres |
| `sun`, `sky` | Direction in degrees, strength and linear colours |
| `bake` | Lightmap size in pixels, samples, and `probes`, the points reflections are captured from; each face uses the nearest |
| `references` | Views to render in Cycles, to compare with the page |
| `materials` | Rules by SketchUp material name, with wildcards: `color`, `roughness`, `metallic`, `bump`, `glass` |

In a pattern, write a literal `[` as `[[]`.

---

## Heavy models

Nothing to configure: each step has a budget, and a model under it comes out exact.

| Budget | Over it |
| --- | --- |
| 900,000 placed triangles (`TRIANGLES` in `scripts/skp_export.py`) | Dense components are simplified with the smallest error that fits; the log prints it |
| 400 triangles per m², or parts made mostly of strips under 3 cm or of soft bends (`DENSE`, `STRIP`), in models over the first budget | The part gets its light per vertex instead of from the lightmap |
| 0.3 m between vertices, 25 cm² per triangle (`REACH`, `PATCH` in `blender/build.py`), only in those parts | Triangles are split; smaller values sharpen shadows and make the file larger |
| 700 MB of textures on the graphics card (`MEMORY` in `scripts/texture_maps.py`) | Textures are reduced to the same pixels per metre |
| 30 MB for `scene.glb` (`BUDGET` in `scripts/pack_web.mjs`) | Normals and texture coordinates get fewer bits, then textures shrink down to 1000 px per metre; if it still does not fit, the build ends with a warning |

For reference, on an M4 Pro at full quality: a small flat takes 5 minutes and publishes 4 MB; a 308 MB file with 6.9 million placed triangles takes 12 minutes, 8 GB of memory, and its `scene.glb` stays at about 40 MB, over the budget.

---

## Check

- `work/<name>/reference-*.png` are Cycles renders of the views in `references`, to compare the page against.
- `scripts/check_walk.js`, pasted in the browser console, walks in 16 directions from every place and through every door. `crossed` must be 0 and every door must read `through`.
- If a build fails, the published space stays as it was and the full log is `work/<name>/blender.log`.

## Limits

- The light is fixed: moving furniture or the sun means baking again.
- Surfaces pressed against others, such as the edge of a closed door, get an estimated light instead of a baked one.
- Doors keep the light of when they are closed.
- What SketchUp hides (tags and entities) is not exported.
- The character is the Xbot mannequin from the three.js examples (Mixamo). Check its terms before publishing.
- [Sculta](https://github.com/wrong-nebula/sculta) is installed to inspect meshes (`npx sculta inspect --yup web/public/spaces/<name>/collision.glb`). It is not a Blender bridge and cannot read `.skp` or bake light, so Blender runs headless from a script.

---

## Landing

The public bilingual (`ES / EN`) landing page — live at **[render-fit.madeval.dev](https://render-fit.madeval.dev)** — lives in `landing/`, separate from `web/` (and excluded from CLI release tarballs):

```bash
npm run landing:dev       # local Vite dev server for landing/
npm run landing:build     # static production bundle in landing/dist
npm run landing:preview   # serve landing/dist locally
```

To regenerate the Cycles pixel-art stickers or the embedded `Atelier Solar` 3D demo space after changing `landing/scripts/`:

```bash
.venv/bin/python -I landing/scripts/make_stickers.py
.venv/bin/python -I landing/scripts/generate_assets.py
```

## License

[MIT](LICENSE) © Mateo Álvarez (`maadeval`).

- Self-hosted **Geist Pixel**, **Geist Sans** and **Geist Mono** fonts in `landing/public/fonts/` are licensed under the [SIL Open Font License 1.1](landing/public/fonts/LICENSE.txt).
- Demo walker mesh (`walker.glb`) uses the Xbot mannequin from the Three.js / Mixamo examples; review Mixamo terms before commercial redistribution of that character asset.
