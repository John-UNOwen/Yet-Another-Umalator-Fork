# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Important Guidelines

- **Do not add "Co-Authored-By" trailers to git commits** - Keep commit messages clean without attribution

## Project Overview

**Yet Another Umalator** is a Uma Musume race simulator built on **GlobalSim**, a full-field Rust race engine compiled to wasm and run in browser Web Workers. Forked from TheCing/uma-tools (Moomoolator), itself a hybrid fork of alpha123/umalator and kachi-dev/umalator.

This fork is **Global/English only, GlobalSim only**: the JP app, the classic TypeScript engine and the HP calculator have been removed. It deploys to **GitHub Pages at <https://john-unowen.github.io/Yet-Another-Umalator-Fork/>** (see [Deployment](#deployment)). The upstream `umalator.app` domain, Cloudflare Pages project and Functions belong to upstream and are not what this repo runs.

### Live Applications

This fork deploys **one** application. `.github/workflows/pages.yml` builds the v2 app and publishes `_site` (the Vite `dist/` plus `icons/`, `globalsim/`, `ocr/` and the og image) to <https://john-unowen.github.io/Yet-Another-Umalator-Fork/> on every push to `master`.

| Application | Where | Description |
|------------|-----|-------------|
| **Simulator (the whole site)** | <https://john-unowen.github.io/Yet-Another-Umalator-Fork/> | The v2 app: GlobalSim (wasm) engine, Compare / Skill / Optimizer / Team modes, served at the Pages project root. |
| Events, skill visualizers, mechanics explorer, team trials, release timeline | source tree only | Not deployed: `pages.yml` copies none of them into `_site`. Building one locally works (`cd events && node build.mjs`), but a link to `/events/` on Pages 404s. Upstream hosts its own set at `umalator.app`. |

GitHub Pages has no server components: `_redirects` and `functions/` are Cloudflare Pages artifacts that never execute here, and the feedback drawer is switched off (`VITE_ENABLE_FEEDBACK=false` in `umalator-global/v2/.env`, plus no webhook).

### Project Structure

```
├── umalator-global/             # Global simulator app (v2) — the deployed site
│   ├── v2/                      # The app
│   │   ├── app-v2.tsx          # Main application
│   │   ├── engines/globalsim/  # GlobalSim engine layer (worker, wasm bridge, modes, optimizer)
│   │   ├── components/         # V2-specific components
│   │   ├── velocity-overlay.tsx
│   │   ├── results-pane.tsx
│   │   └── vite.config.ts      # Vite: dev server + the deployed dist/ build
│   ├── mechanics-explorer/      # Stat → mechanics formula explorer (source only, not deployed)
│   ├── skill-visualizer/        # Global skill visualizer (source only, not deployed)
│   ├── build.mjs               # esbuild bundles + generates the app's data files
│   ├── skill_data.json         # English game data
│   └── course_data.json
├── globalsim-wasm/              # wasm-bindgen wrapper around the engine
├── vendor/GlobalSim/            # the engine submodule (fork branch engine/pipeline-pin, based on upstream v77)
├── globalsim/                   # deploy assets: wasm/, geometry/, skills.json generated; supplement committed
├── events/                      # Events page (source only, not deployed)
├── uma-skill-tools/             # Shared library (enums, course data, skill parsing, cost calc)
├── tools/                       # Utility scripts (coverage gate, master.mdb pull, fast-forward)
├── docs/                        # Documentation, guides and master.mdb
├── .github/workflows/           # pages.yml (deploy), ci.yml, sync-upstream-data.yml
├── uma-tools-worker/            # upstream Cloudflare Worker (webhook + OCR proxy) — not deployed here
└── components/                  # Shared UI components (RaceTrack.tsx, base-path.ts, screenshot-ocr/)
```

## Development Commands

### Building Frontend Applications

**Simulator app (v2):**
```bash
cd umalator-global
node build.mjs              # Build v2 (production)
node build.mjs --serve      # Dev server with hot reload
node build.mjs --serve 3000 # Custom port
node build.mjs --debug      # Unminified with assertions
```

**Access URL:**
- V2: `http://localhost:8000/umalator-global/v2/`

The dev server:
- Serves files from project root (includes the shared `icons/`)
- Auto-rebuilds on source changes
- Strips `/uma-tools/` prefix from asset requests

**Other Applications** (none of these are deployed by `pages.yml`, and they each build standalone):
```bash
cd events && node build.mjs
cd umalator-global/skill-visualizer && node build.mjs      # Global visualizer
cd skill-visualizer-jp && node build.mjs                   # JP visualizer
cd umalator-global/mechanics-explorer && node build.mjs    # or: npm run build:mechanics
cd team-trials && node build.mjs                           # or: npm run build:team-trials
cd release-timeline && node build.mjs                      # or: npm run build:release-timeline
```
`build-planner/` and `courseimages/` have only a `build.bat` (no `package.json`), and their
committed bundles assume the upstream `/uma-tools/` asset prefix.

### V2 Development with Vite

V2 can optionally use Vite for development (faster HMR):

```bash
npm run dev:v2    # from the repo root: Vite dev server on http://localhost:5173
npm run build:v2  # production build into umalator-global/v2/dist
```

`umalator-global/v2/` has no `package.json` of its own, so run these from the repo root.

**Note**: the deployed site is the Vite build. `build.mjs` regenerates the data files, and its
esbuild bundle (`v2/bundle-v2.js`, gitignored) only backs the `--serve` dev server.

### IDE Errors to Ignore

**CC_GLOBAL errors**: The IDE may show errors like `Cannot find name 'CC_GLOBAL'` in `.tsx` files. These are **safe to ignore** - `CC_GLOBAL` is a build-time constant defined by esbuild. The build will succeed despite these IDE warnings.

### Working with uma-skill-tools

The core simulation library is in `uma-skill-tools/`. This uses TypeScript and is run via `ts-node`:

```bash
cd uma-skill-tools

# Run CLI tools
ts-node tools/skillgrep.ts [options]    # Search skills by name or condition
ts-node tools/gain.ts [options]         # Calculate skill バ身 gain
ts-node tools/dump.ts [options]         # Dump race simulation data
ts-node tools/compare.ts [options]      # Compare two uma configurations
ts-node tools/speedguts.ts [options]    # Analyze speed/guts combinations

# Run tests
npm test  # Uses tape test framework
```

### Testing

```bash
cd uma-skill-tools
npm test  # Runs tape tests in test/ directory
```

Benchmark: `ts-node test/bench/bench.ts`

### Python Visualization Tools

Some tools require Python 3 and matplotlib:

```bash
# Visualize race data
ts-node tools/dump.ts [options] | python tools/plot.py [options]

# Show histogram of バ身 gain
ts-node tools/gain.ts --dump [options] | python tools/histogram.py [options]

# Visualize speed/guts analysis
ts-node tools/speedguts.ts [options] | python tools/speedguts_colormesh.py
```

## Architecture

### uma-skill-tools Core Components

**Race Simulation Pipeline:**
1. **RaceSolver.ts**: Numerically integrates position and velocity over the race course
2. **ConditionParser.ts & ActivationConditions.ts**: Parse skill conditions into activation regions
3. **ActivationSamplePolicy.ts**: Samples activation regions (handles randomness)
4. **RaceSolverBuilder.ts**: Orchestrates building a configured race solver with skills

**Key Concepts:**
- **Static conditions/triggers**: Regions where a skill *can* activate
- **Dynamic conditions**: Boolean functions that determine if a skill *will* activate
- **Sample policies**: Control how random/conditional skills are modeled

Skills are defined by:
- Activation conditions (e.g., `phase==2&running_style==3`)
- Sample policy (immediate, random, or distribution-based)
- Effect duration and magnitude

### Frontend Architecture

All frontend apps use:
- **Preact** (React alternative) with JSX via `jsxFactory: "h"`
- **D3.js** for charts and visualizations
- **Immutable.js** for state management
- **esbuild** for bundling (`umalator-global/build.mjs`)
- **Vite** for the v2 app: dev server (HMR) and the deployed `dist/` build

TypeScript config uses `"moduleResolution": "bundler"` and targets ES2018.

### Engine: GlobalSim only

There is one simulation engine: **GlobalSim**, the Rust engine vendored at
`vendor/GlobalSim` and pinned to commit `1ece5b6` on the `engine/pipeline-pin` branch of
this fork's engine fork, which builds on upstream `v77` (`27a4d13`). `vendor/GlobalSim/VERSION`
names the upstream base (`v77`), not the pin. The branch adds one request flag,
`pairedRandomStreams`, and requests without it reply byte-identical to `27a4d13`. Past the
previous pin (`89c4c86`) it carries what the optimizer races with: ghost skill would-fire
ticks in the compact record, ghosts seated at their wire position, and the per-seed fork
race entry (`run_fork_compact`). It is compiled to wasm by the `globalsim-wasm/` crate and
run in the browser by the worker in `umalator-global/v2/engines/globalsim/`
(`globalsim.worker.ts` + `workerCore.ts`). [docs/globalsim-upgrade.md](docs/globalsim-upgrade.md)
documents the branch and its acceptance numbers.

