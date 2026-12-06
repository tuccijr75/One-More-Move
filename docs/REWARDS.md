# OMM-RWD-001 — Reward foundation

Isolated development, based on 417c44c246b927d6cb4a068274a3ecd04fb692bd (2.1.1 maintenance). Owner agreed to eleven-item catalog and requested implementation. Update Manager is separate. No engine wiring, live credit grants, publication, new dependencies or ranked behavior changes.

Catalog and loadout contract: one equipment, two distinct consumables, no duplicate capability or combined portal rewards. Inventory input is not proof of ownership: a future authoritative adapter must supply it. Dominion candidate: one use per run, four cardinal travel directions, positions at least two tiles behind, prefer centerline then depth, all-or-nothing, stable IDs, no portal/walls, normal enemy turn after activation. Existing enemy origins may be reused simultaneously. Reject no-op and insufficient space without consumption. These defaults are not production balance certification.

Validation: node tests/rewards.test.js. Exact candidate source and tests executed using pinned grid in isolated V8, 10/10 passed. Node CLI and full repository CI not yet run.

Next: audit existing external CH-004 Worker/D1/Durable Object source (Maintenance-211 per docs/WEEKLY-REPLAY.md); approve ledger, settlement, identity, atomic consumption and recovery contract before any live changes. Implement remaining effects, then wire Ascension-only runtime, separate scores, legal targeting, canonical turn/portal resolution, escape adjudication, snare/anchor state and regression tests. No client-authoritative wallet. Preserve current replay fingerprint and existing Focus. No merge or publication until owner approval.
