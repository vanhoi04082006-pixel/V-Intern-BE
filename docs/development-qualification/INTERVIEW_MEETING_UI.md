# Meeting UI — development integration, 09/12/2026

Status: **PARTIAL IMPLEMENTATION** for the complete meeting and supervision requirement. On 13/12 focused meeting tests passed 13 cases. The UI compares SQL room versions and turn generations before applying responses, so an older polling response cannot undo a confirmed pause. The related failing test and passing rerun are preserved. The 09/12 application checkpoint passed Backend 1493/214, Frontend 1106/324, compiler/lint/build and isolated SQL 72/6. A fresh complete Frontend run and browser recording remain pending. The last build `jPvVI0Lzs9NKeT45GTcC5` predates the polling fix and hit the RAM guard during earlier browser attempts. The Windows speech changes passed 7 native preflight fixtures and 7 package/runtime manifest tests on 13/12.

## Candidate flow and state authority

`student-recruitment.tsx` offers **Chuyển sang meeting** in an existing active interview. This preference alone is saved in sessionStorage; interview state, consent, command history, drafts, speech jobs and confirmations remain in SQL. Opening or refreshing the view never enables a microphone/camera, speaks an old question, consumes another attempt or extends the interview timer.

The candidate acknowledges `interview-media-v2`, joins the existing room and explicitly chooses **Nghe câu hỏi**, **Thu âm câu trả lời** or the optional local camera preview. The displayed question remains available as text. STT/TTS unavailability permits the existing text answer flow and cannot become a hiring rejection.

Audio recording uses a same-origin AudioWorklet and an actual16kHz AudioContext. The processor mixes its input to one channel, emits bounded PCM16 batches and stops at180 seconds. The client validates the sample budget and builds a real RIFF/WAV. The server independently validates bytes/type/duration and HTTP admission; client checks are not a security boundary. No browser SpeechRecognition or undisclosed browser cloud speech service is used.

**Dừng và chép lời** sends the bounded audio to the configured server STT adapter. The returned text is a persisted draft, not an answer. The candidate reviews/edits it and explicitly confirms. Edited text is persisted first; confirmation binds the resulting turn ID, transcript hash, question, room version and generation. The existing answer authority then advances the same conversation. The shared parent submission latch prevents fast duplicate voice/text submissions.

TTS receives only the server-delivered public question identity. The client checks returned job/version/generation metadata against a fresh SQL snapshot before playback. Captions remain visible, and a browser autoplay refusal offers a manual Play button. Audio object URLs, tracks, contexts, pending requests and playback are owned resources with cleanup; no audio/video is retained by the Frontend feature. Refresh restores the SQL draft/status and leaves devices off.

Camera preview is explicitly optional and local. It is not a claim of recording, supervision, identity verification, phone detection or cheating detection. The complete supervision event/evidence workflow remains a separate open task.

The 15/12 meeting changes bring clarification into the meeting panel and explain how to continue when meeting or speech is unavailable. Playback stops when SQL advances the turn generation. The transcript appears as soon as its matching question arrives, and a pause followed by a resume clears the transcript cancelled by SQL. A successful poll clears the connection error and restores the available speech controls. The scoped Frontend run passed 27 tests across three files. Lint passed on the four affected TSX files. The two failing transcript checks, failing recovery check and their passing rerun are preserved. The browser fixture now checks the actual playback event and awaits execution on the final build. See `INTERVIEW_MEETING_DEMO.md` for rehearsal steps.

## Source and test boundaries

| Area | Source | Automated coverage |
|---|---|---|
| Authenticated transport and bounded WAV download | FE `src/lib/auth/api-client.ts`; BE CORS exposed headers in `src/main.ts` | `speech-audio.test.ts`, existing download/error-guidance tests |
| SQL meeting API adapter | FE `src/ui-ux/lib/api/interview-meeting.ts` | `interview-meeting.test.ts` |
| Consent/status/draft confirmation | FE `.../student-ext/interview-meeting.tsx` | colocated `interview-meeting.test.tsx` |
| PCM encoder/worklet/capture | FE `meeting-audio.ts`, `meeting-capture.ts`, `public/audio/interview-pcm-v1.js` | PCM byte/rate/budget, silence, flush, permission, cancellation and resource-lifetime tests |
| Playback and media coordination | FE `meeting-media.ts`, `meeting-camera.tsx` | late permission, stale TTS, overlap, object-URL cleanup, explicit camera and track cleanup tests |
| Existing conversation integration | FE `student-recruitment.tsx`, `recruitment-interview.ts` | existing answer tests plus persisted voice-confirmation integration |
| Actual final-build browser/SQL | BE `test/support/meeting-browser-fixture.ts`, invoked by the existing seven-case browser suite | Chromium fake devices, real worklet/multipart/CORS/SQL, refresh/edit/confirmation, offline/recovery, pause, mobile/dark and video; result must be checked from its actual receipt |

The browser fixture is an HTTP speech protocol server. Its synthetic transcript and tone do not establish Vietnamese recognition, pronunciation, conversational naturalness, quality/fairness or inference capacity. Native engine/model installation, real audio quality, real devices and physical cancellation/concurrency remain production validation gates. No engine/model has been installed or called in this development qualification.

## Reference contracts

- [MDN AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet): secure-context audio processing and processor lifecycle.
- [MDN getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia): explicit permission, device constraints and asynchronous permission completion.
- [MDN AudioContext constructor](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/AudioContext): requested versus actual sample rate and unsupported configurations.

See `INTERVIEW_SPEECH_PROCESSING.md` for SQL leases, protocol adapters, network boundaries and the distinction between a logical HTTP lease and actual remote model cancellation.
