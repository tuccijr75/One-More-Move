# RWD-010B — ONB / reward UI contract
Date: 2026-12-06. Parent: e473eddc9bddb2d27e78738e26f3fb737b83348e. T1 design / T3 isolated source development. Owner approved six RWD-010A gameplay policies and isolated UI development; game-first ONB workflow supplied by owner is a coordination input, not an independently approved production trust design. This document is a proposed cross-workstream interface and an authorized synthetic UI development boundary, not a deployed API.

## Authority and responsibilities
- app/rules.md §2.5 and docs/REWARDS.md RWD-010A: approved Ascension behavior. Existing RWD-008 economy and RWD-009 engine and persistence remain the baseline.
- ONB owns game-first sign-in, community membership, pairing, migration, session continuity/renewal, publication preferences and account management. RWD owns reward accounts as service-local authorization and ownership records, ledger, settlement, inventory, loadouts, Ascension. Shared player association requires joint review; no second player-facing login or consent screen.
- docs/REWARD-ACCOUNTS.md's Discord-first Connect Rewards entry is not the proposed player-facing path for RWD-010; its cryptographic assertion, challenge, audience, pseudonym, replay and privacy protections remain constraints. No replacement live transport or new account-creation rule approved.
- CH004 remains competition authority; no CH004 credential reuse, raw principal export, public name/score matching, shared database access, direct protected queries or new external writes. ONB and RWD use distinct scoped service authorization. Discord/Reddit publication consent is separate from reward entitlement, even for anonymous players. Do not infer publication consent from account linkage or membership.

## Interface boundary v1 (local development only)
The presentation controller receives an injected account-access adapter, never a raw token, issuer assertion, signing key or fixture operator handle. The trusted fixture harness owns the session and invokes existing authenticated methods; no HTTP server or Electron bridge in this slice. Proposed adapter names below are local interface names, not existing network endpoints. The ONB conversation must review live bindings before any integration.

| Adapter operation | Current backing or required addition |
|---|---|
| access() | Proposed ONB-facing status: connected, disconnected, reauthentication_required, unavailable, held; no secret or raw identifier. Fixture harness supplies status. |
| wallet() | ledger.accounts.wallet(token) -> {balance, inventory}; integers in MC, inventory keyed by catalog ID. |
| availableInventory() | ledger.accounts.availableInventory(token) -> available quantities; reservations are not consumption. |
| history({after,limit}) | ledger.accounts.history(token,page); sequence cursor, 1–100 rows, ascending journal order; use server receipt sequence rather than a client-calculated balance. |
| purchase({operationId,rewardId,quantity,catalogVersion}) | ledger.accounts.purchase(token,input); exact request, server catalog price, one equipment maximum, idempotent receipt. |
| recoverPurchase(operationId) | ledger.accounts.recover(token,operationId), restricted to expected purchase receipt; null means no visible receipt, not permission to generate a replacement operation ID. |
| activeRun() | Required new authenticated account-scoped discovery; current runState requires runId. Return existing Ascension view or null; no account selector. |
| start(input), command(input), runState(runId), recoverCommand(operationId) | ledger.ascension.start/command/state/recover(token,...); exact RWD-009 request, run/revision/digest, server-returned state and slots. |

Access status is advisory presentation state, never authorization. Reauthenticate each operation in existing adapter; stale in-flight responses from a prior account/session generation must not update the current UI. Disconnected/held/unavailable states suppress reward mutations, do not display an invented zero balance, and preserve local recovery references for the same verified account. Do not infer an account is new from a network error. Never expose fixture grants, raw snapshot writes, settlement, subject mapping or operator holds to UI. No new client-managed ledger.