**Engine skill table.** `globalsim/skills.json` is the engine's validated v70 table plus
`globalsim/skills-supplement.json`, merged by `tools/globalsim-coverage.mjs`, which also fails the
build when a Global-live skill is in neither. `tools/globalsim-supplement.mjs`
(`npm run globalsim:supplement`) writes the supplement from `docs/master.mdb`: every live skill in
`skill_data.json` that v70 lacks. It writes the engine's own format (`valueUsage`,
`durationUsage`, `cooldown`, `levelModifiers`, raw magnitudes), because the engine's loader ignores
the app's `scaling`/`durationScaling` keys. The same conversion reproduces 728 of v70's 730 mdb
skills exactly (the other two differ only in the hand-set `raceInactive`). The coverage gate checks
each supplement entry against `skill_data.json` field by field, allowing for the 1.2 scenario
patch. The engine has no tier table for valueUsage 2 (acquired skills) or 19 (runners passed), so
the Wisdom scenario skills and Lyrical Journey race those effects at ×1.

**Evolved skills** (rarity 6, live on Global since 2026-12-01). `umalator-global/evolved-skills.json`
(from `skill_upgrade_description` in `build.mjs`) names each one's outfit, rank and base skill. The
mdb never names the base: it is the outfit's awakening skill at the same rank, one gold skill for all
236, and `skill_meta.json` already puts the evolved skill in that skill's group, so adding it replaces
the base. `v2/evolved-skills.ts` holds the rules: the picker offers an evolved skill only to its own
outfit, the Skill chart measures the uma's own two (swapped in over the base), and the optimizer never
offers one, since a career evolves the base skill and nobody buys the evolution.

The classic TypeScript engine has been removed: the JP v1 app, the classic Global v1 app,
the v2 classic worker (`v2/simulator.worker.ts`) and the HP/stamina calculator all went with
it. There is no v1 left to compare against: `umalator-global/v2/` is the app, served at the
site root, with four modes (Compare, Skill, Optimizer, Team), all on GlobalSim.

`uma-skill-tools/` is still imported (enums in `RaceParameters.ts`, course data,
`ConditionParser`, skill cost building via `RaceSolverBuilder`), but it no longer runs the
simulation.

**The app (v2):**
- Modern redesigned UI in `umalator-global/v2/`
- Component-based architecture
- Mobile-first responsive design
- Modal dialogs, feedback drawer, mobile navigation
- Built with esbuild (`build.mjs`). The deployed bundle comes from the Vite `dist/` build
- Served at the site root. Pages has no redirects, so the old `/umalator-global/v2/` path hits
  `v2/public/404.html`, which sends the visitor to the root of the site's first path segment

Everything else is shared as before:
- Data files (skill_data.json, course_data.json)
- Core components (`components/`)
- `CC_GLOBAL` build define, always `'true'` in the app

### V2 Component Architecture

**Core Application:**
- `app-v2.tsx` - Main application with state management
- `results-pane.tsx` - Results display and statistics
- `velocity-overlay.tsx` - Track overlay for velocity/HP visualization

**UI Components:**
```
v2/components/
├── Modal.tsx           # Native-feeling modal dialogs
├── ConfirmDialog.tsx   # Dismissable confirm dialog and useConfirmPrompt hook
├── UndoNotice.tsx      # One-at-a-time Undo notice and its host
├── SaveBuildDialog.tsx # Save name suggestion, inline used-name warning, Replace with Undo
├── Button.tsx          # Styled button component
├── CustomSelect.tsx    # Dropdown select with icons
├── IconSelect.tsx      # Icon-based selector
├── Dropdown.tsx        # Generic dropdown menu
└── Tooltip.tsx         # Tooltip component
```

**Feature Modules:**
```
v2/
├── feedback-drawer.tsx   # Discord feedback integration
├── mobile-nav.tsx        # Mobile navigation drawer
├── track-select.tsx      # Track/course selector
├── conditions.tsx        # Race conditions panel
├── sim-settings.tsx      # Simulation settings
├── skills.tsx            # Skill selector
└── uma-panel.tsx         # Uma configuration panel
```

**V2 Features:**
- **URL State**: Shareable URLs via Copy link (hash-based state serialization)
- **Preset URLs**: `?preset=X` parameter for quick race loading
- **Feedback System**: Discord webhook integration for user feedback
- **Mobile Navigation**: Responsive bottom nav for mobile devices
- **Modal Dialogs**: OCR import, feedback, settings in native-feeling modals
- **Velocity Toggles**: Independent velocity/HP line toggles

### Key Shared Components

**Horse Configuration:**
- `HorseDefTypes.ts`: HorseState Record class (Immutable.js) with regional defaults

**Race Visualization:**
- `RaceTrack.tsx`: Interactive track visualization with corners, slopes, skill regions
- `VelocityOverlay.tsx` (v2): SVG overlay for velocity/HP curves

**Skill Management:**
- `SkillList.tsx`: Skill selector with filtering and search, used by the source-only visualizers and build-planner

### Horse Data Save/Load

**JSON Export/Import:**
- Uses `horseStateToJson()` to serialize HorseState
- Skills exported as array of skill IDs
- Includes all stats, aptitudes, strategy, mood, skills, and forced positions
- A raw game API export takes its distance and surface grades from the selected course, like
  the roster and career imports. The panel notice names the course and lists any skills
  Global lacks that were left out. It has a close X and clears when the uma is replaced or
  reset. Editing surface or distance drops only the aptitude part of the notice. When the
  selected course would use different raw grades, the notice offers one click to apply
  them. The raw grades stay in the notice's state and are not added to `UmaState`.

**OCR Screenshot Import:**
- `v2/ocr-modal.tsx` recognises screenshots on the device: `components/screenshot-ocr/ocr.worker.ts`
  runs PP-OCRv6 tiny det+rec, and the modules beside it turn the lines into a build
- Several screenshots of one Details dialog are combined, so a skill list taller than the screen imports whole
- Supports drag & drop, paste, or file upload
- The review screen allows editing before loading, and the merged build goes through `validateAndParseUmaJson`
- `components/screenshot-ocr/outfit.ts` resolves the bracket title and trained name to an outfit: an exact normalized title wins, else the character name picks the closest title among that character's outfits.
  A character-only match keeps the first outfit as an unrecognised fallback, and the review screen shows the matched title, character and that warning with the character's outfit select.
- The OCR binaries are not in git: `tools/fetch-ocr-assets.mjs` fetches them from pinned revisions and
  checks each SHA-256 against `ocr/MANIFEST.json`, and `pages.yml` does the same before deploying

### OCR Pipeline (screenshot to uma)

> **On this fork**: the web app reads screenshots on the device in `v2/ocr-modal.tsx`
> and does not call Gemini. `uma-tools-worker/` and `uma-tools-bot/` still hold the
> upstream Gemini flow below, but Pages deploys neither and the fork's client does not
> point at them.

The upstream pipeline imports a uma from a game screenshot via Google Gemini. Two
consumers remain in this repo:

| Consumer | File | Env | Auth |
|---|---|---|---|
| OCR proxy | `uma-tools-worker/webhook-proxy.js` | Cloudflare Worker | Server `GEMINI_API_KEY` secret |
| Discord bot | `uma-tools-bot/src/gemini-ocr.ts` | Node | Server key |

**SDK + model:** uses the unified **`@google/genai`** SDK against **`gemini-3.5-flash`**,
a GA model with a free tier (vision + structured output). Do **not** use
`gemini-flash-latest` (floating alias, no guaranteed free tier). **Model retirements
break OCR with a 404 `NOT_FOUND` "no longer available to new users"**: `gemini-2.0-flash*`
shut down 2026-06-01, and `gemini-2.5-flash` was retired for new users ~2026-06 (that's why
the code moved to 3.5-flash on 2026-07-23). Prefer a stable free-tier Flash model and avoid
the bleeding-edge one until its free tier is confirmed. The model is a `MODEL` constant in
`uma-tools-bot/src/gemini-ocr.ts` (one place). The worker is model-agnostic.

**Structured output:** the bot's call sets `responseMimeType: 'application/json'` +
`responseSchema` (the `OCRHorseData` shape, with `enum`s for aptitude/strategy), so
Gemini returns guaranteed-valid JSON, and no markdown-fence stripping is needed. The strategy
enum is the four on-screen styles (Nige, Senkou, Sasi, Oikomi). Oonige is not
screenshot-derivable, so the user sets it manually after import if needed.

**Proxy:** the worker's `/gemini/*` route is a transparent reverse proxy: it forwards
`/v1(beta)?/models/<model>:(streamGenerateContent|generateContent)` to Google, injecting
`env.GEMINI_API_KEY` as `x-goog-api-key` (only inference paths are allowed, and any
client-sent key is ignored). A client points the SDK at it with
`httpOptions.baseUrl = <worker-url> + '/gemini'`. After deploying the worker, set the
secret with `wrangler secret put GEMINI_API_KEY`.

**Abuse protection:** the `/gemini` proxy is gated so only the allowed apps can spend the
server key. The worker enforces (1) an **Origin allowlist** (`umalator.app`,
`dev.umalator.app`, `john-unowen.github.io`, `localhost`) and (2) a **Cloudflare Turnstile**
token in the `X-Turnstile-Token` header. The worker verifies it via Turnstile `siteverify`
before proxying. With no token, or a failed check, the worker returns `403`. Setup: create
a Turnstile widget in the Cloudflare dashboard and put its **secret** in the worker via
`wrangler secret put TURNSTILE_SECRET`. The worker fails closed (`503`) until
`TURNSTILE_SECRET` is set. Local dev: Cloudflare's always-pass test secret
`1x0000000000000000000000000000000AA`.

**To change the model:** edit the `MODEL` constant in `uma-tools-bot/src/gemini-ocr.ts`
(and confirm the new model has a free tier if you rely on one).

