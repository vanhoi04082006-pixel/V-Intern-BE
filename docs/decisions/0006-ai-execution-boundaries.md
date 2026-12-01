# ADR 0006 — Bound AI execution and preserve backend decision authority

## Status

Accepted for implementation and CI qualification, 1 December 2026. Production activation is a separate decision. Recruitment continues to use the automatic score bands in [ADR 0003](0003-recruitment-score-bands.md); no mandatory per-candidate human approval is added.

## Context

Retries, fallback models, schema repairs and resumed graphs can otherwise create independent budgets. Cancellation must prevent a stale result from being accepted by the domain. Remote tracing must not extend generation latency or export private prompts. Mentor requests need an explicit ordering policy rather than a race between replies.

## Decision

Keep NestJS, SQL Server, TypeORM, LangChain and LangGraph. Use one server-owned invocation envelope and an optional SQL accounting ledger. Propagate deadlines, cancellation, attempt/tool/step limits and reservations through provider dispatch and repair. Unknown billing outcomes retain their holds until reviewed reconciliation; estimates are not a provider billing cap.

Separate graph output validation from domain acceptance. Known persistence paths lock and accept the execution root in the existing domain transaction. Domain resource, permission, revision and idempotency checks remain necessary. An accepted result wins a later cancellation; cancellation that wins before acceptance prevents that write.

Use feature-specific recovery policies and current-context validation. A saved tool receipt does not authorize revoked knowledge or a stale career revision. Do not automatically resume fresh-context or human-action workflows.

Use an allowlisted SQL event outbox and bounded asynchronous LangSmith exporter. Default external telemetry contains metadata, not raw CVs, code, interview answers, prompts or secrets. Automatic unrestricted tracing remains disabled.

Keep mentor FIFO ordering, structured execution candidates, external telemetry export and reviewed redaction behind their explicit controls. Existing clients and domain APIs remain compatible. Schema-first rollout and draining old writers are operational requirements; an acknowledgement flag does not perform a drain.

## Alternatives and consequences

Redis, a new message broker, vector database, agent framework or microservice would add operational work without measured need. SQL transactions fit the existing authority and recovery model. A model-generated pass/fail or a lower model-call count cannot replace domain scoring or semantic quality evidence.

The implementation adds migrations and operational contracts. Flags and migration rollback have different safety properties: preserve audited history and use flag-off/application rollback when destructive schema reversal is refused. Golden labels and real provider capability, billing and retention verification remain release qualifications.

## Verification

Local isolated qualification covered 1,098 backend unit tests, 385 tests across every current E2E file, and 149 auxiliary SQL tests, with disposable SQL backup/restore and upgrade checks. These counts describe retained qualification, not a production certification. The PR's exact-head GitHub Actions results are the release evidence. See [the operator guide](../architecture/ai-platform-v2.md).
