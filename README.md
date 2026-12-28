# render-fit

Turns a SketchUp file into a web page where a character walks inside the space, with light baked in Blender.

```
.skp ──openskp──▶ Blender (Cycles) ──▶ web/public/spaces/<name> ──▶ Three.js page
     geometry,      cleanup, materials,   compressed GLB,           character, camera,
     materials      light bake            lightmap, reflections     collisions
```

## Setup

Needs Node, [uv](https://docs.astral.sh/uv/) and Blender 5.3. SketchUp is not needed; files must be SketchUp 2021 or later.

```bash
npm install
uv venv --python 3.13 && uv pip install -r requirements.txt
```

Blender is expected at `/Applications/Blender.app`. Set `BLENDER=/path/to/blender` if it is elsewhere.

## Use

```bash
npm run space -- spaces/mediterraneo.json            # full quality, about 5 minutes on an M4 Pro
npm run space -- spaces/mediterraneo.json --preview  # quick and rough, to adjust the config
npm run space -- spaces/equipamiento.json         # loose furniture on open ground, about 3 minutes
npm run dev                                        # open the URL it prints
npm run build                                      # static site in web/dist
```

Configs in `spaces/`: `mediterraneo.json` shows everything in `input/escritorio.skp`; `escritorio.json` only its office; `equipamiento.json` shows `input/equipamiento.skp`, loose furniture on open ground with no walls or doors; `matcha.json` shows `input/matcha.skp`, a house of 308 MB taken apart by storeys.

`.skp` files go in `input/`, which git ignores. The generated spaces are committed, so the page runs without rebuilding. The page opens the first of `web/public/spaces/index.json`; `?space=<name>` or the selector opens another.

| Control | Keyboard and mouse | Touch |
| --- | --- | --- |
| Walk | `WASD` or arrows | Left stick |
| Run | `Shift` | Stick pushed to the edge |
| Look | Drag | Drag |
| Zoom | Wheel | Pinch |
| First person | Button | Button |
| Jump to a place, see it from above | Buttons at the top | Buttons at the top |

Doors open when the character comes near.

## Add a space

1. List what the file contains: `.venv/bin/python -I scripts/inspect_skp.py input/<file>.skp`
2. Copy the closest of `spaces/*.json` and edit it. Coordinates are SketchUp's, in metres, Z up.
3. Run `npm run space` with the new file. It is published in `web/public/spaces/<config name>`, next to the others.

| Field | Meaning |
| --- | --- |
| `source`, `title` | The `.skp` and the page title |
| `bounds` | Box with the 3D part: it is lit and walked into. The rest is dropped, or drawn flat with `drawings` |
| `drawings` | `true` to show the lines and flat faces outside `bounds`, such as CAD plans |
| `spawn` | Where the character starts and looks. Must be in open air: visible faces are found from here |
| `stage` | Floor disc around the space. The character stays within 0.6 of `radius` from `center`, so `radius` must reach the farthest place with room to spare. `baked_radius` is how much of the disc is baked; beyond it the rim light repeats |
| `places` | Buttons to jump to: `position` and `look` to stand there, `target` and `distance` to see it from above. The page opens on the first one |
| `doors` | SketchUp names of a `door`, its moving `leaf` and its `handle`. The hinge goes on the side away from the handle |
| `lamps` | Extra warm lights for rooms the sun does not reach: `position`, `power`, `color` |
| `character_height` | Metres |
| `sun`, `sky` | Direction in degrees, strength and linear colours |
| `bake` | Lightmap size in pixels, samples, and `probes`, the points reflections are captured from; each face uses the nearest |
| `references` | Views to render in Cycles, to compare with the page |
| `materials` | Rules by SketchUp material name, with wildcards: `color`, `roughness`, `metallic`, `bump`, `glass` |

In a pattern, write a literal `[` as `[[]`.

## Heavy models

Nothing to configure: each step has a budget, and a model under it comes out exact.

| Budget | Over it |
| --- | --- |
| 900,000 placed triangles (`TRIANGLES` in `scripts/skp_export.py`) | Dense components are simplified with the smallest error that fits; the log prints it |
| 400 triangles per m², or parts made mostly of strips under 3 cm or of soft bends (`DENSE`, `STRIP`), in models over the first budget | The part gets its light per vertex instead of from the lightmap |
| 0.3 m between vertices, 25 cm² per triangle (`REACH`, `PATCH` in `blender/build.py`), only in those parts | Triangles are split; smaller values sharpen shadows and make the file larger |
| 700 MB of textures on the graphics card (`MEMORY` in `scripts/texture_maps.py`) | Textures are reduced to the same pixels per metre |

`matcha`, a 308 MB file with 6.9 million placed triangles, takes about 12 minutes at full quality on an M4 Pro, 8 GB of memory, and publishes 59 MB.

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