## UI and recovery contract
- Isolated wallet/shop/inventory/Ascension surfaces only, outside app/index.html, app/game.js, main.js, existing weekly files, web manifest and desktop packaging allowlist. Match existing visual language; no release navigation changes. Source catalog v1 supplies all 11 prices/charges; no duplicate catalog, no paid MC or invented items.
- Wallet/history use authoritative integer balance and receipts. Distinguish owned, reserved and available inventory. Until a single consistent read view is implemented, independent wallet and availability reads are not an atomic snapshot; refresh after mutation and reject contradictory display rather than infer quantities.
- Explicit purchase confirmation includes item, quantity, catalog version and total MC. Generate a unique operation ID before dispatch; preserve exact request for retry after ambiguity. Serialize UI mutations; never automatically retry a different request/ID, never apply an old receipt as current wallet state. Refresh current authoritative wallet and availability after success/recovery. Persist pending references only within a reviewed account-bound local store; initially fixture-only, no secrets in renderer storage.
- Validate loadout locally with existing catalog rules as convenience only. Service validates ownership, one active run, unique run ID and reservation. Start needs a never-reused per-account run ID; server-side allocation or authenticated next-ID discovery is an open design, not a client clock guarantee. Resume active run before creating another. No local score submission or ranked integration.
- Commands: move dx/dy; ability wall/freeze/phase/time-start/time-end; reward slot plus exact target; abandon explicit confirmation. Target shapes from rewards/ascension.js: demolition/barricade/snare/relocate-portal position; shockwave/portal-shift empty; transposition enemyId; relocate-wall from and position; anchor action mark/return; dominion direction north/south/west/east. Coordinates integers 0–9. Service clock, board state, debit and enemy policy never client-selected. Seed and difficulty currently allowed by fixture adapter; no change.
- On stale revision or ambiguous result, recover original operation receipt and read latest state before another action. Historical receipt is not latest state. Terminal close and consumption remain atomic. Fixture limits 256 commands/6h/32KiB must be visible as offline qualification bounds; do not ship them as gameplay caps. Durable versioned checkpoint/RNG resume and isolated engine execution require separate implementation and tests.

## Integration / acceptance gates
Preserve 161 RWD-009 tests, all current npm run check and frozen baseline; add explicit reward test gate. Exercise zero/unknown balance, empty history, pagination, reserved quantities, unique equipment, price/version mismatch, exact retry and conflicting retry, double click, ambiguous response, session revocation, account switch while response pending, cross-account recovery, stale revision, terminal closure, run discovery after restart, and keyboard/touch/accessibility. No real accounts or UI network calls. Verify exact unchanged ranked fingerprint inputs vs parent for RWD-010 UI slices; parent itself differs from live ranked build. No claim of current competitive eligibility for candidate.

ONB/RWD joint gate: verify one stable association through normal/major update, app/computer restart, supported rollback, interrupted update, server unavailable, expired/revoked session, publication preference changes and unsupported competitive build. Preserve credits, equipment, consumables, pending entitlement/operation references and active run ownership; do not extend session lifetime implicitly (reported weekly 90 days vs fixture 24h idle/30d absolute require review). Migration must preserve already linked identities, reject ambiguous or erased mapping, never merge accounts or regrant. Separate consent from authorization and competitive version. Verify real Windows behavior and supported browser scope before release.

Open: ONB authoritative source/version and identity association protocol, permission/retention/erasure and token renewal, pending entitlement display API, active-run discovery and allocation, durable checkpoint format and resource bounds, competitive client delivery and packaging. No live integration, CH004/Relay change, trust expansion, spending, production migration, main merge or publication.

Next: RWD-010C isolated wallet and transaction history using synthetic authenticated adapter; source-only files and executable tests, no ranked inputs. Record exact checks before moving to shop.


## RWD-010C implementation receipt and explicit reward gate
Read-only wallet controller and DOM mount are in rewards/ui/wallet.js and wallet.css, trusted fixture adapter in access.js. No standalone login, network, persistence or packaged navigation. Caller must replace the adapter on identity/session change, including renewal. Recovery references come from a trusted account-bound coordinator (not a user text input); durable pending references and purchase execution belong to RWD-010D. Use current wallet balance, not historical receipt balance. Default page size 25, ascending sequence pagination; full page can be followed by empty page. Separate wallet/history calls are not an atomic read. No claim of production UI or actual device acceptance.

Required reward gate (Node with built-in SQLite):

```sh
node --test tests/ledger.test.js tests/rewards.test.js tests/runs.test.js tests/assertions.test.js tests/accounts.test.js tests/entitlements.test.js tests/settlement.test.js tests/ascension.test.js tests/wallet.test.js
```

Require exit 0, zero skipped, both legacy script internal summaries and all individual Node tests. Current 170 distinct cases; TAP reports 130 entries because the two legacy files report as wrappers. Also retain full npm run check and npm run refactor:check on complete checkout for integration/release. See docs/REWARDS.md RWD-010C for exact evidence and limitations.

ONB coordination readback: 2c1d8f44b07da5d2f9d3bfdee325cf8b1d57dcee records owner-approved shared identity boundary in docs/REWARD-ACCOUNTS.md; it changed only that document during wallet qualification. Preserve it as governing shared requirement: ONB identity issuer, CH004 competition-result authority, distinct RWD service authorization. No production anchor/transport approval. Wallet code and all verified dependency blobs unchanged; no identity logic added. Commit reapplied onto this exact parent without rewriting branch history.
