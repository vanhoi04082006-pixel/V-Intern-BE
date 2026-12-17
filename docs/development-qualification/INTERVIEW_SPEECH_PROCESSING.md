# Interview speech processing — 09/12/2026

Overall meeting/supervision status remains **PARTIAL IMPLEMENTATION**. Owned STT/TTS HTTP/SQL processing, configurable protocol adapters and the media UI are now implemented. Current-source Frontend/browser qualification is being rerun; supervision/evidence and real speech quality acceptance remain open. See `INTERVIEW_MEETING_UI.md` for UI behavior and the exact proof boundary.

## Implemented authority

`speech/InterviewSpeechService` accepts PCM16 mono16kHz WAV for an existing owned, active interview meeting. Audio is capped at6MiB/180 seconds and validated from bytes. Client filenames, timing, identities, scores and model selections do not become authority. All-zero input has a recoverable audio-signal error; a nonzero signal is not proof of speech, identity or honesty.

`interview_speech_jobs` stores request/input/prompt hashes, parent interview/meeting/question, operation, room version/generation, worker/lease/deadline/heartbeat, actual timing, configured provider/model label, observed model when actually available, safe error and resulting draft link. Raw audio is kept only in the bounded HTTP-processing path, never written to SQL/files/object storage by this feature. Retention0 means no retained audio artifact; it is not a claim of secure memory erasure. The persisted transcript follows the existing owned interview data policy.

The `interview_speech` queue reuses `DomainWorkers`, SQL queue controls, worker suspension, Audit Log and command idempotency. It defaults to a global logical lease limit1 and per-process limit1 (`SPEECH_LOCAL_CONCURRENCY`,1–8). Pause/suspension/concurrency commands apply to new claims. A busy/paused queue rejects a new audio dispatch with an actionable status; it does not invent a durable audio backlog or queue position. The audio is not retained for automatic replay after a crash.

Logical live HTTP leases are distinct from physical model concurrency. Cancelling a socket cannot prove that a remote speech engine stopped computing. Physical cancellation, resource consumption and safe concurrency need target-runtime measurement and deployment limits. No inference-capacity claim follows from the SQL counter.

Before dispatch, during active-work heartbeat and before persistence, the service rechecks current account/permissions, interview timer, room version/generation, lease and delivered public question hash. Completed transcription, its new draft and audit commit together. The candidate confirms through the existing answer/follow-up authority in a separate atomic confirmation transaction; transcription itself never submits an answer or changes a score/result/attempt count.

Exact completed upload replay returns the original metadata without another inference. A changed body/audio under the same request UUID conflicts. Pending or previously ended requests do not start another inference; a new recording uses an explicit new intent. Pausing/leaving invalidates running speech and pending drafts and cancels owned local HTTP handles after the SQL transaction commits. Replaying an old successful pause acknowledgement does not cancel a newer recording. Expired leases become interrupted on owner refresh, with one audit and no replay. Graceful shutdown cancels/drains owned work and preserves interruption metadata; actual process-kill qualification is still separate.

## API and configuration

Under `/api/v1/recruitment/me/interviews/:id/meeting`:

| Endpoint | Contract |
|---|---|
| GET `/speech-capabilities` | Current owner/permission required. Returns configured/available/error for STT/TTS, with a bounded shared health cache. No endpoint/auth secret is exposed. A health response does not establish speech quality. |
| POST `/transcriptions` | Multipart `audio`, `requestId`, `questionId`, `kind`=`main`/`follow_up`, `expectedVersion`. Returns job/draft metadata; GET meeting snapshot returns the owned transcript/current job. Existing authenticated recruitment rate limits remain enabled. |
| POST `/question-speech` | Question identity/version/request UUID only, never arbitrary client text/model/score. Server loads the authorized delivered main/follow-up prompt. Returns bounded validated WAV with `X-Speech-Job-Id`, `X-Speech-Prompt-Hash`, `X-Speech-Generation`, `X-Speech-Room-Version`; production CORS exposes these and `Content-Encoding`. |

Responses use no-store.401/403/404 protect authentication, current permission and ownership;400/413 bound input;409 covers stale/conflicting/cancelled work;503/504 expose technical unavailability/timeout. A technical failure never becomes a hiring rejection. OpenAPI describes the multipart fields/limits.

Central deployment settings are separate from the existing application AI provider:

- `INTERVIEW_MEETING_ENABLED`: opt-in; default false.
- `SPEECH_STT_PROVIDER`: `disabled` or `whispercpp`; `SPEECH_STT_BASE_URL`, optional `SPEECH_STT_AUTH_TOKEN`, optional `SPEECH_STT_MODEL_LABEL`.
- `SPEECH_TTS_PROVIDER`: `disabled` or `piper_http`; `SPEECH_TTS_BASE_URL`, optional `SPEECH_TTS_AUTH_TOKEN`, optional `SPEECH_TTS_VOICE`.
- `SPEECH_ALLOWED_NETWORKS_JSON`: deployment CIDRs; default `[]`. Remote DNS needs explicit networks. Remote plaintext, URL credentials, redirects, metadata/forbidden resolved addresses and TLS bypass are refused.
- `SPEECH_REQUEST_TIMEOUT_MS`:1000–120000; default30000. Provider kinds cannot switch to Cloud/Mock fallback. Existing main `.env`/AI model mappings were not edited.

