# SQL qualification with a separate semantic compilation

This optional local qualification profile separates the full TypeScript compiler from the SQL test process. It does not replace the repository's default ts-jest command or claim that the default profile passed. Package scripts and CI assertions are unchanged.

`scripts/semantic-sql-fixture.cjs` invokes the existing strict full-program compiler. It pins the source fingerprint, compiler receipt and complete emitted artifact tree. A separate SHA256 pin is required when loading its SQL-cache manifest. The existing SQL registry and fresh owned SQL databases are reused.

`scripts/semantic-sql-transformer.cjs` supplies the exact emitted JavaScript to Jest under the original TypeScript module filename. Jest therefore retains the original `__dirname`, setup files, hooks, test names, assertions and module resolution. Each transformed source and emitted file must match its recorded hash. Suite dependency inspection rejects Jest mock-hoisting constructs that plain TypeScript compilation cannot implement. The final JSON must contain the requested original suite with no omitted, skipped or failed assertions. Source and artifact freshness is checked again after each successful suite.

Select the profile explicitly using `LOCAL_AI_E2E_SEMANTIC_CACHE` and `LOCAL_AI_E2E_SEMANTIC_SHA256`. It cannot be combined with the separate browser compilation, native browser runner or transpile-only schema profile. Fresh SQL allocation, E-drive path ownership, failed-fixture retention, SQL migration checks, external-integration isolation, resource guards and the test budget remain active.

## Measured checkpoints on 15 December 2026

- `semantic-transformer-first-20261215.log`: four native transformer cases PASS, including tampered metadata/source/output and missing external hash rejection.
- `semantic-runner-regression-v45.log`: 27 native cases PASS across the transformer, strict browser compilation/result contract, native browser adapter, bounded process guard and unit-result validation.
- `semantic-sql-prepare-v45-1797319754113.receipt.json`: strict full semantic compilation PASS, source unchanged.
- `semantic-sql-focused-v45.sql.json`: 33 original SQL cases PASS in four fresh databases: code-review shared concurrency, domain-worker controls, meeting HTTP lifecycle and meeting migrations. Jest heap cap 512 MiB; minimum sampled available host RAM 1.22 GiB. Successful owned synthetic fixtures were disposed. No primary database was reset or used with Mock AI.
- Earlier `domain-and-meeting-v44.sql.json`: the same 33 cases passed using the original ts-jest profile with a 768 MiB cap; minimum sampled available host RAM 1.03 GiB. The respective suite times were 65.7 and 52.0 seconds. Different initial host-memory conditions prevent attributing a throughput or memory improvement solely to this change. The supported lower-heap execution is verified; a controlled performance comparison is not claimed.

All files above are under `.runtime/interview-meeting-20261208/`. These are scoped results, not a full SQL registry result, user capacity claim or AI semantic-quality acceptance.

## Browser follow-up evidence

Build `Bjxh7sCZaG1EMwSJkvNw0` was exercised by the actual seven-case browser runner in `sql-browser-current-meeting-v45-1797320023397.json`: six PASS, one FAIL. The meeting case measured the title immediately after viewport resize while the responsive shell was still collapsing. Its retained screenshot shows the subsequent full-width mobile layout. The fixture now waits for the actual title bounds before applying the original width >=280 and height <80 assertions. The five-second layout wait cannot turn an undersized title into a pass.

The first rerun compilation (`sql-semantic-20261215-v46.compile.log`) correctly rejected a DOM type in the Node-only test configuration. The callback was corrected to a minimal structural type, without changing compiler libraries or strictness. Subsequent compile and browser results must be recorded separately; the failed artifacts remain preserved.
