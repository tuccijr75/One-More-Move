# OMM-RWD-001 — Reward foundation

Isolated development, based on 417c44c246b927d6cb4a068274a3ecd04fb692bd (2.1.1 maintenance). Owner agreed to eleven-item catalog and requested implementation. Update Manager is separate. No engine wiring, live credit grants, publication, new dependencies or ranked behavior changes.

Catalog and loadout contract: one equipment, two distinct consumables, no duplicate capability or combined portal rewards. Inventory input is not proof of ownership: a future authoritative adapter must supply it. Dominion candidate: one use per run, four cardinal travel directions, positions at least two tiles behind, prefer centerline then depth, all-or-nothing, stable IDs, no portal/walls, normal enemy turn after activation. Existing enemy origins may be reused simultaneously. Reject no-op and insufficient space without consumption. These defaults are not production balance certification.

Validation: node tests/rewards.test.js. Exact candidate source and tests executed using pinned grid in isolated V8, 10/10 passed. Node CLI and full repository CI not yet run.

Next: audit existing external CH-004 Worker/D1/Durable Object source (Maintenance-211 per docs/WEEKLY-REPLAY.md); approve ledger, settlement, identity, atomic consumption and recovery contract before any live changes. Implement remaining effects, then wire Ascension-only runtime, separate scores, legal targeting, canonical turn/portal resolution, escape adjudication, snare/anchor state and regression tests. No client-authoritative wallet. Preserve current replay fingerprint and existing Focus. No merge or publication until owner approval.

## OMM-RWD-002 — All tactical planning functions

All eleven catalog entries have pure deterministic activation planners. No gameplay hooks are installed. Return contract: replacement run, explicit board patch, turn directive (enemy/portal/none), optional consumable debit. Debit is an intent, never ownership proof or actual transaction. Canonical engine must serialize and atomically commit accepted plans. Snare consumes on entry by a normal enemy move, with three subsequent stunned enemy turns; never suppress fatal contact. Anchor mark is free, return spends the single per-run charge; stage transitions expire marker/trap. Wall creation/relocation requires connected floor and wall cap; Transposition exactly two Manhattan tiles, normal enemy response; Shockwave blocks chain movement through occupied origins; Rift requires >=3 ordinary wall-aware steps; Portal Shift rejects absent/occupied portals and requests canonical zero-turn advancement. No Focus cooldown mutation. All balance choices reversible and require human playtest before release.

Evidence: 24/24 isolated exact source tests with actual grid/config modules. No Node CLI, full CI, full gameplay, account integration or real device validation claimed. Next: integrate explicit isolated mode after server authority contract is reviewed; before integration verify actual latest build key mappings and frozen replay fingerprints. Existing published game remains untouched.

## OMM-RWD-003 — Protected CH-004 read-only audit (2026-12-05 EST)

Owner explicitly prohibited edits to CH-004. This supersedes any earlier suggestion to extend the existing Worker, database, identity link or challenge logic. No CH-004 files, secrets, databases, configuration, commands, deployments or permissions changed. No new service or spending approved. Update Manager remains separate.

Client baseline 417c44c246b927d6cb4a068274a3ecd04fb692bd. main.js blob 9b9876c12ec14e0acbc801ae726681cf6ac77683 includes fixed-origin GET /v2/weekly-challenge with v1 fallback; POST link/attempt/submit are not reward APIs and must not be invoked by the reward service. Existing protected session is CH-004-specific, not portable reward identity. The ranked build fingerprint covers index.html, grid.js, ai.js, config.js, generation.js, movement.js, progression.js, state.js, storage.js, presentation.js, game.js, touch-controls.js, desktop-weekly.js and main.js. Any change to these inputs changes the fingerprint; rankedEntry requires exact match to the advertised server build. No new allowlist, fingerprint spoof, input omission, or server adjustment authorized.

Owner-local maintenance source inspected read-only at E:\OMM-Server-Manager\Core-AI-Qualification\desktop-production-20261204-c54798\Maintenance-211\src. Individual source SHA-256:
- worker.mjs 3b4ba35f6cf9da5525bab0958be42aeddf2f51b52f0fc95c659ed407067fd8e9
- service.mjs f51ce771dd0cf8f1cf7c7b843c5536941a775bcefdb9a464837bd02ff693a698
- competition.mjs 83cbcd0e3cdb63c661a03ce81aca250befd6f5258646ce4fc7866b0524aabea1
- desktop-entry.mjs 710b8d398b92566b413fabdfdc30c994015ede0e80f8539d9807b9105272da23
- store.mjs 85c16a849c05ae8c2e1e25476121edc35bb39dfa2f9e991cdd147df351f69f7d
- publication.mjs 5a82c10ab5430a84a18dc2cac59c899263907ed165dfeba8cb2efbe964dd9292

These are local source receipts, not independent proof of live bundle byte parity. docs/WEEKLY-REPLAY.md records production Worker and bundle identities.

