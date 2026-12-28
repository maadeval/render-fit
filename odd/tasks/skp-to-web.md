# SketchUp to walkable web space

Turn a `.skp` file into a web page where a character walks inside the space, with lighting baked in Blender.
First goal: make it work with `input/escritorio.skp`. The general framework comes after (not in this feature), but nothing here should be tied to this one model when a parameter does the job.

## Specs

- **S1** Input is a SketchUp file: "a partir de un archivo de sketchup poder pasar por blender".
- **S2** Blender improves the look: "optimizar las luces, sombras y materiales".
- **S3** The result renders in the browser: "poder renderizar en la web el espacio de sketchup".
- **S4** "con un personaje que se puede mover dentro de la estructura": the character moves and stays inside (collides with walls and furniture).
- **S5** Use Sculta where it helps to drive the 3D work: "quiero que uses esto https://github.com/wrong-nebula/sculta para poder comunicarte de una manera mas eficiente con blender".
- **S6** Later, out of scope now: "despues queiro crear un framework que me sirva a tener algo automatizado [...] con cualquier modelo". Now: "Ahora hagamos que funcione".
- **S7** The whole file is on the page: "quiero que muestres en la web todo lo que hay en el archivo de sketchup que te pase, no solo esa parte". What SketchUp hides (hidden tags and entities) stays hidden.

## Tasks

- [x] **T1** (S1) Read the `.skp` and export clean geometry, materials and tags. Route: inline. Commit: 3e6d421, 51043d8
- [x] **T2** (S2, S5) Blender headless: clean up, PBR materials, lights, lightmap bake, GLB. Route: inline. Commit: 3e6d421, 51043d8
- [x] **T3** (S3, S4) Web viewer: baked scene, character, camera, collisions. Route: inline. Commit: 03b0275
- [x] **T4** (S1-S4) One command runs the whole pipeline; README; check in a real browser. Route: inline. Commit: 51043d8, 03b0275
- [x] **T5** (S7) Export edges and drawings; bake every building of the file; doors apart. Route: inline. Commit: 8ce9ea2
- [x] **T6** (S7, S4) Viewer: places, aerial view, doors that open, drawings on the ground; checks in a real browser. Route: inline. Commit: 4f614f4

## Log

- **L1** Original request, verbatim: "Hola! Quiero en este proyecto encarar algo que hemos hablado en el proyecto de framework-video: Quiero a partir de un archivo de sketchup poder pasar por blender, optimizar las luces, sombras y materiales para poder renderizar en la web el espacio de sketchup con un personaje que se puede mover dentro de la estructura. Aca hay un archivo de sketchup '/Users/madeval/Downloads/MILIMETROS_MEDITERRÁNEO escritorio.skp' No tengo descargado blender, y quiero que uses esto https://github.com/wrong-nebula/sculta para poder comunicarte de una manera mas eficiente con blender. La idea es poder hacerlo y despues queiro crear un framework que me sirva a tener algo automatizado que me haga estos procesos para que con cualquier modelo independientemente de lo potente que sea, poder tener muy buenos resultados. Ahora hagamos que funcione"
- **L2** Finding: Sculta is not a bridge to Blender, it replaces it for mesh modelling. It cannot read `.skp` or bake light. Its role here is mesh inspection, previews and authored parts; Blender (Cycles) does materials and light.
- **L3** Decision: `openskp` (MIT, pure Python) reads the `.skp`, so neither SketchUp nor its SDK is needed.
- **L4** Evidence, T2: web view against Cycles at the same exposure, 1280x800, two viewpoints: mean absolute difference 7.2 and 7.1 of 255. Known difference: the thin gap between drawers is black on the web.
- **L5** Evidence, T3: Chromium on the M4 Pro GPU, 62 fps, no console errors; keyboard, drag, first person, touch stick and failed-load message checked. `scripts/check_walk.js`: 0 walls crossed in 16 directions (14 with collisions turned off, so the check does detect them).
- **L6** Evidence, T4: pinned Python dependencies installed in a clean environment export the model; full build, `--preview` and `npm run build` succeed.
- **L7** Decision: the sun is baked a second time on its own, so the character's shadow only removes light where the sun really arrives.
- **L8** Slices: 3e6d421 has 713 authored lines, over the ~400 guide; how to deliver it is decided when publishing.
- **L9** User, verbatim: "buenisimo, antes de ir para ese lado quiero que muestres en la web todo lo que hay en el archivo de sketchup que te pase, no solo esa parte".
- **L10** Finding: besides the office, the file holds a roofless building with three rooms (doors, windows, a loft with a ladder), a site plan drawn on the ground (`Grupo#20`) and `tecnico inicial.dwg`, which only holds scattered CAD symbols.
- **L11** Evidence for T5 and T6, full bake of `spaces/mediterraneo.json` (4096 px, 400 samples), headless Chromium on an M4 Pro:
  - 60-61 fps in the nine places, no console errors. `npm run build` passes.
  - Page against Cycles, mean difference of 255: 4.8 to 6.3 in eight views, 8.6 in the office.
  - `check_walk.js`: 0 walls crossed from every place, no falls, the nine doors crossed both ways.
  - `spaces/escritorio.json` still builds (preview) and loads without errors.
  - Left out because SketchUp hides it: five plain groups (11 faces) and about 2,300 lines, nearly all from the technical drawing.
  - The bathroom lamps are not in the model; they were added because no sun reaches those rooms.
  - Not checked: a real phone.