### Career import (Skill Optimizer)

The Optimizer pane's **Import career** button reads either file a running career produces.
Reader: `umalator-global/v2/career-import.ts`, tests: `npm run test:career-import`.
The "?" beside the button (`v2/components/HelpTip.tsx`) points users to umadump only. The
Hachimi format is still read, but the UI does not mention it.

| Format | Where it comes from | Recognised by |
|---|---|---|
| Hachimi-Edge career dump | `career_<charaId>_<epoch>.json` in `<exe dir>\hachimi\`, written by the "Dump career data" menu | `"kind": "hachimi-career-dump"` |
| umadump career snapshot | `career_data/<identity>/turns/turn_<turn>_<revision>.json`, written by the umadump daemon while the career runs | `single_mode_load_common.chara_info` |

Both apply: outfit, star level, unique level (the level of the outfit's own unique, as
`uniqueSkillForUma()` names it), the five stats (`wiz` becomes wisdom), aptitudes for the
selected course (distance and surface are that course's own grades, from one helper shared
with the roster and race imports, strategy aptitude = the *actual* running style's own grade),
strategy, mood (`motivation - 3`, game 0-5 to app -2..2), learned skills, hint levels, and the
SP budget. Aptitude numbers are the game's `ProperGrade` enum, 1=G to 8=S. The import line
names the course whose grades it used, and changing the course afterwards does not rewrite
them, as for a roster or race import. The career section then offers one click to apply the
new course's grades from the same raw grades, while Uma 1 still has the career's outfit and
surface and distance still match the applied letters. The `aptitudes` field is plain JSON
with both the raw grades and the applied course, so a saved career can restore the offer.
The merged uma goes back through
`validateAndParseUmaJson`, so a bad value cannot reach the sim.

The keys differ per format. The dump reads `character.cardId`, `character.limitBreakCount`,
`stats`, `aptitudes.runningStyle` with its `style*` grades, and `skillPoint`. The snapshot is
the game's own state object, so it reads `card_id`, `rarity` (the limit-break count), `wiz`,
`race_running_style` with the `proper_running_style_*` grades, `skill_point`, and owned skills
from `skill_array`. The dump's `character.charaId` names the character, while a snapshot's
`single_mode_chara_id` is the career's own row id, so the snapshot takes the character from the
outfit id.

Hint levels follow what each writer can see:

- **Dump, per skill**: `skillTipsObserved[id].tipsDiscount` first (the discount the game applies
  to that skill, and this door is not subject to the writer's list cap), the rows' `HintLv`
  second. Its `skillHints` table is keyed per (group, rarity) and its walk caps at 48 items, so
  it is only used to report truncation: spreading one entry over a whole group would invent
  levels for the other rarity tier, which the game tracks separately.
- **Snapshot, per tier**: `skill_tips_array` is `[{group_id, rarity, level}]`, the game's own
  hint table, and a tier is the unit the game prices, so its level goes onto every skill of that
  group and rarity (`skill_meta.json` names the group, `skill_data.json` the rarity), except the
  ones the game never sells, such as a racecourse ×.

An import fills Uma 1, and so does **Open in Compare** on a finished build, so Uma 2 is never
touched. While Uma 1 still holds the opened build, the optimizer keeps working from the uma the
build was made for (`openedBuild` in `app-v2.tsx`), so another run doesn't count the build's skills
as learned.

An import replaces the career's hints and the uma's Fast Learner instead of merging, so one
career's discounts never carry into the next. The user's own hint levels are parked at the import
and return when the career is parked or cleared. A file that can't tell about Fast Learner clears it.
The optimizer's Fast Learner switch shows and sets Uma 1's value, including the opened build, and Undo of an import restores the earlier value.

The candidate pool differs for the same reason. A dump limits it to its `IsGet≠1` rows that the
app can offer. A snapshot carries no offer list, so the pool is rebuilt from the two things that put
a skill on that career's skill screen: the families its `skill_tips_array` names (a hinted tier also
sells the tiers under it, since the upgrade takes the lower ones with it), and the skills the outfit
itself brings, from `umalator-global/career-card-skills.json`, up to the snapshot's awakening level
(`talent_level`; a file without it keeps every rung and says so). Both paths drop what that career has
learned and what `umalator-global/career-unbuyable.json` lists (skills the game never sells,
`skill_data.grade_value < 0` in `docs/master.mdb`, both regenerated by
`umalator-global/build.mjs`). Verified on one real URA career: the pool its turn 78 snapshot builds
is the same 66 skills its Hachimi dump reported. Either way the pane notes what it could not read.

Ignored on purpose: `acquiredSkills.items` (the writer's walk of that runtime class yields empty
objects, and `IsGet=1` rows are the real list), `raceEvaluations` (per-NPC bond entries whose
`ObscuredBool` fields serialize as `"<obscured …>"`), `skillMasterNames` (only filled by a
different capture door), `scenarioId`/`routeId`/`entryProgramId` (career context with no
verified mapping onto an app course), and in a snapshot the race history, the support-card and
fan-club state, the training levels and `live_data_set`.

### Optimizer state, hints and results

The optimizer pane keeps its settings, last finished or stopped run, career import and the
app's hint levels in localStorage. `v2/optimizer-store.ts` writes one versioned record
(`umalator_v2_optimizer`) and a version 2 hint record (`umalator_v2_skill_hints`) holding the
user's own map and the career's parked map, validates both on load, drops old, corrupt or
foreign data and filters skill ids missing from the current tables. A version 1 hint record
migrates: with a saved career its active map becomes that career's map, else it becomes the
user's own. A saved result carries the uma, the settings it ran with, `setupKey` and when it
ran. A measured record was about 12 KB. A record past 300 KB keeps the settings and drops the
run instead. Writes happen when a run ends and on settings the user edited in this pane (400 ms
debounce), and a failed save is ignored so it never breaks a run. The record and hint record
are shared across tabs: a tab writes optimizer settings only after its own pane edit or run,
and hints only after its own hint edit, so a tab that only changes mode or uma does not
overwrite what another tab saved. Each tab keeps showing the state it loaded.

A career import belongs to its outfit. When Uma 1 holds another outfit the career is parked
instead of cleared, and returning to that outfit brings the career, its pool, blocked skills,
hints and budget back. The pane keeps its own SP budget for outfits without a career. The
career's budget is capped at the optimizer's 20,000 SP limit and a career budget edit belongs
to that career. Import career and Clear career sit at the top of the optimizer pane, above the
setup form. Clear career drops the career's pool limits, SP budget and hints, keeps Uma 1 as it
is, and shows Undo. Undo restores the career, both hint sets and any link hint overlay, or keeps
the career parked when Uma 1 holds another outfit. Importing another career drops the previous
career's hints until Undo restores it, while the user's own hints stay parked and return. The
Skill chart and Optimizer share the active hint map: an edit updates the career's map while its
outfit is shown and the user's own map otherwise. Fast Learner lives on the uma, so swapping
outfits does not carry it across. A career import's Undo restores the previous uma, both hint
sets, the previous career (pool, budget, summary, aptitudes), Fast Learner and opened build.
Reset, Swap and build loads undo with the career and its hints when the outfit returns. Share
links carry the shown hint map. A link never changes the saved career hints: while its Uma 1 has
the career outfit the link's hints show on top, and they drop when the outfit changes so the
career's own hints return.

Runs keep the shown results until the new run produces results, including when it stops or fails
first. Cross-mode prompts use the ids `stop-optimizer`, `stop-compare`, `stop-skill-chart`,
`stop-team`, and ask unless that prompt is dismissed or the run is under 5 s old. Own STOP
ignores the first 500 ms. One queued run waits for the active run, reads settings when it starts,
and preflight runs before stopping another run. The optimizer leave warning uses
`leave-during-run` and `undismissPrompt`. Forced positions do not mark results outdated. Stage G
buying-nothing and cheaper statistical-tie lines stay as measured. Stopped-run partial lines stay
tied to the results shown.

Run controls live in `app-v2.tsx`, reveal in `v2/run-view.ts`, the pane uma in `v2/uma-brief.tsx`,
course labels and nearest courses in `v2/track-choice.ts`, and pool filtering in
`v2/optimizer-pool.ts`. `welcome-intro` dismisses the intro for good. Unknown or empty presets and
unreadable links leave the setup alone and show a short notice. Tests: `npm run test:track` and
`npm run test:ui-fixes`.

### Fields, Team mode and race import

The **Edit field** button in front of the Field select opens `v2/team-modal.tsx`: make, duplicate,
rename and delete fields, set the field size, and lay out its gates in rows of 3 (one
cell is the tested uma). Picking a runner focuses its editor and scrolls it into view if needed
(instant with reduced motion). **Back to grid** scrolls to the chosen cell and focuses it.
The modal also holds the Gate (Fixed / Random) and Layout (Separate races / Head-to-head) switches,
which are the same settings as the header's. Layout applies to Compare only. The skill chart and the
optimizer race the Separate races layout (stored as `mob`).

There are two built-in fields in `mob-presets.json`: `bare` (the default runners with no skills) and
`default` (their uniques as the inherited `9xxxxx` versions, Front Runner Savvy ◎ on the Nige
runners, all 8 distance ◎ corner and straightaway skills, and Divine Speed ◎ (202551) on everyone).
Both fields run 1600 speed, 2000 stamina, 1200 power, 1200 guts and 1200 wisdom.

- **Storage**: `v2/team-presets.ts`, localStorage key `umalator_v2_team_presets`. A team keeps its 8
  runners as `UmaState`s (`v2/uma-state.ts`), so a runner is edited with the uma panel or picked from
  the My umas tab (`v2/umas-hub.tsx`: saved builds and the game roster behind one switch, in their
  `pickLabel` mode). The selected field is a built-in key from
  `mob-presets.json` or `team:<id>`.
- **Engine mapping**: `teamToMobPreset` runs each runner through `toGlobalSimRunner`, like the tested
  uma: the unique skill at its level, every other skill at `MEASURED_SKILL_LEVEL`, and skills the
  engine table lacks are left out and counted. Built-in presets keep their own data (skill ids as bare
  strings, which the engine reads as level 1), so a duplicated built-in races its skills at the
  measured level. `buildMobField` keeps the converted runners' fans and career wins only when the
  field carries them, so a custom field and the tested uma reach the engine with the same scaling
  inputs, while built-in fields keep their old request bytes.
- **Field size**: a field races 2 to 18 umas, the tested one included (`MIN_FIELD_SIZE` and
  `MAX_FIELD_SIZE` in `engines/globalsim/mobs.ts`, 18 is the game's own limit). The size is the
  field's runner count plus one (`fieldSizeOf`), never a setting of its own. The Field size select
  (`resizeField`) fills new slots from the default runners, and on a built-in field it makes a copy.
  `FIELD_SIZE` (9) is only the built-in field size. Team mode has its own S umas per team and K
  teams per race, with S × K at most 18. A gate past the field's last one is clamped to it. A
  race of 18 takes about twice as long as one of 9.
- **Grid vs engine**: mobs fill the free gates in preset order (`buildMobField`); head-to-head puts
  Uma 2 in the gate after yours, and runner 8 sits out. `gridCells` draws exactly that, and
  `swapCells` reorders the runners so a swap moves only the two cells. `npm run test:team` checks
  both against the field builders. A swap is a tap on a cell, then Swap, then a tap on the other,
  or a drag from one cell onto the other (a mouse drags after 6px, a finger after a 280ms press, and
  the dialog body scrolls near its edges). Both go through `canSwap`/`swapCellsAB` in
  `team-modal.tsx`.
- **Share links** carry a field's runners (`FieldSettings.team`), since the field exists only in the
  sender's browser. On load, a saved field with the same runners is reused, else one is added.

**Team mode** (`v2/team-pane.tsx`, the fourth mode) races saved teams against each other. Its teams are
their own saved list (`v2/league-teams.ts`, localStorage `umalator_v2_league_teams`), not fields. "Add
from field" previews the split: field runners in order, teams of the current umas per team (S),
later runners out. Fields with fewer than S runners are disabled with the count. Confirming adds
"Field · Team N" teams, ticks them while the format allows, and Undo removes them and restores
ticks. Compare's gate setting and old team tags do not affect it. A team holds 1 to 9 umas, and the
list survives reloads and other tabs. Format: S umas per team (1 to 9) and K teams per race (2 to 18),
with S × K at most 18 umas. Changing one lowers the other when needed and says so. Teams can hold more
umas than S (the extras sit out) or fewer (the card says what is missing and offers to add umas). New
and duplicated teams tick themselves while fewer than K teams are ticked. Tick at least K teams to run.
Every group of K ticked teams is a lineup, up to 1,000 lineups and 2,200,000
races. Each lineup races the chosen races per lineup (default 500) on the current course and conditions,
with seed-derived gates. `engines/globalsim/league-run.ts` builds each race through the adapter with
`teamId` per team and `fieldRecord: true`, so every runner's place and skill activations are counted.
Each lineup plans up to 50 gate arrangements and splits its races round-robin across them. The job
list visits each arrangement across every lineup before the next arrangement, keeping a lineup's
chunks together, so an early stop still covers all ticked teams. Each
seed-derived shuffle supplies up to three rotations before a fresh shuffle starts, so a lineup samples
many independent orders while each shuffle still rotates gates. Team order rotates by lineup and the
player slot by arrangement, so holding that slot gives no edge.
`engines/globalsim/league.ts` is the pure maths: lineups, gate shuffle, arrangements, team rotation,
per-race tallies, win rate with a Wilson 95% interval, average place of each team's best runner and of
all runners, head-to-head shares between teams, and the last-run comparison. A team with no races shows
a dash for its win rate. Until the next run, the results carry the same outdated notice as Compare when
a ticked team, course, conditions, format, races or ticks change. Renaming a team or auto-rerolling the
seed leaves them current. Head-to-head cells are coloured only when their Wilson 95% interval clears 50%. Results show standings and
each team opens to its umas with `RunnerRow` and `RunnerDetails` (`v2/compare-details.tsx`). The drawer
in Team mode edits a team's name, each uma, or fills an uma from Umas. Team share links use `u2` and
carry the format, races per lineup and ticked teams. Old Compare Team-layout sessions and links open as
three teams, reuse saved teams with the same umas, tick them, set 3 and 3 and fall back to the mob
layout. Tests: `npm run test:league` (maths, storage, job builder) and `npm run test:league-acceptance`
(real wasm races, deterministic gates, player-slot parity and identical teams within the 99% interval).

**Field records and runner details.** A request with `fieldRecord: true` (stripped by the worker
before preparing) makes each seed's compact record carry `field: [{finishOrder, skillActivations}]`
per horse, built in Rust by `run_compact_field` (wasm and the native addon) or by the JS
`extractCompact(..., true)` fallback. `compact-parity.test.ts` checks they agree. The GPU group entry
(`run_compact_groups`) has no field block, so the pool never packs such jobs across setup keys, and
the worker runs any packed part that asks for it on its own. The native addon must be rebuilt to have
it, else the sim-server lane uses the fallback. `engines/globalsim/field-stats.ts` tallies placings
and skill activations. Compare keeps the two umas' own tallies in every layout. In head-to-head the card
and details count both mirrored races per seed for placings, matching the place bars. Skill activations
keep the primary-race count, the details show share of that many races, and the note's title says head-to-head counts skills in one race of each mirrored pair. The engine's kakari rushing event is not a skill and stays out of the tallies. Only compact Compare
jobs ask for field records (`fieldRecords: true`, part of the setupKey), and they keep one tally per
field runner in field order. The representative full runs, the skill chart and the optimizer never
ask. Field records cover the first 20,000 samples (`FIELD_RECORD_SEED_LIMIT`), and later samples run
ordinary jobs.
Team mode keeps one tally per team runner across every lineup the team raced, sized to the real field.
`v2/compare-details.tsx` shows Compare's two builds with Win / Podium / Top 5, exact placings and
skill activation rates, then a by-style table and the runners with win rate, average place and
Details, and says which races and how many the numbers cover. It supplies `RunnerRow` and
`RunnerDetails` to Team mode.

**Full-field race stats card** (`results-pane.tsx` `GlobalSimStatsBlock`): ahead rates, ties (only when there are any), mean margin with its CI, full spurt rate, HP survival and rushing. Every compact record carries `hpEmptyPos`, the player's position on the first frame with no HP left, when HP ran out. `hp_empty_point` in `globalsim-wasm` builds it for the wasm, native and GPU lanes (all go through `compact_record`), and `hpEmptyPoint` in `metrics.ts` is its JS twin, which `compact-parity.test.ts` pins. The aggregate keeps a histogram of the whole metres still to run when HP ran out (`hpEmptyLeft1/2`), so the tile's "HP lasted to N m from the finish" (default 50, kept in localStorage `umalator_v2_hp_survival_m`) recounts with `hpSurvivalRate` without re-running. A record that says HP ran out but has no position (a native addon built before the field) is left out of that rate. Team mode reports its own standings and runner rows instead of this card. The per-uma card says HP never ran out, while the full-field tile names its threshold, HP lasted to N m. Ties in the margin histogram are neutral, even when a bin holds both sides. A stamina warning appears when at least half of an uma's races run out of HP with 100 m or more to go and full spurt is under 80%. It ends with Try more stamina or recovery skills, using both umas in one sentence when their numbers match. Results state the run's own samples, seed and paired setting. Changing samples, seed, paired seeds, builds, course, conditions or field marks them outdated, while an auto-rerolled seed does not. A stopped Compare run says Stopped at X of Y samples.

**Where a skill activates (Skill mode).** A compact record made with a `trackSkillId` also carries
`activationSpans`: `[start, end]` in metres for each activation of that skill, in order (an instant or
passive skill ends where it starts). `position_at` in `globalsim-wasm` and `activationSpans` in
`metrics.ts` are twins that `compact-parity.test.ts` pins, and records without a tracked skill are
unchanged. The GPU group lane builds its records inside `vendor/GlobalSim/gpu` and does not send the
field, nor does a native addon built before it. The chart row keeps the raw spans of its paired
error-free seeds (`globalsim.activationSpans`). `v2/skill-zone.ts` turns them into a histogram of the
starts (80 bins), zones of filled bins (holes of up to 2 bins
stay inside one zone, since a row can have as few as 25 races), and the median activation, which is always a real
one. `v2/skill-zone-view.tsx` draws the zone (violet) and the median (orange) over the track, plus the
key under it, which also names the blue and red lines in Skill and Compare. The lines come from one
race of the row's own 50-race run. The zone is hidden while the track shows another course than the
chart's. The text boxes of that race's skills are behind the Race skills switch, off by default, and
Compare always shows them. Tests: `npm run test:skill-zone`.

**Import race** (`v2/race-import.ts`, `v2/race-import-modal.tsx`; the My umas tab's saved builds and the
Team modal) reads one real race:

| Source | Recognised by | Extras |
|---|---|---|
| horseACT race export (`.json`) | `raceHorse[].responseHorseData` | the viewer's horse (`playerHorseIndex`), team, finishing order, `runningStyleEx` (Oonige), time of day |
| Hakuraku share link (`hakuraku.moe/racedata?kv=<id>`) | fetched from `hakuraku.moe/api/share/<id>` (CORS `*`); `raceHorseInfo` is a JSON string | none of those: the user marks their horse, Oonige comes from Runaway (`202051`) |

Both carry the game's `race_horse_data` per horse, which maps like a roster uma
(`decodedUmaToUmaState`, aptitudes for the race's own course), plus stars from `rarity`, the unique
level from its skill row and mood from `motivation - 3`. Skills Global lacks are left out of the
uma and named per horse in the list, and again in the notice after saving or using the race. The game's ground names are off by one from
the English labels: `Good`, `Soft`, `Hard`, `Bad` are the app's GroundCondition 1 to 4 (Firm, Good,
Soft, Heavy). The season `CherryBlossom` is season 5, which the engine calls Sakura. The picked
horses can be saved (**Save builds**) to a folder named after the race. Only ticked horses are used. The footer
button says **Make 3 teams** or **Use as field**, disabled with the missing count when ticks fall
short. **Make 3 teams** (Champions Meeting, three trainers tagged by `raceTeams`) adds three ticked
Team mode teams. **Use as field** makes the ticked rivals a field in gate order. Both can load your
horse into Uma 1 and apply the race's course and conditions, keeping gates when the ticked set fills
gates 1 to N. Any race of up to 18 horses makes a field of its own size. Undo removes added teams or
the field and keeps "Race loaded as N teams." or "Race loaded as a field." plus left-out skills.

Field ids are checked with `isBuiltinField` (own keys of `mob-presets.json` only), never `id in
mobPresets`, since a link or session could otherwise name `__proto__`. Tabs share the field list
through the `storage` event, so one tab's write doesn't drop a field another tab made.

### URL State Features (V2)

**Hash-based State Serialization:**
- Copy link button generates shareable URLs
- Serializes: course, conditions, samples, mode, uma1, uma2, skill hints, and the field settings with
  the runners of a custom field. Team links also carry the format, races per lineup and ticked teams
- Format: `v2/share-link-codec.ts`, a bit stream with a CRC-16, written as `u1` plus base64url for
  every mode except Team, and as `u2` plus base64url for Team links. The last character is always a
  letter or digit, because chat apps drop trailing punctuation from links
- Example: `https://john-unowen.github.io/Yet-Another-Umalator-Fork/#u1...` for other modes and
  `#u2...` for Team
