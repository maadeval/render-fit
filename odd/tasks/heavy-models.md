# Heavy SketchUp models

Make the pipeline take a model hundreds of times larger than the first two, and use it to improve the framework.
Trial file: `input/matcha.skp` (308 MB; `/Users/madeval/Downloads/MILIMETROS matcha.skp`). Measurements of it are in L2.

## Specs

- **S1** "vamos a probar ahora con un archivo de sketchup mucho mas grande para ver como se renderiza": the file goes through the pipeline and is walkable on the page, with everything it shows.
- **S2** "como podemos mejorar el framework a su vez": what breaks is fixed in general, driven by the model's size, not by rules for this file. Models under the budgets come out as before.
- **S3** Contract between Blender (`blender/build.py`) and the page:
  - `scene.glb` nodes `space-<probe>`, `door-<n>`, `stage`, `drawing` and `*-glass` stay as they are (lightmap in `TEXCOORD_1`).
  - New nodes `detail-<probe>` hold dense geometry whose light is baked per vertex. No `TEXCOORD_1`. `COLOR_0` is RGBA, normalized, read as raw numbers: `rgb = sqrt(light / lightmapRange)`, `a` = share of direct sun, linear 0..1 (what `sunlight.webp` holds for the rest).
  - `collision.glb` has the same node names; `detail-*` nodes arrive at full density.
- **S4** Several spaces live side by side: each one is published in `web/public/spaces/<name>/` and opened with `?space=<name>`. `web/public/spaces/index.json` lists `[{"name", "title"}]`; without the parameter the page opens the first. Building one never touches the others.

## Tasks

- [x] **T1** (S1, S2) Export each component once and reduce dense geometry to a budget; texture budget. Route: inline. Commit: 98dfef1
- [x] **T2** (S1, S3) Blender: vectorized steps, light per vertex for dense parts. Route: inline. Commit: 671a15b
- [x] **T3** (S3, S4) Page and packing: `detail-*` material, compressed GLB, light collision mesh, spaces side by side. Route: gentle-ai-worker. Commit: fb0ae47
- [x] **T4** (S1) Config for `matcha`, preview and full bake, checks in a real browser, README. Route: inline. Commit: the one that adds this line.

## Log

- **L1** Original request, verbatim: "Hola, vamos a probar ahora con un archivo de sketchup mucho mas grande para ver como se renderiza y como podemos mejorar el framework a su vez '/Users/madeval/Downloads/MILIMETROS matcha.skp'"
- **L2** Measured: 308 MB, 765 MB of model data unpacked. Parsing takes 32 s and 4.9 GB. 5,543,978 visible faces placed, 1,580,548 unique, 1,669 components in 6,315 placements, 529 materials, 271 textures (up to 13 MB each). It is a three-storey house taken apart: roofless storeys side by side, a second option for the bedrooms, a plan drawn underneath. A rope screen alone has 1.37 M faces.
- **L3** What cannot scale: the exporter walks every triangle of every copy in Python; Blender's visible-side test and mesh building do too; one lightmap cannot give texels to millions of furniture triangles; 271 textures with normal maps at 2048 px would take gigabytes of GPU memory; the page collides against the whole mesh.
- **L4** Causes found while comparing the page with Cycles: torn furniture came from millimetre facets sharing centimetre lightmap texels (rounded parts now get vertex light); slivers on the bed from testing only the centre of large triangles (they are split first); double curtains from Cycles seeing the paint of both sides (`hide_backs`); black dashes at the foot of walls from Blender's bake margin writing over the objects baked before (`spread`).
- **L5** Final full builds on an M4 Pro: `matcha` 11 min 36 s, 8 GB, 59 MB; `mediterraneo` 5 min; `equipamiento` 3 min. No wall crossed in any space, 11 and 9 doors pass both ways. The two earlier spaces differ from before by 1/255 at most on average per view.
- **L6** Left as is: soft, slightly uneven shadow edges where light is per vertex; in the bedrooms of `matcha` the character can drop 0.5 m onto the plan drawn underneath; `scene.glb` is 56 MB, never tried on a phone.
- **L7** Native review `review-3b039c6d3f979011` of the four commits stopped without approval (`escalated`). Fixed after it: R3-001, a texture of a material named "web" or "normal" was deleted before use; R4-002, one invalid baked pixel could leave a `space.json` the browser cannot read. Left: R3-002, a model that cannot reach the triangle budget only gets a warning; R4-003, two builds at once could lose an entry of `index.json`. R4-001 stopped the review and its text was not returned, so it is not assessed. The fixes were not reviewed again.
