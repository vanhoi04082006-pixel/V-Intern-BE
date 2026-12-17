# Artifact backup receipts and monitoring

`scripts/backup-job.cjs` wraps the existing encrypted bundle and integrity verifier. It records a durable `PROCESSING` receipt before copying; only a completed verified bundle becomes `VERIFIED`. A technical failure records `FAILED` with a sanitized code. Source/receipt/output paths must be under project storage and disjoint. No SQL connection, service control, deletion, off-host transfer or external alert delivery occurs.

CLI: `node scripts/backup-job.cjs <project-local-private-config.json>`. Set `PROJECT_STORAGE_ROOT` when running from a packaged release. `deploy/windows/backup-job.example.json` is a template; replace placeholders with absolute paths. Include `sqlBackup` only after a separately successful native SQL backup. A copied `.bak` is an artifact, not proof of SQL VERIFYONLY/restore/DBCC. Quiesce writers and qualify cross-store consistency through the existing domain controls before relying on a joint database/storage recovery point.

Each CLI invocation generates a new UUID unless the operator supplies `jobId`. Repeating a completed UUID with the exact intent returns the recorded result without another copy. Different intent conflicts. A `PROCESSING`, truncated or ambiguous receipt requires operator reconciliation; it is not replayed, reset or deleted automatically. A failed UUID also returns its original result; a separately authorized fresh run uses a new UUID/output. The final receipt is fsynced to an owned replacement file and atomically renamed; an interrupted publication remains subject to reconciliation. Keep receipts and incomplete bundles for diagnosis.

`scripts/backup-monitor.cjs <private-monitor-config.json>` reads a separately retained manifest hash, checks integrity/freshness and emits machine-readable alert JSON. Configuration:

```json
{
  "bundle": "<absolute bundle path from verified receipt>",
  "expectedManifestHash": "<separately retained SHA-256 from receipt>",
  "lastAttemptReceipt": "<absolute latest attempt receipt path>",
  "maxAgeMs": 86400000,
  "maxVerificationBytes": 268435456,
  "maxEntries": 10000
}
```

Monitor exit0 means that selected artifact scope is currently healthy; exit1 means an alert/unknown state, exit2 means invalid operator configuration. No stdout includes secret values, key paths, payloads or raw exception text. Receipt paths themselves are private operational metadata. A newer failed attempt remains an error even if a previous valid bundle exists or verification must stop for budget. Missing/malformed attempt evidence cannot be displayed as healthy. Stale, missing, corrupt and over-budget bundles have distinct stable alert codes. CLI configuration cannot override the clock.

The verifier enumerates incrementally with `opendir`, counts actual directories and files, and bounds aggregate bytes and streamed hashing. Monitor budgets include manifest/metadata filesystem entries and bytes, so allow appropriate overhead. The existing100,000-file ceiling remains. The default verifier node allowance covers both bounded source trees plus bundle overhead; explicit bounded `maxEntries`/`maxVerificationBytes` options also propagate into isolated restore for older directory layouts. Existing target files are never overwritten. Source changes/corruption preserve failure instead of producing a green receipt.

Development result: `backup-package-green-v5.json/.log` records26/26 PASS across bundle/restore, monitoring, durable receipt/idempotency/unknown outcome and release packaging cases, including malformed explicit SQL-path rejection. The bounded run completed with no guard violation; minimum sampled available RAM was983,715,840 bytes. Earlier17/26-case PASS, red and SAFE_STOP artifacts remain preserved. This is genuine local file/encryption/metadata fixture behavior; test SQL artifacts are synthetic unless an explicit native SQL report proves otherwise. No external alert or backup transport was invoked.

Artifact scheduled-task planning/preflight/owned registration/runner tooling is now implemented; seven bounded scheduler cases pass with native preflight and real artifact jobs, while task registration uses an injected driver. See WINDOWS_BACKUP_SCHEDULING.md. Remaining implementation/acceptance: SQL scheduling and coordinated snapshots, retention execution, trusted off-host transport/verification, dashboard/notification alert ingestion, key escrow, schedule replacement and real restore/rollback timing. No native task was registered on development. These scripts do not close that broader DR requirement or establish RPO/RTO/production acceptance. The26-case aggregate is historical after the scheduler CLI/package extensions; its affected complete rerun is tracked separately.

The affected complete rerun is now `backup-scheduling-regression-v2.json/.log`:33/33 tests PASS, no skip/todo/cancellation or guard violation. It combines the existing26 artifact cases with seven scheduling cases on the extended CLI/package. The earlier OOM/SAFE_STOP records remain preserved. No native task, service, off-host copy or SQL backup/restore was invoked by this33-case fixture suite.
