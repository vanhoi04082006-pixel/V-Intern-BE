# Interview meeting implementation — 09/12/2026

This is an incremental implementation record. The complete voice meeting and supervision feature remains **PARTIAL IMPLEMENTATION**. The existing text interview remains the authority and the default experience. No microphone, STT/TTS, camera or browser meeting acceptance is inferred from the SQL tests below.

## Implemented and exercised

`InterviewMeetingService` attaches one durable meeting to an existing owned, active, ten-question interview. Join, pause, resume and leave have persisted request identities, canonical intent hashes, version checks and an atomic Audit Log. A reconnect reads the saved state; it does not start another interview, extend the deadline, increment the interview attempt or change the profile/result. Leave only leaves media mode.

`InterviewMeetingTurnsService` stores a bounded transcript draft against the delivered question, its public prompt hash, main/follow-up kind, room version and server generation. A new draft supersedes the previous ready draft. Pausing or leaving invalidates pending drafts. Confirmation uses the existing answer/follow-up authority **inside the same SQL transaction** as the confirmed turn and audit. It does not call the public HTTP answer endpoint or nest a transaction. Concurrent confirmation/replayed acknowledgement cannot create another answer. A changed hash, prompt, current question, generation, permission or deadline prevents a new mutation.

The snapshot derives effective expiry from the original Backend deadline. It does not manufacture completion times or a hiring rejection. Stored meeting status and effective interview status are separate. Current turn is intentionally one current draft/confirmation, not a claim to expose the full history. Admin meeting history and supervision timeline remain a later slice.

## API contract

All paths are under `/api/v1/recruitment/me/interviews/:id/meeting`. All identity comes from the authenticated principal. Unknown and foreign interviews return404. Responses are `Cache-Control: no-store`. Every read requires current `recruitment.view.own`; mutations require current `recruitment.answer.own`, rechecked transactionally with an active account and direct/group-inherited permissions. The existing per-user interview-chat limit remains enabled; SQL also bounds command/draft storage per interview.

| Method/path | Input | Result |
|---|---|---|
| GET `/` | None | Enabled flag, saved meeting/current turn, server time, original interview timer/attempt, policy, effective status |
| POST `/commands` | `requestId` UUIDv4, `action`, integer `expectedVersion`; join also requires `consentVersion` | Durable command acknowledgement: request/session/meeting IDs, status, version, appliedAt |
| POST `/turns` | `requestId` UUID, `questionId`, `kind`=`main`/`follow_up`, `expectedVersion`, `text`1–5000 characters | Immutable draft identity, question/kind, room version, generation, prompt/transcript hashes, creation time |
| POST `/turns/:turnId/confirm` | `expectedVersion`, exact `transcriptHash` | Durable saved acknowledgement with original answer identity/time where applicable |

Command actions are `join`, `pause`, `resume`, `leave`. Initial join expects version0; later controls use the snapshot version. A state-changing control increments the version. A no-op control still has its own durable acknowledgement. Join from left requires the current consent again. Paused rooms use resume. A retry reuses its original UUID/body; changing a body under the same UUID returns409. Original successful acknowledgements may describe an earlier state: **read GET snapshot for current state** rather than treating replay as a fresh activation. The same principle applies to draft/confirmation acknowledgements.

`INTERVIEW_MEETING_ENABLED=true` is the opt-in Backend flag; default is false. This flag currently enables the implemented lifecycle API only. It does not assert configured speech capabilities. Turning it off prevents new join/resume/draft/confirmation mutations but keeps persisted state readable, original successful acknowledgements replayable, and leave available. Existing text interview remains available. The main `.env` was not edited.

The original core checkpoint used policy/consentv1. The subsequent speech slice uses `interview-meeting-v2` / `interview-media-v2`: transient audio processing with no retained recording, text fallback and client-reported supervision only. See `INTERVIEW_SPEECH_PROCESSING.md` for the implemented upload/lease/API path. The core control/draft routes themselves do not capture media. Draft transcripts are owned interview data in SQL; audit details contain IDs/state/generation, not transcript or rubric contents. No score/pass/fail field is accepted.

## Development evidence

Evidence root relative to the workspace: `.runtime/interview-meeting-20261208/` (work began08/12 and continued09/12).

| Gate | Actual result | Evidence |
|---|---|---|
| Meeting control unit contract |6 PASS | `policy-green.tests.json`, `meeting-policy-green-1796728412909.receipt.json` |
| Additive migration reversal/reapplication |2 PASS | `meeting-integrated.sql.json` |
| Authenticated HTTP/SQL lifecycle/turns |18 PASS | `meeting-integrated.sql.json`, per-suite raw Jest log/JSON |
| Original recruitment regression, including answer/evaluation assertions |18 PASS | Same integrated receipt; original assertions retained |
| Strict full-program compiler |PASS | `meeting-strict-typecheck-1796776245566.receipt.json` |
| Full Backend lint |PASS, no diagnostics | `meeting-backend-lint-1796776253492.receipt.json` |
| Full Backend unit/build |1451/207 PASS, build PASS | `meeting-backend-unit-1796776260420.receipt.json`, `meeting-build-1796776320108.receipt.json` |

The integrated SQL run passed38/38 in3 fresh synthetic databases; all three successful fixtures were disposed by the existing owned-fixture runner. No primary database reset or model call occurred. Tests cover401/404/403, active account/role revocation even without HTTP guards, duplicate intent, changed payload, stale version, leave/rejoin, app reconstruction, expiry, disabled feature, audit-fault rollback, bounded input, private-rubric/audit-content canaries, superseded drafts, concurrent confirmation/replay, existing text answer conflict, pending follow-up and stale delivered prompt. App reconstruction is not an actual process-kill claim for meeting; actual process crash remains to qualify separately.

Preserved RED/FAIL evidence includes missing module/route/table, shared-user test rate limit (fixed by case-owned accounts, no production limit change), invalid SQL `nvarchar(5000)` (fixed to `nvarchar(max)` plus5000 UTF-16-code-unit database/API bounds), and mixed-case GUID output (fixed canonical API IDs, no assertion relaxation). The intermediate16PASS/1FAIL result remains retained. Failed synthetic fixtures remain owned and retained for the existing backup/cleanup process.

## Remaining implementation and acceptance

The later speech slice implements audio limits, STT/TTS protocol transports, health/configuration, owned transcription HTTP leases and graceful interruption/reconstruction. Remaining work: microphone/camera/display permission UI and cleanup; authorized TTS/playback/interrupt/replay coordination; actual process crash; supervision event provenance/limits; evidence access/retention/budgets; Admin paged timeline; actual browser media fixtures/video; broader final qualification. No recording toggle will be exposed before consent, access, retention and quota enforcement exist.

Protocol research only: the official [whisper.cpp server](https://github.com/ggml-org/whisper.cpp/blob/master/examples/server/README.md) documents multipart WAV transcription, and the official [Piper HTTP API](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_HTTP.md) documents WAV synthesis. No runtime/model was installed or exercised. Provider version compatibility, native Windows deployment, licensing, Vietnamese quality and resource/latency/concurrency must be verified separately before adoption/acceptance.
