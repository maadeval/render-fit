# Framework follow-ups

What the heavy test left to fix in the framework itself, for any model. The trial spaces only serve as test data and are deleted at the end (T4).

## Specs

- **S1** Texture memory: `choose()` in `scripts/texture_maps.py` counts every texture as at most 2048 px, but when the total fits it leaves the originals at their real size, so twelve 8000 px textures pass a 700 MB budget and take over 4 GB. The estimate must use the size each texture will really have on the graphics card. Models that truly fit keep their textures untouched.
- **S2** List of spaces: two builds at once must not lose an entry of `web/public/spaces/index.json`, and a failed or interrupted publish must leave the previous space and list usable. Order of the existing entries is kept.
- **S3** Triangle budget: when `scripts/simplify.mjs` cannot reach the budget with its largest error, it goes on with larger ones; if it still cannot, the build finishes but says so in a warning printed at its very end, where it is seen.
- **S4** Walking: the character never walks down a drop it could not climb back (`STEP` in `web/src/collider.js`), nor off the floor into nothing; it slides along the edge instead. Stairs, ramps, doors and thresholds work as before both ways, and a seam in the floor narrower than the character never stops it.
- **S5** Weight: `scene.glb` has a download budget. Over it, `scripts/pack_web.mjs` first stores normals and texture coordinates with fewer bits, then makes textures smaller in steps until it fits, or reaches a floor below which they would look bad, and prints what the file is made of (textures, geometry). Under it, the output is the same as before.
- **S6** No spaces: with an empty or missing `index.json` the page says that there are no spaces yet and how to build one, instead of the load error. The unknown name and real load errors keep their message.
- **S7** Draft of the config: `npm run draft -- input/<file>.skp [name]` writes a complete `spaces/<name>.json` that `npm run space` builds without edits: bounds, stage, spawn in open air, places (one aerial, one per room or cluster), a probe per place cluster, sun and sky, material rules, doors recognised by name or shape, references taken from the places. It never overwrites an existing config unless told to with `--force`, and prints what it is unsure about, so that a person only has to review names, framing, sun and doubtful doors.
- **S8** Check of a config before the long bake: `npm run space` stops in seconds, with a clear message, when the spawn or a place is inside something solid, has no floor, or is out of reach of the stage; it only warns about doubtful cases.

## Tasks

- [x] **T1** (S1, S2, S3, S5) Budgets and publishing: `scripts/texture_maps.py`, `scripts/simplify.mjs`, `scripts/pack_web.mjs`, `scripts/build_space.sh`. Route: gentle-ai-worker, with T2. Commit: `c46025e`
- [x] **T2** (S4, S6) Page: `web/src/`, `web/index.html`. Route: gentle-ai-worker, with T1. Commit: `363c708`
- [x] **T3** (S7, S8) `scripts/draft_space.py`, `scripts/check_space.py`. Route: inline, after the workers stalled. Commit: `f350ba5`
- [x] **T4** Wire the check and the commands, build a drafted config end to end, README, delete the trial spaces. Route: inline. Commit: `f350ba5` (wiring, README), `91c80bf` (deletion)

## Log

- **L1** Request, verbatim: "implementa todo lo que tenga que ver con el framework, no con el modelo que hiciste en si, esos modelos ya lo podes borrar, eran para probar cosas". Then: "segui".
- **L2** S1-S3 come from the findings of the two native reviews recorded in `heavy-models.md`; S7 and S8 from the plan proposed after the first two models, which was waiting for the heavy test.
- **L3** The drafts of the three trial models build without edits. Walking them in headless Chrome: no falls, 9 of 9 and 11 of 11 doors both ways (the third model has none), no console errors. The first round found four faults, fixed: a leaf made of several parts moved only one (`leaf` now takes a list), the front could be a blank wall, small rooms were seen against a wardrobe, the aerial was too far.
- **L4** Left as printed doubts, because the geometry does not say: names of most rooms, where north is, doors without a handle, fronts with no clear side. A drafted start may be inside a room with no way out; the buttons lead to the rest.
- **L5** Commit slices: T3 is one commit of about 900 lines, past the 400 of a slice, because the draft and the check share their helpers. The delivery shape is chosen when publishing.
- **L6** End to end at full quality from an unedited draft: exit 0 in 4 minutes, 3.9 MB, 9 of 9 doors both ways, no falls. With no spaces the page says how to publish one, `npm run build` works and `npm run draft` creates `spaces/` again. The `.skp` files stay in `input/` until the user confirms there are other copies.
