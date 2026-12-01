# Interview delivery recovery — 2026-12-01

An interview retains ten scored main snapshots and at most two adaptive supplementary questions. Supplementary turns do not increase the main-question denominator or change scoring rules.

## Provider outages

`InterviewConversationService.next` first attempts the existing AI wording flow. For `AI_PROVIDER_TIMEOUT`, `AI_PROVIDER_UNAVAILABLE` or `AI_PROVIDER_RATE_LIMITED`, it may deliver the original approved question snapshot instead. This is deterministic question delivery, not a fabricated successful model response or fallback grade. First-question greeting remains deterministic. The failed AI run/accounting remains intact; no refund or additional model call is introduced by this recovery.

Recovery rechecks the owned, unexpired, active session and current unanswered question inside the transaction. The update is fenced by the captured lease and generating status. Cancellation, interrupted ownership, estimated budget failures and invalid model output do not take this path. Optional follow-up generation may be skipped on the same delivery outages, with the failure code preserved and the follow-up lease checked; main questions remain required.

Provider timeouts may still occur and the initial invocation may still take its configured timeout. This change lets a valid interview continue from its approved snapshot afterwards; it does not claim a provider latency guarantee.

## System catalogs versus account activity

Project templates, immutable template revisions, protected assessments, published bundled knowledge, career roles and interview questions are shared system content. Account cleanup must preserve them. Do not classify these tables as disposable account activity or repeat a database reset to restore blank accounts.

The local library was restored using the preserving seed commands with an explicit expected database: `seed:library -- --expect-database=NAME --apply` and `seed:mini-projects -- --expect-database=NAME --apply --with-assessments`. Existing codes are preserved. The reviewed 18-entry bundled knowledge catalog was restored through authenticated admin draft/publication APIs, respecting audience and purpose metadata. No application migrations or account resets were performed.

Verified local counts: 12 active project templates, 6 private mini-project assessment records, 18 published bundled knowledge entries and 185 interview questions. The candidate's completed interview and ten saved answers, two recruitment rounds and 456 slots were preserved.

## Verification

- Backend lint: zero errors (existing warnings remain); build passed.
- Unit suites: 142 suites, 1,102 tests passed, including outage recovery, no delivery after session closure/interruption and optional follow-up timeout.
- Frontend regression checks and synthetic browser validation are described in its matching interview delivery document.
- No paid-provider probe, real interview replay, real answer mutation, migration or reset was used for verification. SQL end-to-end checks are delegated to the existing isolated CI pipeline.
