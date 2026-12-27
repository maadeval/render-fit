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

## Tasks

- [ ] **T1** (S1) Read the `.skp` and export clean geometry, materials and tags. Route: inline. Commit: -
- [ ] **T2** (S2, S5) Blender headless: clean up, PBR materials, lights, lightmap bake, GLB. Route: inline. Commit: -
- [ ] **T3** (S3, S4) Web viewer: baked scene, character, camera, collisions. Route: inline. Commit: -
- [ ] **T4** (S1-S4) One command runs the whole pipeline; README; check in a real browser. Route: inline. Commit: -

## Log

- **L1** Original request, verbatim: "Hola! Quiero en este proyecto encarar algo que hemos hablado en el proyecto de framework-video: Quiero a partir de un archivo de sketchup poder pasar por blender, optimizar las luces, sombras y materiales para poder renderizar en la web el espacio de sketchup con un personaje que se puede mover dentro de la estructura. Aca hay un archivo de sketchup '/Users/madeval/Downloads/MILIMETROS_MEDITERRÁNEO escritorio.skp' No tengo descargado blender, y quiero que uses esto https://github.com/wrong-nebula/sculta para poder comunicarte de una manera mas eficiente con blender. La idea es poder hacerlo y despues queiro crear un framework que me sirva a tener algo automatizado que me haga estos procesos para que con cualquier modelo independientemente de lo potente que sea, poder tener muy buenos resultados. Ahora hagamos que funcione"
- **L2** Finding: Sculta is not a bridge to Blender, it replaces it for mesh modelling. It cannot read `.skp` or bake light. Its role here is mesh inspection, previews and authored parts; Blender (Cycles) does materials and light.
- **L3** Decision: `openskp` (MIT, pure Python) reads the `.skp`, so neither SketchUp nor its SDK is needed.
