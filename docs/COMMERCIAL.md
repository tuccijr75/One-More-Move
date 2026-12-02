# OMM-COM-001 — Commercial strategy and approval record

Date: 2026-11-29. Authority: explicit owner approval in project conversation, 2026-11-29; OMM-PACK-1.1 DEC-13; SRC-01 app/rules.md, SRC-02 docs/OMM-2-MIGRATION.md, SRC-03 PLATFORM_LAYOUT.md, SRC-06 docs/ACCEPTANCE.md. Source parent: f812ea80147d569ab99ce70a5497e729e3ef2d98. Main at verification: 6d534524564fa8705dfba157a59fb6b7f081f6dd.

## Approved strategic decisions
- COM-DEC-001: Adopt a diversified free-browser and paid-Windows commercial strategy.
- COM-DEC-002: Use $4.99 USD as the initial premium price hypothesis.
- COM-DEC-003: Prioritize itch.io, CrazyGames and Microsoft Store in the proposed launch sequence.
- COM-DEC-004: Defer Steam spending until premium demand is better established.
- COM-DEC-005: Reject pay-to-win mechanics and subscription monetization for the initial commercial release.
- COM-DEC-006: Preserve nonexclusive browser distribution unless an exclusive agreement demonstrates superior economics.

Approval is strategic only. No spending, accounts, monetization implementation, deployment, publication or main merge authorized. No binding retail price, agreement, external communication or Phase 6 scope approved. Preserve deterministic canonical JS, existing AI mapping and security boundaries; Roblox remains suspended.

## Primary-source research (retrieved 2026-11-29)
- https://itch.io/docs/creators/html5 — embedded HTML5 payments are donations.
- https://itch.io/docs/creators/payments — configurable revenue share (default 10%); typical processing 2.9% + $0.30; collected-payment option makes itch.io merchant of record and responsible for VAT remittance; $3 one-time tax identity fee, $5 minimum payout, 7-day transaction hold and possible payout fees. Collected-payment mode is a proposal, not an approved account setting.
- https://docs.crazygames.com/ and https://docs.crazygames.com/resources/basic-launch-metrics/ — Basic Launch unmonetized, Full Launch conditional on performance and SDK integration. Exact contractual share unknown.
- https://learn.microsoft.com/en-us/windows/apps/publish/faq/get-started-with-the-microsoft-store — 12% game commerce fee.
- https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options — Microsoft signs certified Store MSIX packages without developer certificate purchase. Existing NSIS acceptance does not certify MSIX. No signing work authorized.
- https://partner.steamgames.com/doc/gettingstarted/appfee — $100 fee recoupable at $1,000 adjusted gross revenue; binding revenue share not verified; 30% fee is a model assumption only.
- https://developers.poki.com/guide/revenue-deal-types — exclusive revenue sharing and potential flat licensing; no agreement approved.
- Game Jolt economics unresolved; deferred. Comparable-game pricing evidence insufficient to establish willingness to pay.

## Corrected scenario model
USD, before refunds, tax, regional pricing, payout fees, cash expenses and labor. Not forecasts. At $4.99 Microsoft = 4.99*0.88 = 4.3912; itch.io = 4.99*0.871-0.30 = 4.04629; Steam assumed = 4.99*0.70 = 3.493; $5 donation = 5*0.871-0.30 = 4.055. Browser effective developer RPM is hypothetical after share: $3 per 1,000 monetized game sessions (not a publisher quote). Basic Launch revenue = zero. Decimal arithmetic independently executed for the original model.

| Monthly sessions | Microsoft copies | Steam copies | $5 donations | Monthly proceeds | Annualized proceeds |
|---:|---:|---:|---:|---:|---:|
| 10000 | 20 | 30 | 10 | 263.164 | 3157.968 |
| 250000 | 150 | 350 | 50 | 2833.98 | 34007.76 |
| 1000000 | 500 | 1500 | 200 | 11246.10 | 134953.20 |

Steam-inclusive scenarios illustrate future expansion, not launch forecasts. Prior annualization values superseded by these corrected calculations. Economic profit = developer proceeds minus cash costs and owner hours times opportunity-cost rate. Actual demand, rates and support costs unknown.

## Approved priority / proposed execution gates
First complete release qualification; then separately authorize itch.io free-browser validation; CrazyGames Basic Launch; Microsoft Store premium MSIX qualification; conditional CrazyGames Full Launch SDK review; Steam expansion only after demand and spend approval. Specific launch dates, metrics, donations, SDK, listing, price, packaging, agreements and destination remain gated. No new backend or gameplay changes. Nonexclusive by default; compare any exclusivity offer against risk-adjusted displaced web revenue and costs.

## State and next action
OMM-COM-001 strategic decisions approved; research/planning in progress. No account, spend, runtime or publication actions. Remaining contract terms and comparable prices unverified; validate before channel-specific commitment. Continue release preparation with rules section 8.1 manual matrix, actual mobile latency/device metadata, exact web bytes, distribution/signing review and OMM-SEC-EX-001 review by 2026-12-06. Preserve existing evidence IDs and exact-revision receipts; no fresh runtime tests claimed for this documentation-only record.