- **Append-only**: links store positions in the codec's lists (strategies, aptitudes, layouts, modes,
  built-in fields), so new entries go at the end. Skill ids are stored as numbers, never as positions in
  a data file. Any other format change needs a new version digit, with the `u1` reader kept and `u2`
  added for Team
- `serializeStateToHash` reads its own link back and compares it with the state. If the format can't hold
  the state, it writes gzip JSON (or plain base64 when CompressionStream is missing), so a link never
  loses anything
- Two older formats must stay readable: `H4sI...` (gzip JSON as base64, percent-encoded or not) and
  `~...` (base64 JSON, from browsers without CompressionStream)
- Every format goes through the same validation in `deserializeStateFromHash`. Old Compare Team-layout
  links in all three formats open as three Team mode teams
- Tests: `npm run test:share-link`, with links of all three formats pinned as literals, plus a u2
  Team link

**Preset Parameter:**
- `?preset=X` parameter for quick race loading
- Example: `https://john-unowen.github.io/Yet-Another-Umalator-Fork/?preset=8`
- Loads Champions Meeting/LoH event settings
- Takes priority over hash-based state
- Unknown or empty preset values leave the setup alone and show a short notice
- Unreadable old links and damaged new links leave the setup alone and show a short notice

**Opening a link over your own setup:** `v2/previous-setup.ts` keeps the whole previous setup
(course, conditions, both umas, field settings, hint sets, mode, samples, team format and ticks)
in its own key `umalator_v2_previous_setup` before the link applies, then offers "Loaded a shared
setup." with "Restore mine" through `UndoNotice`. A backup saved in the old flat hint form still
loads and restores its hints into the active set. Restore mine brings back the previous hint
sets, while the career, its budget and the optimizer record stay as they were before the link.
The offer stays across reloads until it is used or closed, never times out, and is not made
when the previous setup was the untouched default or already equal to the link's. Opening a
second link keeps the first stored setup. A transient notice that replaces the share offer
leaves the backup in place, and the offer comes back when that notice is undone, closed or
times out. Only Restore mine or the share notice's X clears the backup. Restoring it leaves
fields and teams the link added in storage and does not duplicate them.

