# render-fit landing page

Public bilingual (`ES / EN`) landing page in `landing/` presenting `render-fit` (SketchUp `.skp` → Blender Cycles baked light → walkable Three.js web space) with a Geist Pixel aesthetic, Cycles-rendered pixel-art sticker illustrations, an interactive pipeline/agent showcase, a live walkable 3D demo space, and one-click per-agent installation instructions.

## Specs

- **S1** Orchestrator-only execution and isolated layout — the user requested `"Hola, vamos a hacer la landing, solo con el orquestador, no lances sub agentes para escribir codigo"` and chose `"Implementar la landing directo en código"`. All implementation runs inline in the orchestrator without code-writing subagents. The landing lives in `landing/` (`npm run landing:dev`, `npm run landing:build`, `npm run landing:preview`) so `web/` stays untouched as the runtime 3D viewer and `cli/lib/release.mjs` keeps `landing/` out of the CLI release tarball.
- **S2** Pixel-art visual direction — the user chose `"Arrancar con Geist Pixel + renders pixelados"` referencing the saved style (`render-fit/landing/style-reference`): light/white surface aesthetic, self-hosted `Geist Pixel` display typography paired with `Geist Sans` and `Geist Mono`, and low-resolution nearest-neighbor pixelated 3D render illustrations with reduced color palette, white sticker outline and soft offset shadow on a light background.
- **S3** Dual demo (pixel-art showcase + live walkable 3D space) — the user chose `"Ambos: showcase pixel-art + visor 3D interactivo"`. The page includes both: (a) an interactive `.skp → Blender Cycles → Three.js` pipeline showcase and `/render-fit` agent conversation walkthrough, and (b) an embedded walkable 3D demo space (`Atelier Solar`, original non-client geometry baked through `blender/build.py` + `encode_lightmap.py` + `pack_web.mjs`) driven by the real `web/src/` runtime (`Character`, `Collider`, `Doors`, `drawing`, `Input`, `bakedMaterial`, `sky`), loaded on demand, paused off-screen, and backed by an accessible DOM/CSS fallback when WebGL is unavailable or reduced motion is preferred.
- **S4** Bilingual copy (`ES / EN`) and truthful per-agent installation — the user chose `"Bilingüe (selector ES / EN)"`. An accessible `ES / EN` language switch toggles all user-facing copy while keeping technical commands exact: Claude Code (`/plugin marketplace add maadeval/render-fit` and `/plugin install render-fit@render-fit-marketplace`, plus personal installer), Codex CLI (`$render-fit` / `/skills`), opencode (`/render-fit`), Pi (`/render-fit`), and Gemini CLI (`/render-fit`), across macOS (`curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh`) and Windows (`irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex`), plus a one-click natural-language prompt non-developers can paste directly into their agent.
- **S5** Existing repo compatibility and verification — existing `npm test` checks (`README.md`, `AGENTS.md`, `skill/SKILL.md`, CLI, installers, release packaging) continue to pass; `test/landing.test.mjs` verifies i18n parity, exact install commands, asset integrity, release exclusion and `npm run landing:build`; browser verification confirms desktop/mobile rendering in ES/EN and walkable 3D interaction with zero console errors.

## Tasks

- [x] **T1** (S1, S2, S3) Self-hosted Geist Pixel fonts, Cycles pixel-art sticker renders, and Cycles-baked `Atelier Solar` 3D demo space (`landing/public/fonts/`, `landing/public/stickers/`, `landing/public/spaces/atelier/`, `landing/scripts/generate_assets.py`). Route: inline (orchestrator). Commit: 12dd908. Risk: none
- [x] **T2** (S1, S2, S4, S5) Bilingual pixel-art landing page, pipeline & `/render-fit` conversation showcase, per-agent/OS installer hub, Vite build scripts and `test/landing.test.mjs` (`landing/index.html`, `landing/vite.config.js`, `landing/src/{i18n,main,style}.*`, `package.json`, `.gitignore`). Route: inline (orchestrator). Commit: e3c8c3d. Risk: none
- [x] **T3** (S3, S4, S5) Embedded on-demand Three.js walkable 3D viewer (`landing/src/demo-viewer.js`) reusing `web/src/` runtime modules with localized places, auto-door, 1st/3rd person, fullscreen, off-screen pause and reduced-motion/no-WebGL fallback. Route: inline (orchestrator). Commit: pending-t3. Risk: none
- [ ] **T4** (S1-S5) Documentation (`README.md`, `AGENTS.md`), full test suite + release packaging check, and desktop/mobile browser visual + 3D walk verification. Route: inline (orchestrator). Commit: pending

## Log

- **L1** User: "Hola, vamos a hacer la landing, solo con el orquestador, no lances sub agentes para escribir codigo"
- **L2** Style reference recovered from Engram (`obs-a412e13a88101c8f`, `render-fit/landing/style-reference`): pixel-art aesthetic on light/white background; Geist Pixel font (`https://vercel.com/font?type=pixel`); pixelated render illustrations like the 3 Coca-Cola bottles reference (3D render downscaled with nearest-neighbor pixels, reduced palette, soft white outline and offset soft shadow).
- **L3** Decisions (`ask_user_question`):
  1. Primer paso: `"Implementar la landing directo en código"`
  2. Referencias: `"Arrancar con Geist Pixel + renders pixelados"`
  3. Demo: `"Ambos: showcase pixel-art + visor 3D interactivo"`
  4. Idioma: `"Bilingüe (selector ES / EN)"`
- **L4** Slice boundary note: `feat/landing` branches from `feat/share-render-fit` (`47f54d7`), which carries the unpushed prior feature commits since `origin/main`; landing work itself is committed in small ~300–500 line work-unit commits (`T1`–`T4`), and delivery shape (chained PRs vs single PR) remains a human decision at publish time.
