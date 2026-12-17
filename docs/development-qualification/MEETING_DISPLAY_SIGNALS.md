# Consented display-source lifecycle

Implementation scope: **PARTIAL IMPLEMENTATION** of MEET-04A/B/C. This slice provides browser-permission-driven local display preview and persisted finite lifecycle metadata. It does not transmit screen frames, audio, window titles, URLs or images to an observer or model. Remote visual supervision, evidence review/appeal and real OS permission-picker acceptance remain separate work; this is not a cheating detector.

## Runtime behavior

- The candidate explicitly grants the current SQL-backed signal consent, then explicitly selects a display source. No capture request is issued on mount, refresh or consent grant alone.
- `MeetingDisplay` calls `getDisplayMedia` with audio disabled and a five-frame-per-second requested limit. It shows the browser-reported monitor/window/tab source or Unknown; a window/tab/unknown source is never described as confirmed whole-screen capture. No device label or source title is read or sent.
- Capture is released on user stop, track interruption, unmount, meeting leave/pause/terminal state or consent revocation. Pending permission responses are generation-fenced; a late stream is stopped without being attached or reported. A denied picker can be retried explicitly and never produces a failed interview decision.
- The parent keeps a bounded eight-event in-memory send queue, serial dispatch and a 5.1-second interval. Pending events have their original observation time and UUID. There is no persistent offline replay. Revocation/leave clears queued events and aborts the pending request; transport uncertainty or overflow pauses collection and asks the candidate to reload the authoritative consent state.
- SQL remains authoritative for current authorization, room revision, consent revision, server time, deduplication, rate limit, total-event budget and seven-day retention. Metadata events use the existing Admin timeline and audited paginated SQL API. They do not enter interview scoring or hiring decisions.

## Consent and migration

Policy `browser-signals-v2` adds the explicit display-metadata disclosure. Existing v1 consent rows remain unchanged and no longer authorize collection; the user must grant the current policy again using the current consent revision. New migration `1797321600000` extends the existing type CHECK constraint without recreating the signal or consent tables. Downgrade refuses to remove support for existing display history. The original empty-migration reversal fixture now reverses/reapplies this dependency in order.

Sources: Backend `meeting-signal-policy.ts`, `interview-meeting-signals.service.ts`, migration `1797321600000`, HTTP/SQL and browser meeting fixtures; Frontend `src/ui-ux/components/student-ext/meeting-display.tsx`, `meeting-signals.tsx`, typed APIs and Admin timeline.

## Qualification evidence so far

Under `.runtime/interview-meeting-20261208/`:

- `meeting-display-focused-v49-1797321383812.receipt.json`: FAIL before test startup because the installed Vitest does not support `--minWorkers`. The unsupported CLI flag was removed; no assertion was changed.
- `meeting-display-focused-v50-1797321421824.receipt.json`: 11 tests/2 files PASS for capture and existing camera lifecycle.
- `meeting-display-integrated-v51-1797321847724.receipt.json`: 33 tests/4 actual files PASS for candidate meeting/media/consent/API integration. A nonexistent Admin filename in the requested filters was not counted as a tested file; the real Admin tests are selected in the following rerun.
- `meeting-display-policy-v52-1797322023561.receipt.json`: 20 Backend policy cases PASS, including finite display kinds, private-field rejection and v1 consent rejection.

Strict compilation, real SQL migration/HTTP/restart/Admin/audit behavior, updated Admin UI tests, full frontend gates and current-build browser video are pending for this slice. The browser fixture uses a synthetic canvas MediaStream in place of the OS picker: it may verify actual browser UI/track/HTTP/SQL lifecycle, but cannot verify OS desktop selection or real-world visual coverage. No inference, external paid call, semantic quality, human review or production acceptance is implied.