### Saving, Undo and confirm prompts

- `v2/dismissed-prompts.ts` keeps prompts the user chose never to see again in the one key
  `umalator_v2_dismissed` as `{promptId: true}`. Ids are stable, unknown ids are kept when writing,
  and a blocked, full or junk value falls back to this page's memory. The settings dropdown and the
  phone's More sheet have "Show dismissed messages again", disabled with nothing dismissed.
- `v2/components/ConfirmDialog.tsx` is built on `Modal` with a "Don't ask again" checkbox saved
  only on confirm. Its `useConfirmPrompt` hook runs the action at once when the prompt is already
  dismissed. Focus starts on Cancel for a danger prompt, Escape cancels, and focus returns to the
  opener. Native `confirm()` and `alert()` are gone, and the only browser dialog left is the
  leave-page warning. Deletions of a saved build,
  folder, field and team use this dialog, and shrinking a field can use it. Every one of those
  deletions and a field shrink shows Undo whether or not the prompt ran. Undo restores only that
  record into the current list: a build keeps its data, saved time, memo and folder, a folder keeps
  its order and gets its remaining builds back, a field keeps its id and selection, and a team
  keeps its id, position and tick. Undo for Use as field or Make 3 teams removes the field and teams that action
  added from the current lists. Roster removal also offers Undo.
- `v2/components/UndoNotice.tsx` shows one notice at a time, with an action button and a close X,
  `role="status"`, 12 seconds for small edits (paused while hovered or focused) and no timeout
  for a loaded share link. A persistent notice replaced by a transient one stays stored and returns
  when that notice is undone, closed or times out. `onClose` runs on the action, X or timeout, never
  on replacement. The notice sits above the phone's bottom bar and RUN, and
  moves to the top of the screen while a dialog is open. The copied-link
  notice stacks above the Undo notice, so it never covers its action. Race import puts its
  left-out sentence in the Undo notice text, naming the loaded field or the count of teams.
- Portaled dialogs, notices, menus, tooltips and help cards render into the theme root through
  `v2/components/portal-root.ts`, so they inherit the light, dark, glass and colour palette classes
  and tokens. Theme classes and `color-scheme` also sit on `document.documentElement`, so the page
  root, scrollbars and native controls follow the theme. Menus stay in the viewport and keep the
  trigger's zoom (`v2/components/menu-fit.ts`). A menu opened by keyboard takes focus, arrows move
  through it, and Tab or Escape returns to its trigger (`v2/components/menu-keys.ts`). Escape closes
  an open menu before the dialog under it (`v2/components/escape-layers.ts`). One hover tip or help card opens at a time, and
  tooltips close on scroll, click, Escape and unmount and ignore touch. Escape closes the uma drawer
  and phone More sheet after dialogs, menus, selects and tips, then focuses the opener. On screens
  up to 1024 wide and 520 tall, the header scrolls and the phone bottom nav keeps RUN reachable.
  There the nav replaces the header's RUN and the UMA side tab, the run chip sits above the nav, and the
  uma drawer covers the header.
  Import race's Options box sits above the horse list with the normal gap below it.
