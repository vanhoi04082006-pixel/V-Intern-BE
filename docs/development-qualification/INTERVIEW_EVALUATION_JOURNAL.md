# Interview evaluation journal and Admin history

Development continuation2026-12-08. This closes a bounded lifecycle/history slice, not all DOM-02/OPS-01 requirements and not meeting implementation. Current test receipts live under `.runtime/interview-journal-20261208/`.

## Authority and persistence

Migration `1796724600000-TrackInterviewEvaluationAttempts` adds `interview_evaluation_attempts` and `interview_evaluation_ai_links`. It does not rewrite legacy sessions/results or migrate the primary database during qualification. Applying it on the deployment target is a required release migration. Rollback requires a transaction and refuses deletion once journal history exists.

The existing session transaction remains the authority. Each evaluation claim gets an idempotent journal row keyed by session/generation, a technical attempt ordinal, actual timestamps/deadline and terminal error. Technical ordinals do not increment the candidate's interview attempt count. Failure/completion/interruption update the journal in the same transaction as the corresponding domain state. Result/profile/notification/audit persistence remains atomic. No replay of an official decision is introduced.

`onRunPersisted` links decision and final AI runs before dispatch. `beforeDispatch` rechecks the live session and attempt/deadline. The final returned AI run is also linked, including a checkpoint-reused run without claiming another inference occurred. The many-to-many relation preserves reused-run provenance. No prompts, answers, private rubric or provider credentials are copied into the journal. AI Runs and inference receipts remain separate ledgers.

Raw SQL binds the generation as ISO text converted explicitly to `datetime2`. Real SQL tests discovered that binding an untyped JavaScript Date can round through SQL `datetime` precision and break the owner fence; `.138` millisecond fixtures now exercise that boundary. Original failed evidence remains retained.

Owner refresh or explicit retry can recover an abandoned evaluation using the existing bounded generation fence. Legacy sessions without a journal do not acquire invented historical attempts. A real owned-process termination case now passes: the child journals its provider-boundary checkpoint, is killed, and the reconstructed domain service recovers without score/profile/notification duplication. Stored expiry is advanced by the fixture after process death. Operational retry/cancel commands and bounded retry/backoff policy improvements remain open.

The 15/12 continuation adds `InterviewEvaluationRecoveryWorker`. Every 30 seconds it selects at most 25 abandoned evaluations, obtains the existing queue and session locks, rechecks the generation, and records interruption through the same recovery authority as owner refresh. Its `interview_evaluation` worker participates in the existing SQL heartbeat, Admin pause/resume and suspension controls. Shutdown prevents new work and waits for the current sweep. Recovery preserves answers, candidate interview attempts and the profile, records a system audit actor, and requires an explicit new evaluation request. `INTERVIEW_EVALUATION_RECOVERY_ENABLED=false` disables scheduled recovery. The worker defaults to enabled outside tests.

Compiled-schema SQL qualification passed 21 cases across domain-worker operations 9, journal 7 and recovery 5. New coverage checks pause, suspension, concurrent workers, duplicate ticks, live-versus-abandoned claims, interruption history, audit actor and graceful shutdown. The 640 MiB ts-jest process exhausted its heap before assertions. Its original receipt is retained. The supported 768 MiB SQL profile passed with the existing resource guards. Evidence is in `evaluation-recovery-v42-768.sql.json` under `.runtime/interview-meeting-20261208`. Real-time eleven-minute passage and Production worker operation remain unverified.

## Admin API and UI

`GET /api/v1/admin/interview-evaluation-jobs/:id?stream=attempts|agents|aiRuns|inferenceReceipts&page=1&pageSize=25` requires the existing `settings.read` permission plus a transactionally rechecked active Admin role. Unknown query fields/streams and invalid pagination are rejected. Explicit metadata allowlists exclude private interview content. Each stream has a real SQL count and OFFSET/FETCH pagination under the read transaction; no50-row projection represents complete history.

The existing workflow registry now has an `interview_evaluation` source. The Frontend opens its typed detail from that row, separates technical attempts from interview attempts, shows unknown model/times honestly and polls only while visible. It exposes stored metadata rather than an inference-progress percentage. Read controls do not silently add authority to retry or cancel a hiring evaluation; those commands still require later domain-specific implementation.

## Actual scoped evidence so far

- Initial schema absence: original1-case SQL reproduction FAILED, retained in `journal-red.sql.json`.
- Schema fixture:1 PASS using explicit TypeScript schema metadata; not a Backend build qualification.
- Journal lifecycle fixture:7 PASS, including concurrent idempotent claims, multiple/reused AI-run links, stale/expired fencing, transaction rollback and protected migration rollback. The earlier precision defect run had5 PASS/2 FAIL and is retained; all7 passed after the binding fix.
- Integrated compiled-schema fixture:29 PASS across journal7, recovery4 and original recruitment18. Existing recruitment assertions were preserved and additional journal/AI-link assertions verify success, failure→retry and concurrent submission.
- Admin HTTP/SQL fixture:5 PASS, including401/403, role revocation,55 saved attempts/page3, persistence after Backend reconstruction, legacy Unknown and searchable job registry.
- Frontend focused tests: parser2, detail4 and registry2 PASS; original repository-detail test remains included. Full Frontend/build/browser qualification is recorded only after it actually finishes.
- Full Backend1445/206 and Frontend1066 actual tests PASS. Backend build/lint and strict compiler PASS; Frontend project-default strict compiler/lint/Webpack build PASS. Source/provenance mapping distinguishes later standalone E2E fixture additions from unchanged production/unit code; no default uninterrupted CI chain is invented.
- Browser7/7 PASS on build `MXirOmOSQWr3iGk3uRNQH`, explicit full-semantic/native profile; `.runtime/cv-monitor-20261204/browser-1796726796186/` contains actual video/screenshots and `evaluation-history-result.json`:55 SQL attempts, page3 has5 rows, refresh/read/Unknown model, Light/Dark/mobile. The earlier6-PASS/1-FAIL browser run exposed an inaccessible source selector; the UI now has an explicit accessible label and a stronger unit assertion. The failed run remains retained.
- Actual process-crash SQL1 PASS in `process-crash.sql.json`; the proof records the closed owned PID and compiled/helper hashes. No model call occurred.
- Cold Frontend TypeScript with an artificially imposed768MiB heap failed; the unchanged project-default incremental strict command passed. One build with a512MiB TypeScript-worker cap also failed. Installed Next worker behavior was inspected, then parent512MiB/worker1024MiB passed with the same startup/runtime RAM and disk guards and TypeScript enabled. All failures remain in original receipts.
- No real inference, model/runtime installation, primary mutation, main configuration change or service installation. No independent/model quality acceptance follows from these fixtures.
