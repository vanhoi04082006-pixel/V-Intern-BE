# Persistent Admin backup monitoring

The API's optional read-only monitor validates artifact bundle integrity and freshness and records sanitized observations in SQL. It never performs a backup, restore, deletion, inference or external notification. All configuration, bundle files, private attempt receipts and child process caches must remain under `PROJECT_STORAGE_ROOT`.

Apply the release's `CreateBackupHealthHistory1796575500000` migration as part of the authorized production migration procedure. Keep source labels operational; do not put personal information or secrets into them. Prepare a private configuration based on `backup-monitor.example.json`, containing all intended source IDs and separately retained trusted manifest hashes. Do not infer a trusted hash from a nearby mutable checksum file. The catalog accepts1–16 sources, at most256MiB total declared verification bytes per scan, with bounded file counts. A source ID identifies one operational backup dataset. Update the pinned configuration when promoting a new verified bundle.

Set these runtime variables for the API service, then restart it:

```text
BACKUP_MONITOR_CONFIG_FILE=<absolute private configuration path inside project storage>
BACKUP_MONITOR_CONFIG_SHA256=<exact approved file SHA256>
```

Leaving the file unset disables collection. Configuration is validated and hash checked before every scan. Automatic scans run every300 seconds with one scan active per API process. Each source uses an owned inspector child,192MiB V8 heap and a10-second deadline. A failed/invalid/timed-out inspector produces an Unknown observation, never a successful health claim. Source/configuration/time-window keys deduplicate concurrent API collectors. Shutdown cancels inspector children and waits for collection to settle. An unavailable configuration or SQL source is reported by a sanitized process status code; historical observations remain queryable after restart.

Admin System Operations Center displays SQL history with server search, source/health filters, real counts and pagination. `GET /admin/backup-operations` pages the latest observation per source; `GET /admin/backup-operations/history` pages the full history. Both require an active Admin with `settings.read` and return `Cache-Control: no-store`. Totals and rows use one serializable transaction. An observation older than15 minutes is stale monitoring evidence; a historical healthy result does not prove current backup health.

`POST /admin/backup-operations/acknowledge` accepts a UUID `requestId`, `observationId`, and one reason (`investigating`, `maintenance`, `false_alarm`). It requires an active Admin with `settings.update`, fences current authorization in the same SQL transaction, records an audit and returns the same result for exact repeated intent. Acknowledgement never changes artifact health or clears a warning. No raw CV content, secret material, filesystem paths, database credentials or exception text are stored in the observation payload or sent to the browser.

This monitor does not independently prove SQL restore, encrypted key recovery, actual off-host placement, consistent online SQL/files snapshots, RPO or RTO. Those require separate qualification evidence. SQL history is append-only; rollback refuses populated operational history. Plan database capacity and an explicitly authorized archival policy rather than silently trimming history. This module has persistent alert observations and operator acknowledgement; outbound email/other alert delivery is not configured or claimed.
