# All-Agent corpus collection — 07/12/2026

Implementation now covers read-only production-contract collection for cv-analyst, role-matcher, interview-coordinator, interview-conversation, interview-evaluator, project-planner, code-reviewer, learning-mentor, performance-advisor, replacement-advisor, instructor-assistant, knowledge-assistant and cv-quality-screening. Advisory contracts remain distinct. Existing service prompts were extracted verbatim into shared modules; no scoring, authorization, provider mapping or domain mutation authority changed.

Two collector defects were found through RED tests and corrected: interview transcripts use `type`, so filtering a nonexistent `kind` dropped actual question/answer evidence; Backend `decideRecruitment` returns lowercase `passed`, so an uppercase comparison misreported proposals. Production hiring arithmetic was unchanged. All 65 immutable transcripts now retain actual question/main answer/clarification/separate follow-up context. Exact score 70 remains a failure under the existing strictly-greater-than-70 rule; 70.1 and 80 pass the arithmetic contract. No expected output was edited to fit a model result.

| Gate | Actual result | Evidence under project `.runtime/domain-operations-20261204` |
| --- | --- | --- |
| Guarded native collection/review cases | 32 PASS, 0 failure/skip/cancel/todo | `quality-all-agents-native-v2-1796635014612.json` and pinned log |
| Complete immutable corpus fixture pass | 145 items, 431 fixture calls, zero excluded/unprocessed | `quality-all-agents-native-v2-1796635014612-matrix.json` |
| Technical failures | All thirteen route contracts: invalid output, provider unavailable, timeout, active cancellation; no technical rejection or timeout replay | Same native receipt and matrix test source |
| Offline review handoff | Actual 145-item export, corpus/sample/request/output provenance, blank reviewer fields, exclusive writes | `quality-review-handoff-20261207-v1/manifest.json`, `review.csv`, `review-items.json` |
| Backend application regression | 1415 tests/202 suites, full lint0, strict noEmit and build PASS after shared prompt extraction | `quality-advisory-backend-v1-1796626233723.json`, unit report and logs; later additions are CJS-only fixtures/tools |
| Actual isolated SQL domain regression | 75 PASS across eight suites; successful fixture databases disposed | `quality-agent-sql-v1-1796634806267.json`, `.sql.json`, per-suite reports |
| Human/independent/approved labels | 0 / 0 / 0 | Unchanged corpus manifest and unconfirmed review handoff |
| Semantic/fairness/OCR/model quality | NOT VERIFIED | Future approved references and actual runtime measurements required |

The native providers are explicit in-memory protocol fixtures. The 431 calls are not inference throughput, users, queue depth or semantic quality. The synthetic parser boundary in this complete-corpus pass does not test OCR or layout understanding. Existing PDF/parser and HTTP/SQL evidence remain separate.

Optional conversation collection uses partial technical fragments and a phase-only synthetic follow-up rubric, not a complete ten-question domain session. Its outputs require review for relevance, greetings, duplication and answer leakage. Optional coordination uses supplied synthetic slots without booking, capacity claims or credentials/email delivery. Advisory empty-evidence contexts never create final scores, placements or replacement decisions. Career fixture version 1 is not a persisted SQL catalog version. All stage request hashes and context versions are available to reviewers.

No Ollama install, model download, real inference, cloud call, SQL primary mutation, main environment/provider change, commit, push, merge, deployment or Windows service installation was performed. Current complete-source browser qualification must be refreshed after new source/tool files. Full-role business journeys, remaining all-Agent domain failure/restart/authorization coverage, broader mixed/fault/soak/load and outstanding DR/operations work are still separate non-hardware gaps. This gate is MOCK VERIFIED, not whole-prompt or Production acceptance.
