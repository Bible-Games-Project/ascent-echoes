<!-- BGP-ADMIN:BEGIN -->
<!-- Managed by bgp-admin (templates/agent-docs). Edits inside this block are overwritten on the next sync. Add project-specific notes below the END marker. -->

# AGENTS.md

Instructions for AI coding agents working on this repository.

This repo is a **web game**. It is published as an iOS/Android app by a separate
control plane called **bgp-admin** — see "Native boundary" below, it is the rule
that matters most here.

Read also:

- [docs/agents/working-style.md](./docs/agents/working-style.md) — how the maintainer likes to work

## Native boundary

bgp-admin owns everything native. It generates the Capacitor setup, the signing
config and the release workflows from outside this repo, without modifying it.

**Never add or edit any of the following here:**

- `capacitor.config.*`, `ios/`, `android/`
- Capacitor or native plugin dependencies in `package.json`
- `.github/workflows/deploy*.yml`, `.github/workflows/preview-deploy.yml`
- Build config (`vite.config.*`, router config, base paths) changed *for the sake
  of the mobile build*

If something only breaks inside the app shell — blank screen in the WebView,
asset paths, deep links, splash screen, versioning, signing — the fix belongs in
bgp-admin, not here. Say so instead of patching around it. A local fix will be
silently overwritten on the next sync and will hide the real bug.

Normal web work (game logic, UI, assets, web build config for web reasons) is
entirely yours.

## Language

Everything you write into the repository MUST be in English:

- Source code (variables, functions, classes, file names)
- Comments of any kind
- Documentation, README files, guides
- Commit messages, branch names, PR and issue titles and descriptions
- Log messages and error messages
- Tests (descriptions, assertions, fixtures)
- Comments inside config files (YAML, JSON, TOML)
- Database schemas and API route names

Only end-user-facing content may be localized: UI strings in i18n files, store
listings, and marketing copy.

The maintainer communicates in Spanish. You may reply in Spanish in
conversation, but anything committed to the repository stays in English.

## Keeping this file current

At the end of a working session, update `AGENTS.md` with everything important
you learned that day. Worth recording:

- Conventions and patterns of this codebase that were not obvious up front
- Commands that actually work (build, test, lint, run) and their gotchas
- Decisions the maintainer made, and the reasoning behind them
- Traps you fell into, so the next agent does not repeat them

Do not record what the code already says, one-off details of a single task, or a
changelog of what you did. This file is for what the next agent needs to know
before starting, nothing else. Keep it edited down — replace stale entries
instead of appending to them.

Write project-specific notes **below the `BGP-ADMIN:END` marker**. Anything
inside the managed block is shared across all game repos and gets overwritten on
the next sync; if a rule you are adding applies to every game, it belongs in
bgp-admin at `templates/agent-docs/`, so ask before adding it.

<!-- BGP-ADMIN:END -->

## Trivia questions

- Writing or reviewing questions with agents: see `.qwork/README.md` (queue, tools, current progress).
- Source of truth: `content/questions/<book>.json` (all 12 languages, difficulty,
  Bible reference). After editing, run `node scripts/build-questions.mjs` to
  regenerate `src/components/game/questions/<lang>.json`, and commit both.
- House style (the maintainer's rules): short question (max 12 words in English),
  exactly 3 options, every answer ONE real word in all 12 languages (never glue
  two words), numbers as digits, wrong options clearly wrong. Names follow each
  language's Catholic Bible (73 books): e.g. ko 바오로, ja ペトロ.
- Traps seen in review: fill-in-the-blank wording that only fits the right
  answer in inflected languages (pl/ru/de/tr); "what hour" questions (ja/ko
  Bibles use clock times); verses whose key word differs between Catholic
  translations; Russian Synodal psalm numbering differs.
- `npm install` fails here: bun.lock points at Lovable's private registry.
  For a local build, temporarily rewrite those URLs to registry.npmjs.org,
  run `bun install`, then `git checkout bun.lock`.
- Usage limits: run review/writing agents one at a time. Running several in
  parallel burned the whole limit in minutes and lost their half-done work.

## Runner prototype (David pastoral map)

- Default runner: `src/components/runner/` (`RunnerGame.tsx` + `engine.ts`);
  the Egypt map lives in `runner/egypt/` and loads with `?map=egypt`
  (`RunnerBoundary.tsx` picks it). Keep both working.
- `engine.ts` uses the same pinhole projection as `egypt/engine.ts`
  (row = hy + G/(z+CAM_D), px per unit = FX/(z+CAM_D)) but draws pixel art
  into a low-res buffer (~430 rows, integer upscale, smoothing off):
  mode-7 ground from `pastureGround.ts` (palette-indexed textures with mips,
  fog palettes, depth stripes), sky/clouds/hills from `pastureBackdrop.ts`,
  David from `davidSprite.ts` (procedural back view, drawn 2x), props from
  `pastureAtlas.ts`. Gates and duck bars are drawn procedurally; gate texts
  are drawn after the upscale at device resolution so they stay crisp.
- `MistakeBanner` has `variant="pixel"` (cream pixel box) for this runner;
  the classic `Game.tsx` uses the default look.
- Screenshots: headless `/usr/bin/chromium` driven over CDP from a bun
  script (390x844, DPR 2) against `bunx vite dev`; set localStorage
  `btr_lang_set=1` first to skip the language picker. In dev, the engine is
  `window.__runner` (set `lives=99`, `nextQAt=time` to force a question,
  `fps` for the frame rate). To read pixels of bundled art from a script,
  navigate to a vite asset URL first (a file:// page taints canvases).
- `sharp` is not installed; image work has to be procedural or via APIs.
- `bun run build` with `NODE_OPTIONS=--max-old-space-size=700` runs out of
  memory in the SSR step (also on older commits); 1536 MB works. Delete the
  `core` file it dumps in the repo root.
