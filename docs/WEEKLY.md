# Weekly Challenge Windows 2.1.0 candidate

Status: local candidate; not yet accepted for production submissions or Store publication.

The Windows Weekly panel keeps the existing CH-004 feed, official seeded gameplay, staff review, common Discord standings and recap. Join Discord opens the verified permanent invitation https://discord.gg/6VUpJrGMh5. Open Discord goes to the approved #general channel; Copy /omm-status copies only the static command. Linked players see View My Submissions. Discord onboarding, code generation and command invocation are performed by the player. The private code remains single-use and valid for ten minutes. Existing secure session storage is retained. A saved link is not an independent session-validity check. Server-side unlink/revocation is not implemented in this slice.

The Electron main process permits only the fixed actions join, status and copy, only from the canonical top-level game page; external destinations cannot be provided by renderer input. Sandbox and context isolation remain enabled; node integration stays disabled. Child windows and renderer navigation are denied. No Cloudflare schema, rules, competition data, or game mechanics changed.

Candidate source fingerprint: fe6e514951813ad2514d81549be883acc796c36f6cb0991df5be58fb25ec5ea9
Previously active preview fingerprint: 153c799c7a33640990243089c9ad206f756ff73c7969e96f07cd2da9297a00d7

Exact production fingerprint approval and preflight are separate. Do not run a production test submission with the new candidate until the server allows this fingerprint. Microsoft Store product identity remains 9NSXDKN9S3W9, with a proposed MSIXVC2 2.1.0.0 package. Store install/update, certification disclosures, draft replacement, certification and release are separate gates.

Evidence is preserved in the owner-local Weekly-Next directory. Core regression and 17-file web parity passed; four Discord IPC/security tests passed; native packaged read-only live feed and synthetic source pairing passed. No live entries were created. No new deployment or storefront mutation occurred.