The adapters implement the official [whisper.cpp HTTP transcription contract](https://github.com/ggml-org/whisper.cpp/blob/master/examples/server/README.md) and [Piper HTTP synthesis contract](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_HTTP.md). The existing connection-time DNS/IP boundary is reused. Returned WAV/JSON streams have actual byte/type/length bounds and cancellation. Configured model/voice labels remain distinct from observed models: transcription/synthesis responses that do not identify a model keep observed model Unknown. No runtime/model installation or real inference occurred.

Consent/policy versions are now `interview-media-v2` / `interview-meeting-v2`. They disclose transient server audio processing and no retained recording. The media UI presents this policy and requires explicit browser permission before capture; refresh restores SQL state with devices off. Camera/display recording remains disabled until its separate consent, access, retention and quota controls exist.

STT and TTS share the persistent logical speech admission limit and completion fencing. TTS does not advance the answer generation and does not retain its binary result: replaying a completed TTS intent returns410 `SPEECH_AUDIO_NOT_RETAINED`, rather than quietly synthesizing again. A deliberate Listen action uses a new request UUID. Only measured metadata and the prompt hash enter SQL/audit.

`SpeechMediaBudgetGuard` reserves bounded upload/output HTTP slots before multipart buffering or audio response streaming, retaining slots through response finish/close. Defaults are2 upload and2 output requests; `SPEECH_UPLOAD_HTTP_SLOTS` / `SPEECH_OUTPUT_HTTP_SLOTS` allow1–8, and `SPEECH_HTTP_TIMEOUT_MS` bounds the whole HTTP lifetime. These RAM/slow-client controls are distinct from SQL logical inference leases. The native partial-upload fixture proves that a third concurrent partial request is refused before a business job exists; closing the two owned connections frees the slots.

## Actual development evidence — historical v36 and subsequent focused runs

Evidence root: `.runtime/interview-meeting-20261208/`.

- 38 focused speech unit/protocol/registry tests PASS with real local HTTP fixtures and generated PCM bytes. They cover disabled/malformed configuration, health coalescing/shutdown, WAV/media bounds, redirect, forbidden DNS destination, immutable route allowlist, rate limit, timeout/cancellation, bad/empty/cut/unavailable responses and endpoint recovery. This is **MOCK VERIFIED** protocol/functional evidence, not speech/model quality.
- Speech HTTP/SQL15 PASS: authentication/ownership, real multipart/size rejection, leased processing/draft/confirmation, pending/completed duplicate detection, explicit recovery after endpoint availability, pause, cancellation before/between admission/dispatch, simultaneous completion, permission revocation, stale question, expired lease, old pause replay, audit rollback, graceful shutdown and Backend reconstruction. The final compiled-schema aggregation includes the complete policyv2 source.
- Worker/migration14 PASS across3 suites, including all original worker assertions, full paged catalog, CV controls and speech global/local admission. The catalog now has12 entries; tests preserve the original9/11 migration-phase assertions and require every original key plus speech. No old assertion was removed to hide a regression.
- Frontend parser/worker controls8 PASS. The speech queue uses its own limit draft rather than sharing the CV input value. Full Frontend1068 PASS, typecheck/lint0/build PASS; build `IujQ3FUbhClfmPVNk6kfF` has **no current browser acceptance yet**.
- Full Backend1489/213 PASS, strict compiler/lint0/Nest build PASS. Final compiled-schema SQL aggregation `speech-final.sql.json` passed65/65 across6 fresh isolated suites: speech HTTP15, speech schema/admission3, meeting HTTP18, meeting schema2, original worker9 and original recruitment18. All successful fixtures were disposed by the owned-fixture runner. The other94 registered SQL suites still need the final current-source gate; no whole-registry claim is made.

The stronger real SQL lock probe reproduced a retained count-lock cycle (bounded1-second lock timeout) and a separate pre-dispatch cancellation leak:5PASS/2FAIL retained in `speech-lock-red-1796778993613.receipt.json`. The count query now uses statement-scoped read-committed locks under the existing queue-control lock, which still serializes all admissions. Cancelled requests close their owned lease even if the registry callback never starts. The unchanged strong assertions passed after the fixes. Earlier weaker probes that passed are retained and are not substituted for the reproduced/fixed proof.

Subsequent focused proof: STT/TTS/HTTP-budget SQL22 PASS in `question-tts-green-1796781028857.receipt.json`; speech protocol/runtime/budget unit42 PASS in `speech-media-budget-green-1796780951498.receipt.json`. Frontend PCM/worklet/capture/media/camera tests have focused receipts under `.runtime/interview-meeting-20261208`. Full final UI/build/browser evidence supersedes the historical counts only after the actual rerun passes with unchanged source. All FAIL/SAFE_STOP and reruns are retained.

Remaining non-hardware work includes current-source full Frontend/SQL/browser qualification, actual owned speech-process crash test, Admin speech job history/actions and supervision/evidence. Spoken clarification has not yet been added; existing text clarification remains available. Native runtime/model version compatibility, Vietnamese/English STT/TTS quality, latency, real microphone/camera and physical model concurrency remain separate production/hardware acceptance gates. Independent golden-label review remains pending and does not block implementation.
