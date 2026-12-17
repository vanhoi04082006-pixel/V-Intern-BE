# SQL backup storage preflight

`deploy/windows/Backup-VInternSql.ps1` now queries source file allocation before dispatching a fresh SQL backup. It rejects an unavailable source, unsupported file types, layouts outside the supported 2–16 file range and an invalid byte budget. No application table data is read for this decision.

`SqlBackupBudget.psm1` requires available destination space to cover the observed allocated source bytes plus `MinimumRemainingBytes` (default 1 GiB, minimum supported 512 MiB). `MaximumSourceBytes` defaults to 1 TiB and provides an explicit source-size budget. Counter arithmetic uses decimal before conversion to avoid signed64-bit addition overflow. The new policy is additive to the existing backup and restore checks; it does not lower existing acceptance assertions.

A failed preflight does not issue BACKUP DATABASE or create a `.bak`. The failed receipt remains evidence. A successful preflight is recorded in the normal backup receipt, followed by the existing COPY_ONLY/CHECKSUM/VERIFYONLY and streaming SHA-256. Existing-backup verification and isolated restore retain their own checks. Production configuration can pass the two byte parameters without editing source.

This is a point-in-time allocation/reserve check, not a hard bound on database growth during an online backup, an achieved RPO/RTO, atomic DB/files consistency, SQL scheduling or off-host DR. Those remain separate implementation/acceptance work. This change does not register or execute a Windows Task/Service.

Qualification:

- Four native PowerShell policy cases PASS: exact reserve boundary, one-byte shortage/source-size ceiling, invalid/reserve-floor rejection and signed64-bit overflow safety.
- Actual SQL negative/positive cases PASS on one SHA-pinned retained synthetic fixture. A1-byte source limit blocks before `.bak`; the normal16MiB allocated source produces a full backup verified by SQL and SHA. Source database identity/files/evidence are retained unchanged. No primary database is targeted.
- The combined bundle/job/monitor/schedule/package/budget regression passes37 cases with the existing native PowerShell/Node prerequisites explicitly configured. The first35/37 attempt omitted those test-runner environment variables; its failure log remains retained. No assertion was changed to accept that failure.
- The release package test requires the new module in its deployment inventory. All14 current PowerShell scripts/modules parse without syntax errors.

Evidence: `sql-backup-budget-green-v1.log`, `qualify-sql-backup-budget-v1.log`, `sql-backup-budget-qualification-v1.json`, `backup-sql-budget-regression-v3.log`, `backup-sql-budget-regression-v4.log` and `windows-script-syntax-20261206-v1.json`. The SQL fixture proof is preserved at `.runtime/sql-backup-budget-20261206-v1/qualification.json`, with the actual backup path and SHA.
