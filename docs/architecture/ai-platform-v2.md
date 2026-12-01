# AI execution, recovery and operations

AI remains advisory within backend authorization and deterministic business rules. Recruitment uses the automatic scoring policy in [ADR 0003](../decisions/0003-recruitment-score-bands.md). Instructor grading and replacement approvals keep their existing domain workflows.

## Request and acceptance lifecycle

```mermaid
flowchart LR
  Domain[Authorized domain context] --> Envelope[Server invocation envelope]
  Envelope --> Graph[Agent or structured execution]
  Graph --> Router[Model router]
  Router --> Reserve[Reserve each physical attempt]
  Reserve --> Provider[Bounded provider transport]
  Provider --> Validate[Validate output and evidence]
  Validate --> Accept[Domain transaction and execution fence]
  Accept --> Result[Persist result and domain audit]
  Provider --> Usage[Settle usage or retain unknown hold]
  Graph -. allowlisted metadata .-> Outbox[SQL outbox]
  Outbox -. bounded asynchronous export .-> LangSmith
```

The envelope carries identity, feature/agent lineage, deadline, cancellation, bounded counters, context/version hashes and the shared accounting root. Retry, fallback and repair reuse that root. The backend chooses actor, permissions, scope and execution strategy; public DTOs cannot supply accounting authority.

Provider requests are limited to 16 MiB, success responses to 512 KiB and error responses to 64 KiB. Limits count actual streamed bytes. MIME, UTF-8, declared lengths, cancellation and fetch-plus-body deadlines are checked. Usage is observed before domain validation so invalid billed output is still accounted for.

`guardDomainCommit` accepts the root inside the domain transaction. Graph validation alone does not authorize a business write. Future persistence paths must explicitly use this guard and retain resource/version/idempotency checks. Knowledge and career tool receipts are revalidated against current authority before replay.

## Defaults and rollout

- `AI_EXECUTION_MODE=off` preserves legacy accounting. `shadow` records the new ledger; `enforce` requires the approved versioned rate card and cutover acknowledgement. Enforce mode replaces legacy debit rather than charging both systems.
- Cost admission uses estimates and configured quotas. It cannot promise an absolute provider bill. Unknown outcomes retain holds; invoice reconciliation is an operator-reviewed operation.
- Mentor ordering is an opt-in server capability. Existing request/response fields remain supported. Drain old conversation writers before enabling ordering across a fleet.
- Candidate deterministic/structured strategies stay disabled until their paired quality acceptance passes. Fewer calls are not proof of better outcomes.
- External trace export and reviewed redaction have separate enablement controls. Credential presence means configured, not verified model capability.

Populate configuration from the existing application configuration conventions. Keep credentials and environment-specific paths out of version control. Names and validation are defined in `src/ai/execution`, `src/ai/mentor`, `src/agents/telemetry`, `src/ai/governance` and `src/ai/operations`.

## Database changes and recovery

Apply the normal migration registry before starting application instances that use the new features:

1. `1795996800100-CreateAiExecutionLedger`: executions, attempts, budgets and settlements.
2. `1795996800200-AddMentorGenerationOrdering`: sequence, idempotency and generation identity.
3. `1795996800300-AddSafeAgentEventOutbox`: bounded durable telemetry delivery.
4. `1795996800400-AddAiDataGovernance`: reviewed local redaction, holds and tombstone lineage.

Never reset a primary database to qualify these migrations. Tests use fresh disposable databases and retained-row upgrades. Destructive down migrations can refuse to discard history; mentor identity also survives flag-off rollback. Take and verify a backup, drain writers, apply schema, deploy the reviewed pair, then enable only the separately qualified controls. Production rollout is not performed by the CI qualification task.

Recovery is feature-specific: synchronous retry, durable same-context resume, fresh context, fail safely or explicit domain action. A checkpoint is not an exactly-once guarantee for arbitrary side effects. Worker lease, dispatch and domain fences remain necessary.

## Operations and privacy

Admin operations endpoints require backend permissions and fresh role checks. Missing usage or provider readiness remains unknown rather than a fabricated zero or success. Ledger reconciliation is explicit, audited and idempotent.

The LangSmith exporter uses a safe SQL outbox, bounded claims, generation fences, finite retries/dead letters, sampling and environment separation. Remote delivery is outside generation's critical path. Configure backlog/lag monitoring and retention before enabling export. Unrestricted automatic tracing is not enabled.

Governance requires independent review, exact policy approval, legal-hold checks, bounded previews, key lineage and a maintenance acknowledgement. Local adapters are not complete subject discovery or proof of deletion from providers/backups. Retention and external erasure require their own operational policies. No real data is purged by qualification.

## Verification and remaining gates

Run the normal lint, unit, build, SQL E2E, auxiliary SQL and grading-runner checks. The deterministic evaluation guard entrypoint is:

```sh
node -r ts-node/register scripts/evaluate-ai-local.ts
```

Its synthetic schema, evidence, injection and regression guards do not approve semantic quality. Independently reviewed labels and actual provider measurements remain necessary. Do not relabel generated fixtures as human-reviewed or let a model be its sole ground truth.

The historical `test/business-agent-live.cjs` rejects before imports because its obsolete synchronous-telemetry assertion could spend credits before failing. The finite synthetic campaign CLI requires explicit scope, disposable SQL, approved limits and a matching rate card. Do not bypass those controls to run a live check.

The frontend fullstack workflow pins this backend to an exact commit and records both revisions. All applicable checks must pass on the current PR head before merge. CI passing is separate from provider readiness, semantic qualification and production activation.
