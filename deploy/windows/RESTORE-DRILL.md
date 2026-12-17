# Isolated restore drill

Use the packaged `scripts/backup-restore-job.cjs` with `backup-restore-job.example.json`. Keep output paths short and local to the project; native SQL file paths must fit240 characters. Configure separately retained envelope, manifest and SQL BAK hashes, encryption keys, original source database name, fresh `VIntern_RestoreTest_<timestamp>_<sequence>` target and trusted release/runtime/reader pins. Restrict configuration, plaintext restore folders and receipts to the operator/service account.

From the release, with PROJECT_STORAGE_ROOT configured:

```powershell
node scripts/backup-restore-job.cjs run <private-config.json>
node scripts/backup-restore-job.cjs inspect <private-config.json>
```

The public run command supervises an owned worker with deadline/RAM/disk guards. The worker imports/decrypts, checks file hashes/secrets, restores a fresh isolated SQL database, runs FULL CHECKDB, seals READ_ONLY, checks all current/historical CV references and publishes the private file tree only after complete verification. Unknown historical hash provenance stays PARTIAL IMPLEMENTATION. Repeating the same terminal job does not replay SQL.

Inspect an interrupted/OUTCOME_UNKNOWN job and its private logs/SQL state. For an explicitly abandoned attempt, prepare a request containing commandId (new UUID), expectedReceiptSha256 (current receipt SHA256) and resolution (`abandon`), then:

```powershell
node scripts/backup-restore-job.cjs abandon <private-config.json> <private-request.json>
```

This requires an authenticated Windows actor, authoritative SQL visibility, dead recorded process owners and idle SQL. It preserves outputs and audit, marks the attempt failed and never retries SQL or drops a database. It does not restore over a primary database, perform a production cutover or prove production RPO/RTO. Provision target-host ACLs, key custody, storage and independent backup copies before production validation.
