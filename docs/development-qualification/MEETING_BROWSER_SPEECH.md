# Browser voice meeting — current user priority

Status: **PARTIAL IMPLEMENTATION; UI INTEGRATION NOT VERIFIED**. The user explicitly replaced the server-speech direction with browser speech and asked to pause the production-readiness prompt, complete the existing three-role functionality, then test it. Existing server adapters, workflows and evidence are preserved; they are not the default meeting speech transport.

## Intended and implemented path

1. Display the actual authorized AI question and existing persisted conversation beside a large local camera preview.
2. Use `speechSynthesis` and a selected browser voice to read the text. Prefer a local Vietnamese voice. Remote voices are not selected without the separate browser-service acknowledgement. Initial page load/refresh never starts speech or a microphone. After Join or the first explicit Listen, automatic reading may read each new question/clarification once; rerenders and pause/resume do not manufacture a new question.
3. Use `SpeechRecognition`/`webkitSpeechRecognition` only after explicit microphone action and acknowledgement. Browser services may process audio online; show this before activation. No language-pack installation or download is performed. Unsupported/denied/network/silence states retain manual text input and never reject an interview.
4. Show interim recognition locally, then preserve the final text as an editable draft through the existing `saveMeetingDraft` API. Do not send audio to the V-Intern STT server in browser mode. A captured utterance never submits an answer automatically.
5. Confirm the exact current text/hash through the existing parent `saveMeetingAnswer`/confirmation authority. Existing SQL ownership, question/room revision, authorization, interview attempt count, timer and text-scoring rules remain authoritative.

The original server-speech regression suite explicitly selects `speechMode="server"`; its assertions remain in place. A separate suite tests the new browser-default contract. This preserves legacy coverage instead of pretending old transport expectations describe the new default.

## Source

Frontend `src/ui-ux/components/student-ext/`: `browser-speech.ts`, `use-browser-meeting-media.ts`, `meeting-conversation.tsx`, `interview-meeting.tsx`, `meeting-camera.tsx`, `student-recruitment.tsx`; separate browser-adapter and browser-meeting integration tests.

The controller has bounded permission, recognition and stop timers, a5,000-character draft limit, generation fencing, serialized device operations, callback detachment and cancellation on leave/question change. It reads cumulative recognition results without duplicating final text. Errors and unsupported browsers produce actionable text fallback. No synthesized finding, cheating verdict or score comes from this adapter.

## Evidence and pending checks

- `.runtime/interview-meeting-20261208/browser-speech-light-v55-1797324088706.json` and its log: **14/14 deterministic browser-adapter tests PASS**, Node environment, synthetic speech APIs, original resource reserve805,306,368 bytes and disk guard retained. No actual audio, external recognition or model endpoint was called.
- `browser-meeting-light-v56-1797324284821.json`, `browser-meeting-light-v56-1797324321404.json` and `browser-meeting-threads-v57-1797324408014.json`: **SAFE_STOP** for low host RAM. These are not UI test passes or assertion failures. The isolated single-thread attempt retains file isolation and original assertions.
- The five owned preview Node processes were stopped. Idle SQL used for that preview was stopped only after a read-only check showed no other user connections. OpenCode, MEmu and all Headroom processes remain running as requested.
- Current React integration, frontend typecheck/lint, live browser layout/voice/microphone acceptance and three-role functional verification remain pending. The newly written code is not called fully working or demo-ready until those checks finish. Prior build/video results are historical and do not qualify this UI change.
- `browser-ui-wait-v58-1797324767739.json`: after180 seconds, available RAM was762,617,856 bytes, below the targeted UI-start reserve1,395,864,371 bytes. No UI tests were dispatched. OpenCode, MEmu and Headroom were preserved. Existing test/runtime safety guards were not lowered.

Browser support and processing location must be tested on the actual browser. [MDN SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) documents server-based recognition on some browsers and limited compatibility; [MDN voice locality](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesisVoice/localService) describes the browser voice locality indicator. Mock speech verifies orchestration, not Vietnamese accuracy, voice quality or universal browser support.
