# Local operations snapshot alerts

The existing Admin-authorized `GET /admin/ai-operations/local` response includes `alerts`. The UI polls through the existing resource lifecycle and replaces the previous snapshot, including recovered conditions. It does not invoke inference, acquire another SQL connection, mutate controls or create an audit mutation for a read. Existing route RBAC protects every measurement and alert.

Policy `local-operations-v1` is a diagnostic default, not a service SLO or a qualification resource guard. It does not alter test admission, worker capacity, business rules or scoring.

| Code | Firing condition | Measurement scope |
|---|---|---|
| HOST_RAM_LOW | Free host RAM below 1 GiB | API host, point in time |
| PROJECT_DISK_LOW | Available project-filesystem space below 2 GiB | Existing containing-filesystem source |
| SQL_POOL_WAITERS | At least one pending acquisition | Existing primary MSSQL pool, point in time |
| HTTP_SERVER_FAILURES | Failure fraction at least 5%, with at least 100 completed requests | API process lifetime; HTTP 5xx and prematurely closed requests |
| LOCAL_AI_UNAVAILABLE | Selected local AI is offline, configuration invalid, model absent or metadata response invalid | Existing bounded runtime metadata probe; no generation |

Unknown/missing/inconsistent measurements remain `unknown` with a null observed value. Low request volume does not establish a healthy failure rate. Unselected local AI and strict synthetic Mock mode produce `not_applicable` for the Ollama health check. A reachable metadata endpoint is not proof of model quality or inference readiness. Numeric zero is retained when actually measured.

The five bounded checks expose allowlisted codes, state, severity, observed value, threshold, units and observation window. No account, CV, prompt, model output, token, private error body or endpoint credential is copied into the alert response. The Frontend validates the exact versioned policy, thresholds, units, states and reading relationships before rendering. Older API responses have an explicit missing-source state.

This implements read-only snapshot alerts only. Persistent alert history, acknowledgment, deduplication across processes, escalation, notification delivery, worker/backlog rules and backup-monitor receipt ingestion remain implementation gaps. No email, GitHub or other external notification is sent. The UI states these limits explicitly.

Initial deterministic policy verification: `operations-alerts-green-v1.log`, 5 native cases PASS (healthy/private input, exact byte boundaries, unknown/malformed input, SQL/HTTP recovery, local-AI modes). Original red result is retained. Whole-program build/unit/lint, Frontend and real SQL/API/current-build browser qualification are tracked in the current evidence selection; do not infer those outcomes from these five cases.

Current qualification: Backend1403/200 including the API bridge; Frontend1025/197 including6 dedicated parser/UI cases; real Admin HTTP/SQL9 including exact RAM policy, simulation exclusion and unchanged audit count; native-policy5; current-build browser7 including rendered alert policy and screenshot. All scopes PASS. Current build `jSjMcexOOfWOeUnYE4Cue`; default-Jest browser is not claimed PASS.