Evidence:
- worker.mjs lines 82–96: only public desktop GET routes; no read-only authenticated identity or reward settlement endpoint.
- service.mjs lines 133–174: latest published final only, top ten rank/score/points, no revision, digest or principal; provisional top ten rank/score only. Provisional data not eligible for payout. /omm-status private, /omm-leaderboard paginated anonymous final revision.
- competition.mjs lines 173–250: one best eligible approved result per internal principal, shared ranks for ties, finalized revision with digest and internal principal/case reference. Later appeal/correction revisions supported. Public points are standings points, not MC.
- store.mjs lines 20–28: privacy-keyed Discord lookup to randomly generated principal; do not export secret, subject map, identifiers or cross-link without explicit privacy/trust review.
- publication.mjs lines 7–14: intentionally anonymous public result text including revision. No identity proof.
- desktop-entry.mjs lines 25–74: single-use linking and session hash, no read-only identity introspection. Do not reuse bearer/session, trigger link or submit, query protected tables, or scrape private messages.
- Live one unauthenticated GET /v2/weekly-challenge succeeded; root fields challenge, rankings, availability, provisional, desktopEntry, replayEntry, replayBuild; rankings null; provisional one row with rank/score only. No submitted results, no account/session access. No payload IDs or raw identity records collected.

Decision: RWD-003 audit complete, automated settlement and shared identity integration BLOCKED by existing privacy boundary. Independent rewards implementation may continue offline with synthetic reward principals and fixtures only. No automatic grant from public rankings, screenshots, user claims, score matching, or private CH-004 state. Potential alternative for separate owner approval: independent player identity and owner-attested final award records from existing authorized procedures, if reliable identity binding and privacy/retention review can be established; no direct CH-004 schema/API change. Exact source of attestation is unresolved. Define tie, amended revision, grant-once and reversal/overspend treatment before settlement; no live credit grant from provisional or ambiguous evidence. Preserve CH-004 as-is even if rewards unavailable. Do not claim all-in-one Windows build compatibility until the fingerprint conflict is resolved; current approved ranked executable must remain unchanged, or separately approve a non-CH-004 integration approach. No new build or packaging changes now.

Next RWD-004: independent offline ledger domain and tests (synthetic account IDs, integer MC, idempotency, bounded nonnegative balances, durable transaction adapter contract; no production identity or database binding). RWD-005 real payout gate remains blocked pending owner-approved identity/attestation and amended-result policy. Future Ascension client work requires independent ranked-build compatibility design and owner approval before changing any fingerprinted files.

## OMM-RWD-004 — Independent offline Move Credit ledger

Scope: synthetic-only reference persistence adapter (`rewards/ledger.js`), Node built-in SQLite; not packaged, hosted, connected to CH-004 or authorized for real accounts. No new npm dependencies or production build files. Test account prefix `test-`; fixture grants require `fixture-` award references. No real payout, identity binding, claim, reversal or consumption endpoint. Actual platform/database choice requires review; built-in SQLite is for local verification, not a Cloudflare deployment claim.

Contract: single immutable journal row records integer credit delta plus purchase quantity; SQL uniqueness enforces operation and award reference, transactions acquire writer lock before reading balances, exact retry returns original receipt, conflicting request rejects, receipt lookup scoped by synthetic account, prices from pinned catalog/version, permanent equipment max one per item, balance cap 1,000,000,000 MC, item quantity cap 10,000, purchase cap 100, bounded paginated history. Caps are reversible engineering defaults, not economy approval. Append-only triggers guard against update/delete under normal authorized connection; privileged DB administrators are not an adversary this adapter can defeat. No production grant authority implied by fixture input. Atomic spend/ownership; no reservation/activation debit protocol yet. Test directory disposable. Existing database with unrelated schema rejected before creating ledger objects.

Evidence: actual Windows Node v26.13.1, `node --check rewards/ledger.js` and `node tests/ledger.test.js`, 18/18 executed against pinned grid/config/catalog, including restart/reopen, exact retry, locked competing writer, forced SQLite rollback, append-only SQL guards and cross-account negative paths. This is local SQLite evidence, not service concurrency/load, crash/power-loss certification or CI. Source SHA-256 receipts:

ledger.js 2f4cedbbf9ac8dcac98ae7075ed6f96f23cf73e0a5c747e6893688810dd5b841
ledger.test.js 15fb6a8d8b757d5a4f2d5ef36edf924cf4d4774ed452e29768ec359d14d44143
rewards.js 3ff8ec0b129c5a757b3cd1ed0ad320881bba9319974ce146d42beec8d1c2f978
grid.js f820ceaf86f5db667ac8ce94a11303f0c414e80556cbe4447bacbe42ecf69ff5
config.js b0b3acc158c1726fe9975d5838b9e89b5c3b209e831329c92e6513fa8bf69cde

Next: RWD-006 offline inventory/activation contract and tests can proceed; RWD-005 real settlement remains blocked by protected identity/attestation and correction policy. No approved production ledger or client integration. CH-004 and current 2.1.1 ranked fingerprint remain unchanged.