## OMM-REL-001 distribution disposition — 2026-11-29
DIST-01 under review: itch.io-first free browser/premium Windows release and deferral of Microsoft Store/CrazyGames are not newly approved. COM-DEC-001–006 remain approved as strategy. Owner directs immediate channel-neutral release preparation; no publishing, spending, account creation, listing, SDK, binding pricing or main merge. SEC-01 approves only the existing six moderate build-tool findings for initial release under trusted locked inputs; QA-01/02 approve equivalent automation and defer numerical physical-device latency. Review exact audit now rather than waiting for historical review date.


## Existing storefronts — owner disclosure 2026-11-29

Existing old-build pages: https://tuccijr75.itch.io/one-more-move and https://gamejolt.com/games/one-more-move/1046341. Itch public listing verified (released HTML5, January 26 2026; existing community/devlog). Game Jolt page reached but settings not readable; confirm dashboard before execution. Recommend update in place rather than duplicate pages. Itch HTML5 ZIP root index.html, additional downloadable builds permitted; preserve prior buyer rights, download stats and rollback copies. Official https://itch.io/docs/creators/html5 and https://itch.io/docs/itch/integrating/updates.html. Existing listing does not authorize publication or price changes. DIST-01 remains open; propose free browser update on both channels, Windows premium only after pricing/entitlement and unsigned-installer disposition; keep Microsoft Store and CrazyGames as separate later channel decisions. No deletion, upload, communication, account or spending action.


## Approved cross-channel edition policy — 2026-11-29

COM-DEC-007 (owner explicitly agreed): browser edition remains free to play on authorized channels; the downloadable Windows edition is paid on every authorized distribution channel. Do not offer an equivalent free Windows download elsewhere, including as an optional-donation-only download. Maintain equivalent base Windows pricing across channels, subject to regional pricing and explicitly approved promotions. Where a channel cannot enforce paid Windows distribution, offer browser only. Preserve existing purchaser/download entitlements; review historical free-download entitlements before any listing change. Both editions retain identical gameplay mechanics and difficulty profiles; no pay-to-win. This supersedes any earlier proposed free Windows option. Existing listings on itch.io and Game Jolt remain proposed update targets; CrazyGames browser-only, Microsoft Store and Steam paid Windows only if subsequently authorized. The $4.99 USD base price remains a hypothesis under COM-DEC-002, not a final retail-price approval. Specific channel execution (DIST-01), unsigned installer disposition, account/marketplace settings, publishing, spending and main merge remain separately gated. No existing free download was removed, no user rights revoked, and no storefront changed by this documentation decision.


## Approved launch pricing — 2026-11-29

COM-DEC-008: owner explicitly approved the recommended $4.99 USD base retail price for One More Move 2.0.0 downloadable Windows edition. This supersedes the provisional pricing status under COM-DEC-002 and COM-DEC-007; the cross-channel paid-only Windows and free-browser policies remain in force. Apply consistent base pricing, subject to regional pricing and separately approved promotions, taxes and platform requirements. Preserve existing purchaser and download entitlements. No new equivalent free Windows distribution; browser-only where paid Windows distribution is unsupported. Approval of pricing does not authorize publication, storefront edits, spending, signing disposition, channel execution or main merge. No storefront changes made.


## Initial-release signing disposition — 2026-11-29

COM-DEC-009: owner approved distribution of the unsigned Windows 2.0.0 installer for the initial release with transparent disclosure. Applies only to the verified candidate from source 6b099588747fd887edd179643d0e4ab9a6c7eeb8, Windows artifact 15319667662, archive SHA-256 16fc61f3b737fb2465499486d85f6da20885f34fea92cb5d45386f618c326ae5, executable SHA-256 b19e0c54744076c6c6991854cb78a1a095f898f0d37681e280478d02ac4fcf34, as recorded in docs/ACCEPTANCE.md. Disclose absent publisher signature and potential Windows SmartScreen warning before purchase/download; do not instruct users to disable security protections. Publish checksum with authorized distribution. No certificate purchase, permanent signing exemption, acceptance of unrelated security findings, storefront edits, publication or main merge authorized by this decision. DIST-01 and exact publication authorization remain open.

## OMM-REL-003 storefront authorization and preflight, November 29–30, 2026

The owner authorized publication on the two existing listings, 2.0.0 changelogs, and removal of obsolete public builds after replacement validation. The approved terms are free browser play, $4.99 USD for Windows where paid distribution is supported, and browser-only where it is unsupported. Preserve existing entitlements, historical devlogs, listing identities and statistics. The initial installer is unsigned. Display that disclosure and the executable SHA-256 from COM-DEC-009 before purchase or download.

The November 29 itch.io editor showed a $4.99 minimum, with the legacy web upload still selected. The Game Jolt package preview still offered a 77 MB download at Name Your Price. The release attempt made no storefront changes. Paid Windows eligibility on Game Jolt, public purchase access, and the retirement path for historical downloads still require live verification. See the OMM-REL-003 preflight in docs/ACCEPTANCE.md.
