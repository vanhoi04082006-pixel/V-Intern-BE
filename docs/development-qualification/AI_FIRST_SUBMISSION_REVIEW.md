# AI-first submission review and student feedback

User-approved rule, 2026-12-08: the instructor reviews a submission only after AI and trusted checks propose acceptance for its current immutable commit. This operational rule is separate from offline human verification of Golden Dataset reference labels.

## Authority and persistence

`SubmissionsService.review` retains reviewer scope, active-role, self-review, task version, assignment, participation penalty and commit freshness checks. Under the existing task/submission transaction locks it rejects active AI jobs and requires the **latest** persisted review to be `awaiting_instructor` for exactly the submitted SHA. This applies to both approving and returning a submission, including Admin. The acceptance status is written by the existing code-review policy after trusted checks and AI evidence have been validated; no new score threshold is introduced.

`overrideReason` is removed from the review DTO and both frontend forms. The strict HTTP validation rejects the retired property; direct service callers cannot use it to bypass the gate. The final audit records `acceptedAiReviewId` and SHA. Existing historical audit entries are preserved. Repeated requests retain the existing finalized-submission behavior and authorization checks.

An old submission without a recorded commit cannot be manually approved through this endpoint. It needs valid repository/workflow evidence and a fresh eligible submission/review; no historical row is automatically rewritten or replayed. AI offline, cancellation, missing trusted runner or inconclusive evidence do not imply a rejected student result. Existing retry/withdraw/resubmit authorities remain in effect.

## Student presentation

Persisted notification event types now include the outcome: `task.ai_review.needs_changes`, `task.ai_review.awaiting_instructor`, `task.ai_review.inconclusive`, `task.reviewed.approved`, `task.reviewed.rework`. The existing `task` preference category, recipient scoping, transaction and task link remain in use. Previously persisted event types remain readable; their outcome is not guessed from free text.

Both inbox variants and bells preserve the event type. Rework receives an explicit red warning badge; the primary student inbox also keeps a red border/background after it is read. Approved work has a separate confirmation label. Notification text preserves line breaks and separates proposed/official score, feedback and next step.

The primary task UI separates overview/proposed AI score, findings with severity and file/line, trusted checks/logs, limitations and next action. The classic task UI retains source links and execution evidence while adding section headings and a red rejection warning. Official instructor results have a separate structured panel with final score, late penalty where applicable, feedback and next step. Text is escaped React content, not interpreted HTML. No fake progress is added.

Instructor controls poll active persisted jobs and unlock after the latest current-commit acceptance; they expose no manual bypass. Student polling and state reload preserve comment drafts. After official approval, the UI does not continue to claim that instructor approval is pending.

The primary instructor form now handles `PARTICIPATION_PENALTY_CONFIRM_REQUIRED`: show the server-computed original rubric, deduction and final score, require explicit acknowledgement, and invalidate that acknowledgement when a rubric score changes. Feedback drafts survive the response. The Backend formula and penalty authority are unchanged. Two failing regression cases were retained before the fix (49 PASS/2 FAIL), then the focused suite passed51 and the full Frontend suite passed1059.

## Earlier incremental checks (retained)

- Native deterministic contract/static render checks: **13/13 PASS**, `submission-review-native-1796702453531.log`.
- Focused Backend service/security/notification tests: **29/29 PASS**, `submission-review-be-1796702515050.log`.
- Focused Frontend result/form/polling/parser and existing feedback regressions: **49/49 PASS**, `submission-review-fe-1796702582278.log`.
- Backend full unit: **1436/205 suites PASS**, zero skipped; lint zero warnings, strict typecheck and build PASS, `operational-alert-backend-v1-1796702599704.json`. The subsequent change to the SQL security fixture requires its own rerun; it changes the expected legacy manual-review behavior to the newly authorized refusal and adds HTTP override rejection, preserving foreign/self access assertions.

Evidence is in project `.runtime/domain-operations-20261204/`. Initial focused Backend attempts were **SAFE_STOP before execution** and remain recorded. They are not RED test failures. The completed SQL/HTTP/current-build browser evidence is recorded below; whole-project qualification remains separate. No real AI, cloud calls, primary database mutation, deployment or independent human review is claimed.

## Final completed slice, 2026-12-08

- Full Backend **1436/205 PASS**, lint0, strict typecheck/build PASS. Source-matched completed gates are recorded in `operational-alert-backend-v1-1796706207241.json`; the original pre-unit RAM stop and separate full Jest GC invocation are explicitly retained, without representing them as one uninterrupted chain.
- Full Frontend **1059 PASS**, typecheck, lint0 and build PASS: `operational-alert-frontend-final-1796704254164-commands.json`.
- Real isolated SQL **35/3 suites PASS**: `submission-review-sql-v1-1796706161432.json` (worker/alert history, HTTP security and submission notifications). All successful owned databases were disposed; earlier stopped/failed fixtures remain preserved.
- Native **37 PASS**, zero skipped: `submission-final-native-1796706232053.json`, including current Windows read-only/injected service fixtures, alert shutdown, strict browser evidence contracts and safe policy/render checks.
- Actual browser **7/7 PASS**, final build **`7SOA7amHeCAzrOASpJFJe`**: `.runtime/cv-monitor-20261204/browser-current-submission-v29-1796705642973.json`. Student warning measured `rgb(192, 39, 45)`; read/refresh, findings/check logs, no instructor confirmation before acceptance, actual instructor approval over HTTP201, accepted-review audit correlation, student re-login and mobile official85/100/no overflow are verified. GitHub freshness and persisted AI checkpoints are explicit synthetic external-integration fixtures; no actual AI inference or independent review occurred.

Current UI evidence: `.runtime/cv-monitor-20261204/browser-1796705655563/`, including `student-ai-rework.png`, `student-red-notification.png`, `instructor-confirmed.png`, `student-approved-mobile.png`, `student-approved-notification.png` and actual interaction videos in `role-feedback-video/`. Earlier browser failures and the RAM stop remain recorded; selector ambiguity, missing fixture fields/feedback constraint and the style-probe expression were corrected without changing assertions, database constraints or timeouts.

`targeted-qualification-20261208-v32.json` selects this completed slice. The other88 SQL registry suites, broader cross-role/state/theme and all-Agent domain matrix, load/DR/deployment/security gaps and later real-hardware acceptance remain separate. This is not completion of the entire Production Readiness prompt. The independent Golden Dataset label counters remain zero.