- Every Uma 1 or Uma 2 replacement (load, paste, JSON import, career import, Open in Compare,
  Copy, Reset, Swap, Reset both, and the optimizer's Use the uma from this run) goes through
  `applyUmaChanges` in `app-v2.tsx`, which names the replaced uma ("Uma 1 replaced.") and
  restores the exact previous uma. For a career import it also restores both hint sets, the
  previous career, Fast Learner and opened build. Compare's Copy buttons in each uma header copy the
  full build, forced skill positions included, with Undo when the target changes. No notice appears when the slot held the default
  uma or the same build. `v2/components/SaveBuildDialog.tsx` suggests a free name ("Name 2"), says inline when
  a name is used, turns Save into Replace, and Undo restores the old build with its folder and
  notes through `v2/saved-builds.ts`. A new save shows `Saved "Name".` with Undo that removes it
  unless it changed. Picking an existing build in the Save menu saves in one click with the replaced
  notice and Undo, and shows the storage error if the save fails. Saved build cards show running
  style and skill count, have Rename and folder Rename actions, and search matches build, uma and
  folder names. Loading shows `Loaded "Name"`. Rename keeps data, memo, folder and saved time. Used
  names offer Replace with Undo for both records. The Load menu lists the 5 newest builds plus All
  saved builds and has no delete buttons. Deletes stay in the saved list with confirm and Undo.
- `v2/session-sync.ts` merges two tabs' session edits in whole units: uma1, uma2, samples, mode,
  field and team each move as one value, and course, preset, ground, weather, season and time move
  together. No value nested inside a uma or field is merged. A tab shows only changes made by its
  own actions: storage events never adopt the other tab's session and a save never applies the
  merged result. Only units this tab changed since its own last saved or loaded state are written
  over the stored session. A tab with no edit never writes. A hidden clean tab never writes an
  older session over a newer one. Each tab draws its own automatic seed, and an automatic seed
  alone is not an edit and does not overwrite another tab's field. The session saves on `pagehide`
  and when the tab goes hidden, and saved-build notes save on blur, when the tab hides and when the
  Saved builds view unmounts. Debounced saves take the Web Lock `umalator_v2_session_save`, so two tabs
  that save at the same moment merge instead of overwriting each other. When storage rejects a
  session write, a warning says so and clears once a later save works. Blocked storage must not
  blank the page: all direct `localStorage` reads and writes on the load path catch, including the
  language in `components/Language.tsx`.

### `CC_GLOBAL` (Global-only app)

The JP simulator variant was removed. Every simulator build defines `CC_GLOBAL: 'true'`
(`umalator-global/build.mjs` for esbuild, `umalator-global/v2/vite.config.ts` for Vite) and
reads the Global/English data files in `umalator-global/`.

The flag is still read by shared code, so components keep compiling both ways: skill level
labels in `components/SkillList.tsx`, regional default stats in `components/HorseDefTypes.ts`,
the language storage key in `components/Language.tsx`. The JP skill visualizer
(`skill-visualizer-jp/build.mjs`) is the one remaining build with `CC_GLOBAL: 'false'`.

**See [.claude/UMALATOR-GLOBAL-MAPPING.md](.claude/UMALATOR-GLOBAL-MAPPING.md)** (historical
reference): it describes the retired `umalator/` (JP) build layout that the old Global v1 build
aliased into itself.

### Data Files

**Game Data:**
- `docs/master.mdb`: Global master.mdb, the source of truth for what's in-game on Global (pulled from MEGA)
- `uma-skill-tools/data/skill_data.json`: JP game skill definitions
- `uma-skill-tools/data/skillnames.json`: JP skill name translations
- `uma-skill-tools/data/course_data.json`: JP race course definitions
- `umalator-global/skill_data.json`: Global/English skill definitions
- `umalator-global/skillnames.json`: Global/English skill names
- `umalator-global/course_data.json`: Global/English course data
- `umalator-global/not-in-game.json`: Auto-generated list of fast-forwarded skills/outfits (built from master.mdb diff)
- `umalator-global/career-unbuyable.json`: Auto-generated list of skills the skill screen never sells (`skill_data.grade_value < 0` in master.mdb), kept out of a career snapshot's skill pool
- `umalator-global/career-card-skills.json`: Auto-generated list of the skills each outfit brings into a career (`available_skill_set` by `card_data.available_skill_set_id`), as `[skillId, need_rank]` pairs (need_rank 0 is always offered, 2-5 needs that awakening level), added to a career snapshot's skill pool
- `umalator-global/evolved-skills.json`: Auto-generated map of each evolved skill to its outfit, rank and base skill (`skill_upgrade_description`, base = the outfit's awakening skill at that rank)

**Metadata:**
- `skill_meta.json`: Metadata about skills (root directory)
- `umas.json`: Uma character data (root directory)
- `icons.json`: Icon mappings (root directory)

**Uma Presets:**
- `uma-skill-tools/tools/nige.json`, `senkou.json`, `sasi.json`, `oikomi.json`: Default horse parameters for different racing strategies

### Data Generation Scripts

**JP Version (Perl scripts):**
- `make_skill_data.pl`: Generates skill_data.json from master.mdb
- `make_skillnames.pl`: Generates skillnames.json
- `make_course_data.pl`: Generates course_data.json
- Root directory: `make_skill_meta.pl`, `make_uma_info.pl`, `extract_resource.pl`

**Global Version:**
```bash
cd umalator-global

# Windows
update.bat [path-to-master.mdb]

# Linux/Mac
perl make_global_skillnames.pl /path/to/master.mdb > skillnames.json
perl make_global_course_data.pl /path/to/master.mdb courseeventparams > course_data.json
```

Requires Perl with `DBI` and `DBD::SQLite` modules.

**There is no `make_global_skill_data.pl`**: it does not exist in this repo or upstream.
The JP `uma-skill-tools/tools/make_skill_data.pl` does run against the Global mdb, but it
predates the current schema: it emits only `modifier`/`target`/`type` per effect, so its
output **drops `scaling`** (which `RaceSolverBuilder.ts` reads), plus `wisdomCheck` and
`tags`. Don't regenerate `skill_data.json` with it. See "Keeping skill_data.json in sync"
below.

### Keeping skill_data.json in sync

`umalator-global/skill_data.json` is a **JP superset** (~1530 entries): ~680 skills live on
Global, plus ~850 fast-forwarded from JP. Two rules follow from that:

1. **Never *replace* it wholesale from the Global mdb**: that wipes the fast-forwarded JP
   entries, which are the point of the superset.
2. **But it does need periodic *merging*.** For skills already live on Global, `master.mdb`
   is authoritative, and Cygames rebalances them. `tools/fast-forward-global.ts` only ever
   ADDS entries (see its `existingIds` guard), so it can never refresh a skill it already
   imported. Left alone, live-skill definitions freeze at whatever they were on first import.

   This is not hypothetical: by 2026-07-30, **79 Global-live skills** had conditions that
   disagreed with `master.mdb`. For example `100051` Lights of Vaudeville still carried the JP
   definition (`is_finalcorner==1&corner==0&order_rate<=30&behind_near_lane_time_set1>=1`)
   where Global is simply `remain_distance<=300`.

**The correct operation is a merge:** take the current definition for every skill live in
`docs/master.mdb` and leave every JP-only entry untouched. Two things to preserve when doing it:

- `make_skill_data.pl`'s `patch_modifier()` deliberately multiplies ~23 scenario-skill IDs
  (`210011` to `210291`) by **1.2**. Re-apply it, or those magnitudes silently drop ~17%.
- Match the file's existing format (tab indent, original top-level key order) or the diff
  becomes unreviewable whitespace churn.

`tools/skill-drift.ts` **detects this drift and does the merge**: `npm run check:skill-drift`
compares every skill present in `docs/master.mdb` (rarity, precondition, condition, duration,
duration scaling and effects with their scaling, the 1.2 patch applied) and prints
`⚠️ [STALE DATA] N Global-live skill(s) no longer match master.mdb` plus each id and field.
JP-only entries are never compared. It also reports `[MISSING]` for every skill an uma can
have on Global that the file lacks (`disable_singlemode = 0` in the mdb, plus uniques, inherited
uniques, awakening and evolved skills, which the mdb marks 1): Sun's Blessing
(210262) and Sea's Blessing (210272) went unnoticed that way until 2026-12-01, because every
other check only looks at ids already in the file. `npm run check:skill-drift -- --fix` rewrites
the drifted skills from the mdb, keeping their `tags` and `wisdomCheck`, the file's format and
each skill's own choice of writing `durationScaling: 1`, and adds the missing ones from their
mdb rows (`tags` from `tag_id`, `wisdomCheck` from `activate_lot`, which agree on every live
skill). `build.mjs` then names a new skill from the mdb's text_data. `fast-forward-global.ts` prints the same
report but never rewrites. Everything here reads the mdb with Node's built-in `node:sqlite`,
so the `sqlite3` CLI is not needed. `npm run test:skill-drift` checks that planted drift is
caught and that the merge puts the shipped file back byte for byte.

### Updating Global master.mdb

The Global `master.mdb` (SQLite database extracted from the game client) is the source of truth for what skills, characters, and courses are currently in the Global version. It is stored at `docs/master.mdb`.

**From the installed game (the usual way):** the client keeps its own copy current on every
patch, at `Steam/steamapps/common/UmamusumePrettyDerby/UmamusumePrettyDerby_Data/Persistent/master/master.mdb`.

```bash
npm run data:update                 # copy it in, merge skill_data.json, regenerate, test
npm run data:update -- --commit     # same, but commit to a data/game-<date>-<hash> branch off master
```

`tools/update-game-data.mjs` copies the game's mdb to `docs/master.mdb`, runs
`check:skill-drift --fix`, rebuilds the engine supplement (`tools/globalsim-supplement.mjs`), runs
`umalator-global/build.mjs` (not-in-game, new outfits in umas.json, the umas.json and skillnames.json names, the career files,
evolved-skills.json) and the skill-drift and career-import tests. It does
nothing when the mdb has not changed. It refuses a game mdb that lacks skill or card ids the
current `docs/master.mdb` has, since that is an older client and would rewrite the data
backwards (`--force` overrides). It backs up the data files before changing any, and a failed
step puts them all back, so a scheduled run never wedges on its own leftovers. `--mdb <path>` (or `UMA_MASTER_MDB`) points it at another
install, and `--force` reruns anyway. With `--commit` it builds the commit through a scratch
index and puts the checkout's files back, so the current branch is never touched. It needs the
data files to match `master` first, and skips an mdb that already has a branch. It never pushes:
merging the branch into `master` is what deploys it.

`tools/schedule-game-data.ps1` registers a Windows scheduled task, "Umalator game data update",
that runs `--commit` daily at 06:00 and logs to `umalator-data-update.log` in the local app
data folder. `-Remove` unregisters it.

The daily `sync-upstream-data.yml` still pulls alpha123's copy of the same data as a fallback.

**Pull the latest DB from MEGA (upstream's way):**
```bash
./tools/pull-master-mdb.sh          # Download latest from MEGA → docs/master.mdb
./tools/pull-master-mdb.sh --check  # Check if a newer version is available
```

**Prerequisites:**
- `brew install megatools`
- `~/.megarc` with MEGA credentials:
  ```
  [Login]
  Username = your@email.com
  Password = yourpassword
  ```

After pulling a new DB, rebuild to update the not-in-game filter:
```bash
cd umalator-global && node build.mjs
```

### Not-In-Game Filter

The build generates `umalator-global/not-in-game.json` listing skills and outfits that exist in our data files but aren't in the Global game yet (fast-forwarded from JP). The UI uses this to show a "Not in game" badge and allow filtering.

**How it works** (in `generateNotInGame()` in `umalator-global/build.mjs`):
1. Diffs `skill_data.json` and `umas.json` against `docs/master.mdb`, read with `node:sqlite`
2. If `master.mdb` is unavailable (e.g. a CI run without the DB), the committed file is left alone

**UI usage**: Skills filter in `v2/skills.tsx`, uma panel in `v2/uma-panel.tsx`, skill charts in `v2/skill-chart-pane.tsx`

### Fast-Forwarding Characters from JP

To add a character/outfit that exists in JP but not yet on Global:

1. **Find the JP master.mdb**, typically at `docs/master(1).mdb`

2. **Extract outfit data** from the JP DB:
   ```sql
   -- Aptitudes (short,mile,mid,long,nige,senkou,sashi,oikomi,turf,dirt)
   SELECT proper_distance_short, proper_distance_mile, proper_distance_middle,
          proper_distance_long, proper_running_style_nige, proper_running_style_senkou,
          proper_running_style_sasi, proper_running_style_oikomi,
          proper_ground_turf, proper_ground_dirt
   FROM card_rarity_data WHERE card_id = <outfit_id> AND rarity = 5;

   -- Growth rates
   SELECT default_rarity FROM card_data WHERE id = <outfit_id>;

   -- Awakenings (skill IDs unlocked at each rank)
   SELECT skill_id FROM available_skill_set
   WHERE card_id = <outfit_id> ORDER BY need_rank, id;
   ```

3. **Add to `umalator-global/umas.json`**:
   ```json
   "<chara_id>": {
     "outfits": {
       "<outfit_id>": {
         "aptitudes": [short,mile,mid,long,nige,senkou,sashi,oikomi,turf,dirt],
         "awakenings": ["skill1", "skill2", ...],
         "epithet": "[Epithet Name]",
         "rarity": 3,
         "strategy": 1
       }
     }
   }
   ```
   - **Aptitude values**: 1=G, 2=F, 3=E, 4=D, 5=C, 6=B, 7=A, 8=S
   - **Strategy**: 1=Nige, 2=Senkou, 3=Sashi, 4=Oikomi (based on highest aptitude)
   - Keep keys sorted numerically

4. **Add skills to `umalator-global/skill_data.json`**: extract them from the JP `skill_data` table

5. **Add skill names to `umalator-global/skillnames.json`**:
   ```json
   "<skill_id>": ["English Skill Name"]
   ```
   **Important**: Values must be arrays, not strings. The code does `names?.[0]`, so a bare string would return just the first character.

6. **Add character icon** to `icons/chara/trained_chr_icon_<uid>_<outfitId>_02.png`

7. **Rebuild**: `cd umalator-global && node build.mjs`. The new skills/outfits then automatically appear in `not-in-game.json`

## Adding Race Event Presets

Race presets (Champions Meeting, League of Heroes) live in `umalator-global/v2/presets.ts`.

### Finding Course IDs

```bash
# Find course ID by track and distance
jq 'to_entries | .[] | select(.value.raceTrackId == 10008 and .value.distance == 3000) | .key' umalator-global/course_data.json
# Returns: "10810" (Kyoto 3000m)
```

Track IDs (in `umalator-global/tracknames.json`): Tokyo=10006, Kyoto=10008, Nakayama=10005, Hanshin=10009

### Adding a Preset

The CM list is generated, not hand-edited: `generateCMPresets()` in `build.mjs` writes
`v2/cm-presets.generated.json`, which `presets.ts` reads. Race conditions come from the JP DB
(`docs/master(1).mdb`), run dates from the Global `docs/master.mdb`, falling back to the
hand-maintained `v2/cm-dates.json` for CMs the Global client does not know yet (a CM with no
resolvable date is skipped). Entries look like this:

```typescript
// Example: CM 8 - Sagittarius Cup (added January 2026)
{
  id: 8,
  type: EventType.CM,
  name: 'Sagittarius Cup',
  date: '2026-01-22',
  courseId: 10506,
  season: Season.Winter,
  ground: GroundCondition.Good,
  weather: Weather.Sunny,
  time: Time.Midday
}
```

So adding a future CM normally means adding its `"id": "YYYY-MM-DD"` entry to
`v2/cm-dates.json` and rebuilding.

**Parameters:**
- **id**: CM number (unique, this is the key into the JP and Global schedules)
- **type**: `EventType.CM` or `EventType.LOH`
- **name**: Display name. The generator derives it from the CM number (CM 1 = Taurus)
- **date**: `'YYYY-MM-DD'`
- **courseId**: From `course_data.json` (e.g., 10506 = Nakayama 2500m inner)
- **season**: `Season.Spring|Summer|Autumn|Winter`
- **ground**: `GroundCondition.Good` (=Firm), `Yielding` (=Good), `Soft`, `Heavy`
- **weather**: `Weather.Sunny|Cloudy|Rainy|Snowy`
- **time**: `Time.Morning|Midday|Evening|Night`
- **confirmed**: `true` when the date came from the shipped Global schedule, `false` for a `cm-dates.json` prediction

**Note**: LOH events ignore ground/weather (always Firm/Sunny). Presets auto-sort by date.

## Security and Environment Variables

Feedback is off on this fork, so nothing below is configured on Pages. The sections are kept
as the reference for running the feedback + OCR stack somewhere. The drawer needs both
`VITE_DISCORD_WEBHOOK` (non-empty) and `VITE_ENABLE_FEEDBACK` not set to `'false'`. The committed
`umalator-global/v2/.env` pins `VITE_ENABLE_FEEDBACK=false`, so it stays hidden even with a
webhook set, until an override flips the flag.

### Environment Variables

**V2 uses environment variables for sensitive data:**

```bash
# .env.local (gitignored)
VITE_DISCORD_WEBHOOK=https://uma-tools-webhook-proxy.YOUR-SUBDOMAIN.workers.dev
```

**Setup:**
1. Copy `umalator-global/v2/.env.example` to `.env.local`
2. Fill in actual values
3. Never commit `.env.local` (already in `.gitignore`)

### Discord Webhook Proxy

**Architecture:**
- The client calls the Cloudflare Worker, which forwards to the Discord webhook
- Real Discord URL hidden from client-side code
- Worker adds metadata (IP, location, browser) to feedback

**Files:**
```
uma-tools-worker/
├── webhook-proxy.js    # Worker script
├── wrangler.toml       # Cloudflare config
├── .gitignore          # Ignore secrets
└── README.md           # Deployment instructions
```

**Deployment:**
```bash
cd uma-tools-worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put DISCORD_WEBHOOK  # Set real webhook URL
```

**Security Best Practices:**
- ✅ Real Discord webhook URL never exposed to clients
- ✅ CORS restricted (can be tightened to specific domains)
- ✅ Only POST requests allowed
- ✅ Payload validation prevents malformed requests
- ✅ Encrypted secrets via Cloudflare

## Modern Features

### Mobile Navigation

**Component:** `v2/mobile-nav.tsx`

**Features:**
- Bottom bar at 768px and below: Uma, RUN, More. Track and Mode stay in the header.
- More holds field controls and one closed Advanced disclosure for advanced and sim server settings.
- RUN shows a red STOP with a square icon in its own mode, or a waiting label while another run finishes.

### Velocity/HP Overlay

**Component:** `v2/velocity-overlay.tsx`

**Features:**
- Independent velocity/HP line toggles
- Pacer gap visualization (dashed lines)
- D3.js-based rendering inside RaceTrack SVG
- Responsive to simulation data updates

**Props:**
```tsx
interface VelocityOverlayProps {
  data: RaceSnapshot | null;
  courseDistance: number;
  width: number;
  height: number;
  xOffset: number;
  showVelocity?: boolean;  // Toggle velocity lines
  showHp?: boolean;        // Toggle HP lines
  showPacerGap?: boolean;  // Toggle pacer gap lines
}
```

### Easter Eggs

**Still In Love:**
- Type "STILL" anywhere (not in an input field) to trigger yandere mode
- Theme becomes bright red with subtle pulsing border effect
- Type "STILL" again to toggle off
- Reference to the "Still In Love" skill
- Files: `v2/app-v2.tsx` (keyboard listener), `v2/v2.css` (yandere theme)
- Gated by `CC_DEV`, so it is dead in the deployed build: the define is true only when
  `CF_PAGES_BRANCH=dev`, `CC_DEV=true`, or a dev server is running

## Simulation Limitations

The app runs a **full field**: the tested uma plus the field's mobs (eight in the built-in fields in `umalator-global/v2/engines/globalsim/mob-presets.json`, 1 to 17 in a custom one), so position, speed and HP traces and the finish margin come from a real race, not a solo run. Compare always uses paired random streams (both builds over the same seeds, `paired: true`), and the skill chart measures each skill against the baseline build. Its Win rate change column shows the net change in 1st-place rate (races gained minus races lost), with the gained and lost shares in the tooltip. The Races column gives the paired races behind each row, and a Mean cell with all margins zero says No effect in N races. A stopped chart says Stopped early and points to the Races column. Hide owned hides the owned skill and its lower tiers, not upgrades. Skill boxes on the track are not draggable. Forced skill positions in old sessions and links still load and re-share, are ignored by the engine and do not mark results outdated. A tie is a pair of bit-identical races: with paired random streams, a seed where the builds' difference never touches the race (a skill that does not activate, or two identical builds) finishes both races at exactly the same time. Compare shows its Ties tile only when a run has one. Compare takes up to `MAX_SAMPLES` (a million, in `v2/storage.ts`) samples and is the only mode that shows the header's Samples box. The skill chart has its own Races per skill setting (`umalator_v2_chart_races` in localStorage, default 200, capped at `CHART_MAX_SEEDS`). Counts of 50 or fewer run one round with every skill getting all the races. Above 50, every skill gets 25 races first and only skills that look useful get the full count. The setting stays out of share links. Phones show Name, Mean, Activation and SP cost in the chart and the rest in row details. Every row renders its cells, and a row skips re-render until its values, price, selection or expansion change.

The caveats below are inherited from the removed single-uma solver. They have **not** been re-validated against GlobalSim, so treat them as open questions rather than current facts:

- **Position keep**: not fully modeled in the classic solver (pace-down for non-runners only)
- **Order conditions**: assumed always fulfilled in the classic solver
- **Lane differences**: inner/outer lane distance differences not modeled by the classic solver
- **Skills with `accumulatetime` + probability distributions**: may activate earlier than expected

## Important Notes

- Course IDs: `uma-skill-tools/data/course_data.json` (JP) or `umalator-global/course_data.json` (Global)
- Skill IDs can be found using `skillgrep.ts -d` or from GameTora (with "Show skill IDs" enabled)
- The project uses "バ身" (bashin/horse lengths, 1 = 2.5m) as the unit for measuring distance gain
- Frontend apps use `CC_GLOBAL` flag (esbuild define) to toggle JP/Global variants
- Shared assets (`icons/`) sit at the project root and are published alongside the app. The app builds their URLs with `resolveBase()` in `components/base-path.ts`, from `CC_BASE_PATH` (the Pages workflow sets it from the repo name, local builds default to `/uma-tools`)

## Japanese-to-English Terminology

**See [.claude/HORSE-DEFINITION-FLOW.md](.claude/HORSE-DEFINITION-FLOW.md)** for horse data flow documentation: how `HorseState` (UI) converts to `HorseParameters` (simulation), default stats by region, and character data structure.

**See [docs/JP-GLOBAL-TERMINOLOGY.md](docs/JP-GLOBAL-TERMINOLOGY.md)** for the mappings between Japanese and Global English terminology: running styles, stats, mood, ground conditions, weather, seasons, the code enum values and their locations, naming traps (for example `GroundCondition.Good` = 良/Firm, not "Good") and the Global vs JP file split.

## Deployment

### Production Build

```bash
npm run build:all                   # = build:global (the v2 app)
node umalator-global/build.mjs      # esbuild bundles + regenerates the app's data files
npm run build:v2                    # Vite production build → umalator-global/v2/dist (what Pages deploys)
```

### Cache Busting

The app is the v2 Vite build, and Vite cache-busts it automatically: `vite build` emits
content-hashed filenames (`assets/index-<hash>.js`, `assets/index-<hash>.css`) and the generated
`index.html` references them. Nothing to bump by hand.

The one fixed-name output is the engine worker: `worker.rollupOptions` in `v2/vite.config.ts`
sets `entryFileNames: '[name].js'`, so `globalsim.worker.js` lands at the root of `dist/` and
reaches `_site` with the rest of the dist (the main bundle resolves it as `../globalsim.worker.js`).

The old v1 scheme (hand-edited `?v=YYYYMMDD[x]` version queries on `bundle.js`,
`bundle.css` and `simulator.worker.js`) is gone along with the classic app.

### GitHub Pages

**Workflow**: `.github/workflows/pages.yml`, on push to `master` or manual dispatch.

- Builds the wasm with PGO (`tools/build-wasm-pgo.mjs` on pinned nightly
  `nightly-2026-12-09`, with Ubuntu's clang and lld and `llvm-tools-preview`),
  the Vite app, and the runtime assets, then assembles `_site` =
  `umalator-global/v2/dist/.` + `icons/` + `ocr/` + `globalsim/` +
  `og-image-v2.png` + `.nojekyll`. The engine skill table
  (`globalsim/skills.json`) is built before the wasm build, which trains on it.
- `CC_BASE_PATH=/${{ github.event.repository.name }}` sets the asset prefix from the repo name,
  so a rename or a root-domain deploy needs no code change (`CC_BASE_PATH=''` = site root).
- The build reads one repository variable, `GOATCOUNTER_CODE` (`vars.GOATCOUNTER_CODE`), which
  turns on the page-view counter (`v2/analytics.ts`, gc.zgo.at). `VITE_DISCORD_WEBHOOK` stays
  empty, so the feedback drawer is hidden.

`ci.yml` runs on push and pull request: the engine's own `cargo test`, the wasm-vs-native byte
parity check on the PGO wasm build, the GlobalSim suites (compact-record parity and the full-spurt judge included),
`test:optimizer`, and the optimizer store, dismissed prompts, ui fixes, track (`test:track`), menus (`test:menu-fit`), session-sync, career import, imports, skill hints, team presets, league, league acceptance, share link, skill zone, lane plan, skill drift, mechanics, base-path,
data sync and `uma-skill-tools` suites. It does not run `test:optimizer:slow` or `test:roster`.

`sync-upstream-data.yml` runs daily and pulls the upstream game data. It pushes the result to the
`sync/upstream-data` branch and calls `ci.yml` on that commit. If every job passes, the commit goes
straight to `master` and the job starts the Pages deploy, with no review. If one fails, it opens a pull
request, or refreshes the open one, and `master` stays as it is. Each data commit carries a
`Sync-Data: <id>` line naming its content, so the same data isn't applied again after its commit is
reverted or its pull request closed. Data that differs in any other value counts as new. The job leaves
the branch alone while its last commit is someone else's. The logic is in
`tools/sync-upstream-publish.sh`, tested by `tools/sync-upstream-publish.test.sh`.

`build-all.sh`, `_redirects` and `functions/` are upstream Cloudflare Pages machinery. GitHub
Pages ignores all three, and the Pages workflow never calls `build-all.sh`.

### Branch Deployment

- **master**: deploys to GitHub Pages (the URL above)
- **dev**: no deployment on this fork. Upstream's `dev.umalator.app` preview is upstream's

### Canva guides (`canva.umalator.app`)

> Upstream-only. This fork does not host that subdomain, and `pages.yml` copies no `canva/`
> directory into `_site`, so none of these paths exist on the Pages URL. The registry and the
> generator are kept for `functions/[[catchall]].ts`, which reads the same `canva-embeds.json`.

Community guides are Canva embeds addressed by a numbered slug, reachable at both
`canva.umalator.app/<slug>` and `umalator.app/canva/<slug>`:

- `/14-yasuda`, `/15-takarazuka`, … (`<number>-<name>`)
- The bare root (`canva.umalator.app/` or `umalator.app/canva/`) sends a 302 to the
  highest-numbered (newest) guide
- A number-only path (`/14`) sends a 302 to the full slug

**Registry lives in `canva-embeds.json`** (single source of truth, repo root).

**`umalator.app/canva/<slug>` is served by STATIC pages**, not the Function. Cloudflare
Pages Functions are not currently executing on the production project (the
`functions/[[catchall]].ts` canva routing, the events OG function, and the
`www` to apex redirect never run in prod, everything falls through to static). So
`tools/gen-canva-static.mjs` reads `canva-embeds.json` and writes static
`canva/<slug>/index.html` wrapper pages (+ `canva/index.html` = newest) on every build
(wired into `build-all.sh`). These are plain static assets and always serve. The
`functions/[[catchall]].ts` still reads the same `canva-embeds.json` and would serve the
`canva.umalator.app` subdomain (and number-only slugs) **if/when Functions are revived**.
That requires a Cloudflare dashboard fix (Functions enablement / compatibility date),
not a repo change. The subdomain and number-slug redirects (for example `/14` to
`/14-yasuda`) are currently inactive in prod as a result.

**To add a guide:** add one entry to `canva-embeds.json`:

```json
{ "slug": "16-sprinters", "title": "CM 16 Guide — Sprinters",
  "canvaId": "XXXX", "viewToken": "YYYY" }
```

Get `canvaId` + `viewToken` from Canva › Share › More › Embed. The embed URL is
`https://www.canva.com/design/<canvaId>/<viewToken>/view?embed`. The highest-numbered
entry automatically becomes `canva/index.html` (the bare-`/canva` target). Changes ship
with `master`: merge `dev` into master to publish.

## Credits

Built on the work of:
- **alpha123/umalator** - Original Global simulator by alpha123 & pecan
- **kachi-dev/umalator (VFalator)** - VFcord version by kachi & Jecht
- **Skill Data** - [GameTora](https://gametora.com/umamusume)
- **Game** - Uma Musume: Pretty Derby © Cygames
- **Community** - [Moomoo Discord](https://discord.gg/moomoocows)

## License

GPL-3.0-or-later - See [LICENSE](uma-skill-tools/LICENSE)
