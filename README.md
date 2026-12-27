# render-fit

Turns a SketchUp file into a web page where a character walks inside the space, with light baked in Blender.

```
.skp ──openskp──▶ Blender (Cycles) ──▶ web/public/space ──▶ Three.js page
     geometry,      cleanup, materials,   GLB, lightmap,      character, camera,
     materials      light bake            reflections         collisions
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
npm run space -- spaces/mediterraneo.json            # full quality, about 7 minutes on an M4 Pro
npm run space -- spaces/mediterraneo.json --preview  # quick and rough, to adjust the config
npm run space -- spaces/equipamiento.json         # loose furniture on open ground, about 4 minutes
npm run dev                                        # open the URL it prints
npm run build                                      # static site in web/dist
```

Configs in `spaces/`: `mediterraneo.json` shows everything in `input/escritorio.skp`; `escritorio.json` only its office; `equipamiento.json` shows `input/equipamiento.skp`, loose furniture on open ground with no walls or doors.

`.skp` files go in `input/`, which git ignores. The generated space is committed, so the page runs without rebuilding.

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
3. Run `npm run space` with the new file. It replaces the space in `web/public/space`.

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

## Check

- `work/<name>/reference-*.png` are Cycles renders of the views in `references`, to compare the page against.
- `scripts/check_walk.js`, pasted in the browser console, walks in 16 directions from every place and through every door. `crossed` must be 0 and every door must read `through`.
- If a build fails, the published space stays as it was and the full log is `work/<name>/blender.log`.

## Limits

- One space at a time, and its light is fixed: moving furniture or the sun means baking again.
- Surfaces pressed against others, such as the edge of a closed door, get an estimated light instead of a baked one.
- Doors keep the light of when they are closed.
- What SketchUp hides (tags and entities) is not exported.
- The character is the Xbot mannequin from the three.js examples (Mixamo). Check its terms before publishing.
- [Sculta](https://github.com/wrong-nebula/sculta) is installed to inspect meshes (`npx sculta inspect --yup web/public/space/collision.glb`). It is not a Blender bridge and cannot read `.skp` or bake light, so Blender runs headless from a script.
