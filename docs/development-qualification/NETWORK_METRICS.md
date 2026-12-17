# API-host network measurement

`common/network-metrics.ts` reads Windows `NetworkInterface.GetIPStatistics()` counters using the existing Windows PowerShell prerequisite. It makes no network request, installs nothing and needs no model/runtime. `NETWORK_METRICS_PROVIDER=disabled` is the default; select `windows-ip-statistics` in the isolated process or target-server configuration. The development primary environment is unchanged.

The source includes Up non-loopback interfaces, including virtual adapters/VPNs. It is not Internet throughput, link utilization or remote Ollama-server telemetry. Aggregates may count traffic at more than one virtual/physical interface. Cumulative counters are since the underlying interface's counter epoch, which may reset independently of the API process.

The Admin-only local operations API returns `host.network`:

| Field | Meaning |
|---|---|
| status/source/sampledAt | Available, not configured or unavailable; API-host source and actual observation time |
| receivedBytes/sentBytes | Exact nonnegative safe integer cumulative counters |
| interfaceCount | Number of included Up non-loopback interfaces, maximum128 |
| receiveBytesPerSecond/sendBytesPerSecond | Average per-interface counter deltas between valid observations; nullable |
| intervalMs | Actual monotonic observation interval; nullable |
| errorCode | Sanitized configuration/source/sample/no-interface code; nullable |

The first observation, a gap beyond60 seconds, changed interface set, clock discontinuity or any individual counter decrease produces unknown rates. A decrease is detected per interface even when another interface makes the aggregate increase. Source failure clears continuity. Unsupported/unsafe values remain Unknown instead of becoming zero. No measured zero is discarded merely because traffic is idle.

The fixed encoded OS query exports only private interface IDs and byte counters into a bounded process pipe. IDs exist in reader memory solely for continuity checks and are omitted from API/telemetry/UI. Interface names, addresses and MACs are not selected for output. There are no user-controlled command arguments or executable/provider endpoints. The process has a1-second termination timeout,32KiB output cap and1.25-second API deadline. A process slot is retained until actual close/reap, including after a deadline. Concurrent polls coalesce and results cache for5 seconds. Configuration changes fence pending output. No source fallback is attempted.

The API reuses the existing Admin authorization route. The UI displays cumulative MiB separately from observed KiB/s, scope, sample time and interval. Missing sources and incomplete rate observations remain explicit. The parser rejects malformed counters, fabricated unavailable values, missing rate partners or invalid intervals. No admin mutation or external alert delivery is added by this read-only metric.

Network source evidence: native9 cases PASS, including a real Windows source read and rejection of UNC/drive-relative Windows roots; Backend1402/200 suites, build and lint0 warnings PASS; Frontend1019/195 files, typecheck/build/lint0 warnings PASS; isolated SQL operations8/8 PASS, including Admin-only native counters and exact identity-free API fields. That checkpoint used build `TlqC03Hck1XsSCw7Yv-Jh`. Later snapshot-alert source changes require a fresh build/browser qualification; prior evidence remains historical rather than acceptance of the new source.

The current seven-case browser fixture enables the real source and checks/screenshots displayed counters. Its first run SAFE_STOP before web startup because available RAM1,908,027,392 bytes was below the unchanged2GiB startup reserve. No cases executed; no old video qualifies this new build. Previous build `litSqH2eOXlgiV4ZEcvUu` retains its seven-case browser PASS as a historical checkpoint. Target-server readings/driver compatibility and current-build UI acceptance remain separate gates.

Artifacts: `network-metrics-red-v1.log`, `network-root-boundary-red-v2.log`, `network-metrics-green-v2.log`, `be-review-1796487797203-commands.json`, `fe-review-1796485090865-commands.json`, `sql-network-operations-final-v2.json`, `compiled-browser-prepare-v7.log` and `browser-network-v1.launch.log`. See selected receipts/context for hashes. No model quality, capacity, RPO/RTO or production acceptance follows from these measurements.

Current 06/12/2026 checkpoint: build `jSjMcexOOfWOeUnYE4Cue` passes all7 actual browser cases on the distinct native Node profile, including measured counter screenshot. Current Admin API9 passes real isolated SQL. Backend1403/200, Frontend1025/197, both builds, Typecheck and lint0 warnings pass. Earlier build/SAFE_STOP scopes above remain historical. No original/default-Jest browser PASS is inferred.
