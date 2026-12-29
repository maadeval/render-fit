# render-fit

Repository guide for coding agents.

- Feature documents live in `odd/tasks/`; this work is described in `odd/tasks/share-render-fit.md` and `odd/tasks/landing.md`.
- Public bilingual landing page (`ES / EN`) lives in `landing/` (`npm run landing:dev`, `npm run landing:build`, `npm run landing:preview`); `web/` stays the standalone 3D viewer packed into CLI releases.
- CLI entry point is `bin/render-fit.mjs`; commands are dispatched from `cli/main.mjs` to `cli/commands/<command>.mjs` and shared code lives in `cli/lib/`.
- The single agent-facing procedure is `skill/SKILL.md`. `cli/lib/agents.mjs` installs copies for each agent; `plugins/render-fit/skills/render-fit/SKILL.md` must stay byte-identical to it.
- Per-agent `/render-fit` command sources live in `wrappers/commands/`.
- Setup, repo commands (`npm run draft`, `npm run space`, `npm run dev`, `npm run build`), config fields and limits are in `README.md`.
- Tests use `node --test`; run focused files such as `node --test test/skill-*.test.mjs` before broader suites.
