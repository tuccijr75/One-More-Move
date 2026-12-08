# Platform Layout — Web-first migration

## Current governing direction — 2026-12-08

REL-APP-001 r2 D1-D6 owner-approved Dec 8, 2026, design and bounded preparation only (exact Approval.md SHA256 9ead73ca1c8e719efc303a61c0ffdd103cfcfc9efccdeb3b7e7951ff7591eecf; approval receipt in existing Release-Readiness.json and Release-Handoff.md r17+). Smallest safe engineering footprint for all tasks. REL-001 alone recreates governing documents and coordinates unified release; owners of ONB, CH004, RWD, UPD, Relay own technical sources and their respective portals. Read current E:/OMM-Server-Manager/Handoffs/Release-Handoff.md, REL-Contract.md and relevant portal. All five technical returns reviewed, conditional not final. No generic re-review or RWD-010E restart. Exact runtime/physical/permission/spend/integration/build/live scope not authorized. Earlier proposals and next-action statements are historical where superseded; retain original receipt scope.

REL-JC-002 removes game-side storefront purchase verification, DRM, installer activation and purchase-specific receipt/refund/revalidation/recovery only. Commercial Windows remains paid; storefront pricing/payment/official buyer download access and applicable store requirements are unchanged. Free hosted web is Classic-only, excludes reward code/assets/routes; install/local Classic/idle update checks need no login. Protected online account/economic operations require verified ONB identity and independent scoped authorization. Existing MC purchases/ownership, anonymous ranking, offline allocation and gameplay remain unchanged. No fake paidEligible or v1/v2 downgrade.

One canonical app/index.html/engine, explicit free web manifest and Windows ASAR allowlist; never hide shipped reward code as a substitute for exclusion. No new platform, web paid flag, native mobile or Relay runtime in client. Existing ONB+CH004 Worker/D1 and trusted RWD Node/SQLite direction, actual host/profile/custody unselected. UPD notification-only public metadata and secure installed continuity, SEC-001 after G4; no storefront/identity gating of idle update checking.

Owner-approved target: one responsive browser game, used on desktop, phones and tablets. No separate iOS or Android product, Capacitor pipeline or native mobile release. The existing native copies are historical source only; do not edit, sync or package them. The separate Roblox implementation is suspended indefinitely and retained for historical reference; it is not an active release target.

## Active source and outputs

- `app/game.js`: canonical gameplay runtime.
- `app/grid.js`: canonical grid and pathfinding module.
- `app/ai.js`: canonical enemy policy, interception assignment and collision resolution; receives runtime configuration and tuning explicitly. 
- `app/config.js`: immutable profiles, tuning validation and effective configuration.
- `app/generation.js`: seeded RNG, wall and enemy placement, portal generation and revival selection. 
- `app/movement.js`: movement legality, Focus activations, cooldowns and escape adjudication; runtime hooks handle effects and turn scheduling.
- `app/progression.js`: stage transitions, completed-turn accounting, rewards and spawn scheduling; runtime hooks retain score persistence and display. 
- `app/state.js`: canonical initial run state; runtime retains active state and run identity.
- `app/storage.js`: preference/score persistence and tuning storage.
- `app/presentation.js`: browser input, settings, HUD, rendering and audio. Load grid.js, ai.js, config.js, generation.js, movement.js, progression.js, state.js, storage.js, presentation.js, then game.js.
- `app/index.html`, `app/style.css`, `app/touch-controls.js`, `app/assets/`: canonical browser presentation.
- `dist/web/`: generated, checked standalone HTML5 release directory; zip its contents with index.html at root for itch.io.
- Electron `main.js`: loads the same canonical app/index.html for Game Jolt desktop packaging; no platform-copy engine.
- `app/desktop-weekly.js` and `app/desktop-weekly.css`: Electron panel for CH-004 Weekly Challenges, ranked run submissions, and published rankings. Ranked runs use the shared seeded engine.
- `dist/desktop/`: desktop packaging output.

Run `npm run check` before release. Run `npm run build:web` and `npm run check:web` for web output; run `npm run build` for desktop packaging with dependencies installed. No publish is automated.

Legacy `app/web`, `app/ios`, `app/android`, Capacitor config and old iOS notes are retained for historical reference and excluded from active packaging. The old iOS workflow is archived outside .github/workflows. Do not use these copies for new releases.

## Development test hosting

Owner-approved destination: https://manicmike.neocities.org/omm/ (owner uploaded baseline 5750f344; page and manifest retrieved successfully, remote byte parity and newer device retest pending). No Vercel dependency. See [NEOCITIES.md](docs/NEOCITIES.md) for scoped deployment and verification.


## Owner decision — 2026-11-28

Roblox development is suspended indefinitely; preserve existing Luau source, tests and historical evidence. Roblox qualification is not a gate for web/Windows releases. Active product: canonical JavaScript browser (desktop/mobile) and Electron Windows. Commercial objective: maximize sustainable net revenue; specific monetization, storefront commitments, spending and publication require separate approval. Owner approved Standard baseline / Hard tactical-v2 / Hardcore tactical-v4 for production integration; implementation and exact-revision qualification remain pending. No main merge or deployment authorized.
