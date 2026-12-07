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
- `dist/web/`: generated, checked FREE Classic-only HTML5 release directory; zip its contents with index.html at root for itch.io. The build derives its free HTML from the single canonical app/index.html and an explicit free asset allowlist. No paid reward code, controls, styles or catalog.
- Electron `main.js`: loads the canonical app/index.html with paid-only rewards presentation for paid Windows packaging; no platform-copy engine.
- `app/desktop-weekly.js` and `app/desktop-weekly.css`: Electron panel for CH-004 Weekly Challenges, ranked run submissions, and published rankings. Ranked runs use the shared seeded engine.
- `dist/desktop/`: desktop packaging output.

Run `npm run check` before release. Run `npm run build:web` and `npm run check:web` for web output; run `npm run build` for desktop packaging with dependencies installed. No publish is automated.

Legacy `app/web`, `app/ios`, `app/android`, Capacitor config and old iOS notes are retained for historical reference and excluded from active packaging. The old iOS workflow is archived outside .github/workflows. Do not use these copies for new releases.

## Development test hosting

Owner-approved destination: https://manicmike.neocities.org/omm/ (owner uploaded baseline 5750f344; page and manifest retrieved successfully, remote byte parity and newer device retest pending). No Vercel dependency. See [NEOCITIES.md](docs/NEOCITIES.md) for scoped deployment and verification.


## Owner decision — 2026-11-28

Roblox development is suspended indefinitely; preserve existing Luau source, tests and historical evidence. Roblox qualification is not a gate for web/Windows releases. Active product: canonical JavaScript browser (desktop/mobile) and Electron Windows. Commercial objective: maximize sustainable net revenue; specific monetization, storefront commitments, spending and publication require separate approval. Owner approved Standard baseline / Hard tactical-v2 / Hardcore tactical-v4 for production integration; implementation and exact-revision qualification remain pending. No main merge or deployment authorized.


## Owner requirement — Continuous play and automatic synchronization (2026-12-06)
Owner clarified and superseded the separate offline-mode proposal at b438eabc8220432d55626985e8145e778033ffad. One game, same interface, same run and gameplay mechanics regardless of connection. No separate offline/practice mode, loaner economy, Play Offline path, mandatory reconnect panel, or separate engineering initiative. On connection loss, continue playing and durably store progress and relevant pending actions locally; synchronize automatically upon reconnection without player action. Startup, gameplay, local scores/preferences and navigation must not depend on network, sign-in, Discord, remote configuration or service availability. Preserve existing engine and release targets. Installed Windows client must launch and play without a connection; previously acquired browser assets must support offline use, subject to browser cache availability (first uncached visit cannot be guaranteed). Reuse existing local persistence and pending-operation work; expand only as necessary within RWD-010E2/F/G. Local gameplay state is distinct from confirmed account state. Reconcile ordered account-scoped operations idempotently against authoritative service and preserve unconfirmed local progress; never treat an editable local ledger, clock, or score as proof of ownership, credit settlement, or ranked eligibility. Existing trust-boundary approvals remain required for production acceptance of offline actions, reward consumption, and cross-device conflicts. A network failure alone must never discard progress, account data or pending operations. No new UX flow solely for connectivity; optional unobtrusive status in existing surfaces only. Qualify disconnect/reconnect, restart, duplicate delivery, conflicts, and cache availability during the existing release gate. No production or ranked-input change authorized by this clarification.


## Owner correction — rewards execution and in-game access (2026-12-06)
Purchased, verified and locally available Ascension rewards execute through the existing local canonical game, without per-move or per-activation remote confirmation. Local progress and consumption persist together, reconcile automatically to account authority when connected. New purchases require confirmation; prior verified availability remains usable offline. No separate mode, service, engine, or workstream. Reward Store is an overlay within the same game; opening/closing preserves run/board/loadout and never introduces a ranked pause advantage. No mid-run loadout change. Existing F/G handle local persistence/sync and integration; exact real ownership allocation and conflict policy remains gated. No changes to production/ranked inputs authorized.


## Owner decision — Paid-only reward edition boundary (2026-12-06)
The free hosted web edition does not receive the reward system. Move Credits, wallet/reward inventory, Reward Store, purchased equipment/consumables and Ascension belong exclusively to paid editions (currently Windows Electron; any other paid edition requires explicit approved scope). Free web retains existing Classic gameplay, Focus, seeds, all difficulty profiles, settings and local scores. One canonical engine and HTML source: app/index.html marks paid-only presentation; build-web generates free HTML and an explicit free asset set, while the paid Windows allowlist retains the reward presentation/runtime. Do not merely hide paid controls in public web output. No paid-web release flag; no fixture adapter or paid fixture distribution in public build. Free web static offline cache contains only free shell assets; Windows starts from local files without browser shell cache. Browser reward qualification is test-only, valid for shared Chromium runtime. Edition separation is distribution control, not proof of payment or authorization. Existing JC-1/2/3/INT joint account checkpoint must include independently verified paid eligibility for protected RWD access; exact proof mechanism, purchase/provider trust, device/license recovery, lifecycle and allocation remain separately reviewed. Do not infer eligibility from renderer, path, downloaded executable, user agent or edition label; no new login, wallet, licensing service or payment flow approved. Preserve existing durable entitlements and local-first verified rewards; loss of connectivity alone never forfeits ownership or blocks ordinary gameplay. No changes to live pricing, hosting, storefronts, release authorization or ranked registration.