- **L12** Native review of e8aa807..d9f4036 (lineage `review-2d323d85e50e6859`) stopped as `escalated`, not approved. Both blocking findings were checked by hand:
  - R3-001 (drawing lines never get the viewport size) is wrong: three.js sets it in `LineSegments2.onBeforeRender`; measured 1200x750, then 800x600 after a resize.
  - R4-001 (configs with the old `bake.probe` field fail) is true and intended: both configs in the repository use `probes`.
  - R4-002 (publishing deletes the old space first) fixed: it is moved aside and restored if the move fails. Tried in a scratch directory.
  - Left as is: if the drawing or a reflection file fails to load, the page shows its error message; `check_walk.js` does not check door angles, which were checked separately.
- **L13** User, verbatim: "Buenisimo, vamos a hacer una prueba con un modelo mas chico (el que tengo ahora) con el archivo '/Users/madeval/Downloads/Equipamiento mediterraneo.skp' para ver como funciona"
- **L14** Finding, `Equipamiento mediterraneo.skp`: 5,203 faces, 15,896 triangles, 375 objects, 16 materials, no hidden tags, no doors, no drawings. There are no walls or roof: loose furniture on open ground across 74 m of site: a kitchen booth (x 9.7..14.8, y -71.3..-67.6), a brick gable with shelves and bench (x 1.4..5.8, y -42.6..-40.7), an L-shaped wardrobe (x 4.9..8.1, y -25.9..-25.0), low units (x 10.1..14.1, y -1.8..1.4), a tall shelf (x 6.0..7.5, y 2.45..2.95) and three floor labels, DORMITORIO TOMAS, FEDERICA and PILAR (x 18.5..19.1), extruded 3 cm high with no material.
- **L15** Evidence, trial with `spaces/equipamiento.json`:
  - Written by hand for this file: bounds, spawn, stage (centre, radius 68, baked radius 45), six places and their references, five probes, sun and sky, and material rules for 16 materials.
  - The pipeline did the rest: 226 triangles never seen, glass as its own object, texture maps, no doors and no drawing.
  - First run put three places in the wrong spot: the character is kept within 0.6 of `stage.radius` of the centre, so radius 43 cut everything beyond 25.8 m. Radius 68 fixed it; noted in the README.
  - Full bake (4096 px, 400 samples) took 4 minutes and fits in 5.5 MB. 60 fps in the six places, no console errors. `npm run build` passes.
  - Page against Cycles, mean difference of 255: general 4.8, cocina 8.3, ladrillo 7.5, vestidor 6.5, cómoda 5.4, placard 6.6.
  - `check_walk.js`: 0 crossed from every place, no falls. No doors to check.
  - First person, drag, wheel, zoom out of the aerial view and a 390 px phone viewport checked; no console errors.
  - In the preview the floor labels looked broken and the wardrobe had a dark smudge; both were gone at full resolution.
