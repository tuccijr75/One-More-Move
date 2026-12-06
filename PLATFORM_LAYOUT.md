# Platform Layout — Web-first migration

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


## Owner requirement — Offline play (2026-12-06)
Owner approved RWD-010E1 and the proposed interface direction conditional on lack of internet never preventing players from playing. Offline play is a mandatory release gate, not an optional convenience. Do not make launch, casual gameplay, local modes, difficulty, Focus, local score/preferences, or gameplay navigation contingent on network, sign-in, Discord membership, account renewal, remote config or reward service availability. Preserve canonical local engine. Windows packaged app must launch and play without network including cold restart, no remembered account, expired/revoked session, unsupported competitive build or failed provider. Browser after successful online acquisition must support offline reload/relaunch using a version-consistent local app cache; first-ever uncached hosted visit or evicted storage cannot be guaranteed. Design cache/update/rollback lifecycle and explicitly qualify it before release; no service worker exists in the inspected branch. No new native mobile runtime. Never block casual play while reconnecting, and never erase credentials, local scores or pending operations because a network request fails. Online-only verification/settlement/account operations may be unavailable without blocking gameplay. Offline Ascension gameplay must be addressed; exact owned reward usage, offline practice/loaner access, reconciliation and competitive eligibility require owner decision and security review; do not silently substitute Classic-only as full satisfaction. See docs/REWARD-UI.md. This requirement authorizes design and isolated qualification, not production trust changes, deployment or ranked-input edits.
