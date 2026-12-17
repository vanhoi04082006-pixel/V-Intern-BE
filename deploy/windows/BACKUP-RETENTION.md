# Local encrypted backup cache retention

This tool retires only encrypted VIX1 exports in a dedicated disposable cache. It never removes source bundles, raw SQL BAKs, upload storage, configuration, keys, metadata, or remote objects. Their separate retention and capacity must be provisioned. This scope does not prove key custody, off-host placement, or production disaster recovery.

Create a fresh cache before directing encrypted exports into it. Existing archive folders cannot be adopted implicitly. Use `scripts/backup-retention.cjs init` with a private JSON containing `directory` and a new UUID `cacheId`. Keep its returned marker SHA256. The `seriesId` of subsequent plans is that cacheId; use one cache per configured business backup dataset.

Prepare the private plan configuration using `backup-retention.example.json`. Supply every live export in that cache, its trusted export-receipt SHA256, and its already VERIFIED transfer-receipt SHA256. Use the exact existing transfer configuration. The tool requires an existing immutable completion marker and reads all remote ciphertext again; it does not create or repair missing proof. Real execution accepts only approved, pre-provisioned, signed/encrypted SMB3 targets with independent target identity. Project-local transport fixtures are accessible only through explicit test dependencies and remain MOCK VERIFIED.

```powershell
node scripts/backup-retention.cjs plan <private-plan-config.json>
```

Review the generated immutable plan, retained generations, candidate hashes, file identities, total bytes and scope. Default policy keeps the newest three successful exports and expires others after30 days; the minimum permitted age is24 hours and at least one successful local export always remains. Age uses the trusted export receipt's `completedAt`, never filesystem timestamps. The plan expires after one hour. Catalogs are bounded and fail closed on omitted live generations, unknown/in-progress artifacts or missing retirement evidence; limits never silently truncate history.

To apply an approved plan, create a private JSON with `plan` (absolute plan filename), `expectedPlanHash` (its SHA256), and a new UUID `commandId`, then:

```powershell
node scripts/backup-retention.cjs apply <private-command.json>
```

Before the first deletion, the tool revalidates the entire policy partition, exact catalog, all kept/candidate remote copies and receipt pins. Before each deletion it checks expiry, resource floors and current file identity. The pinned Windows helper holds ancestor directory handles, opens the candidate exclusively, checks its volume/file ID, size, VIX1 header and full SHA256, and marks that same handle for deletion. In-use files fail closed. Actor SID, intent, per-file checkpoints and immutable audits are retained. Only an acknowledged native deletion creates a retirement tombstone linked to its immutable audit; old export metadata remains available.

Exact terminal command repetition returns recorded history, including after a helper update, without deleting again. An interrupted/deleting or unacknowledged operation is OUTCOME_UNKNOWN and retains its cache fence. Inspect the command receipt, original plan, per-file audits, retirement markers, local file identities and remote hashes before manual reconciliation. Preserve those artifacts; do not simply remove the lock, edit receipts or replay an uncertain command. There is no automatic unknown-outcome retry or generic replay.

Run retention under the restricted backup operator account. Restrict local cache/plan/receipt write access and remote object mutation permissions. Validate account ACLs, secure SMB session lifecycle, actual independent storage, key recovery and measured recovery objectives on the production host before enabling an operational schedule. This development implementation does not install a scheduled task or Windows service.
