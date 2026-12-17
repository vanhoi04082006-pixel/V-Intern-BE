# Portable Windows release packaging

The package builder assembles an existing Backend build with the installed production dependency closure from npm lockfile v2/v3, plus a Next standalone build and its static/public assets. It does not install dependencies, launch services, modify `.env`, run migrations, download Ollama/models or deploy. Package/file hashes establish artifact integrity; they do not establish production acceptance.

`scripts/release-package.cjs plan|create|verify <private-config.json>` uses project-local absolute input/output paths. Creation requires a fresh output outside source trees, explicit paired40-character revisions, the build-time HTTPS API `/api/v1` URL and a bounded byte budget. It records relative portable entrypoints, runtime platform/architecture/Node ABI and exact SHA-256 for every file. It refuses changed artifacts, collisions, reparse traversal, missing production dependencies, unlisted injected files and overwrite. Configuration values are not evaluated as code. The production source pair and qualification artifact approval remain release acceptance gates; supplying revision strings is not proof of qualified source.

The Frontend must first be built with `VINTERN_STANDALONE=1` and the intended `NEXT_PUBLIC_API_BASE_URL`. This URL is compiled into the client; changing the server environment later does not rewrite it. Point `frontendStandalone` at Next's standalone directory and `frontendEntry` at its relative `server.js` (nested application roots are supported). `frontendDistDirectory` must match the actual build (`.next` or `.next-qualification`); static assets are mounted beside that server in the matching directory. A normal non-standalone build is rejected.

The installed Next16.4.6 source (`node_modules/next/dist/build/index.js`, `writeStandaloneDirectory`) confirms standalone tracing can copy `.env`/`.env.production`. The packer therefore explicitly excludes environment and npm credential files from all copied trees, including traced output. Public deployment environment examples are renamed to `.template` rather than shipped as loadable `.env` files. Private API/web environment files live outside immutable package artifacts. Development dependencies are excluded rather than mutating the user's installed tree with npm prune. Optional platform dependencies absent locally are not downloaded; native platform/ABI compatibility must match the target.

Example packaging configuration (replace paths and revisions with the qualified build pair):

```json
{
  "releaseId": "release-qualified-id",
  "backendRevision": "<40-character qualified revision>",
  "frontendRevision": "<40-character qualified revision>",
  "buildTimeApiBaseUrl": "https://<qualified-host>/api/v1",
  "backend": "<project>/backend-build",
  "frontendStandalone": "<project>/frontend-build/.next/standalone",
  "frontendEntry": "server.js",
  "frontendDistDirectory": ".next",
  "frontendStatic": "<project>/frontend-build/.next/static",
  "frontendPublic": "<project>/frontend-build/public",
  "output": "<project>/releases/<fresh-id>",
  "maxBytes": 1073741824
}
```

The output includes Windows deployment helpers, package verification, the API's required `scripts/extract-cv.cjs`, the release-transition engine and existing encrypted backup-bundle tooling. A regression reproduced the missing CV parser before adding it to the mandatory package. Retain the returned manifest SHA-256 separately from the package. `verify` takes `directory` and `expectedManifestHash`; it checks all files and rejects unlisted files. No global package manager or tool is installed. Package metadata declares Windows release protocol version1; incompatible older protocols must be migrated explicitly.

`deploy/windows/New-VInternReleaseManifest.ps1` verifies the package, Windows architecture and existing Node ABI, then maps portable paths to private runtime configuration under `StorageRoot`. It takes package directory/hash, private API/web environment file paths, shared Node executable and a fresh output manifest. `-DryRun` performs validation without writing that manifest. Actual generation writes only the new manifest; existing source/configuration/environment files remain intact. The generated manifest is accepted by the existing `Test-VInternRelease.ps1 -RequireArtifacts` preflight. Fixtures prove this without installing or launching services and without leaking private canaries.

Runtime manifests also pin the SHA-256 of each private environment file. Keep those files outside immutable package artifacts and retain them with their original release for rollback. Editing a retained environment in place invalidates its release; generate a fresh configuration/manifest instead. Environment values are never included in the generated report or transition journal. Configure explicit API/Web `PORT` values and a project-local persistent `CV_STORAGE_DIR` outside release packages, service control state and SQL storage. The deployment preflight checks these boundaries and matches health URLs to the configured loopback ports. An actual Node process reports platform/architecture/module ABI for comparison with packaged native dependencies; a mismatched ABI fixture fails before any service action.

## Install, update and rollback

`deploy/windows/Invoke-VInternRelease.ps1 -Configuration <private-transition.json> -StorageRoot <project>` produces a plan by default. It never installs services while planning. Future production application additionally requires both `-Apply` and `-ConfirmProductionHost`, an administrative Windows operator, exact trusted hashes and explicit attestations that the release was qualified, backups verified and schema compatibility reviewed. These attestations are operator assertions, not measurements performed by the script. Development qualification does not invoke Apply.

Example transition configuration (all project paths are absolute when used):

```json
{
  "requestId": "<fresh UUID>",
  "operation": "install",
  "stateDirectory": "<project>/operations/services",
  "targetManifest": "<project>/private/releases/<release>/runtime.json",
  "expectedTargetManifestHash": "<trusted SHA-256>",
  "expectedCurrentManifestHash": null,
  "winSWExecutable": "<project>/tools/WinSW.exe",
  "expectedWinSWHash": "<separately verified official binary SHA-256>",
  "powerShellExecutable": "<existing shared PowerShell 7 executable>",
  "apiHealthUrl": "http://127.0.0.1:<api-port>/api/v1/health",
  "webHealthUrl": "http://127.0.0.1:<web-port>/login",
  "acknowledgements": {"releaseQualified": true, "backupVerified": true, "schemaCompatible": true}
}
```

Use an operator-provided official WinSW2.12 binary stored under the project with a trusted hash; the tooling downloads nothing. The [pinned upstream installation guide](https://github.com/winsw/winsw/blob/eef5bade59fca0254e387ac73ed7625ba6aa7147/doc/installation.md) defines the renamed executable/XML pairing and `install` command used by this adapter. No global runtime is relocated. API/Web wrappers use LocalService, automatic delayed startup,45-second shutdown allowance and bounded log rotation. Generated XML uses a stable writable service-log directory even though launchers live in immutable, retained release packages. The generator refuses reparse paths.

The native driver checks exact observed service name/image path, pinned wrapper bytes and XML integrity before controlling an existing service. It refuses adoption of unrelated services with matching names. Installation refuses existing registrations/configuration. Configuration grants LocalService read access to packages/private environment and bounded write access to application storage/log/temp directories; it does not grant access to SQL files or alter the SQL service. These ACL/SCM operations are implemented but have not been executed on this development host. Target-server service-identity, SQL permissions, ACL, startup/reboot and graceful-drain drills remain required.

Each operation takes an exclusive process lock and durably records dispatch/result steps under `stateDirectory/history`. A committed request UUID replays its original receipt without controlling services again; changed intent conflicts. Update/rollback require the exact current active-manifest hash, preserve the prior manifest and private configuration, stop Web/API, atomically replace the active pair, regenerate service configuration, start API/Web and check readiness. They refuse database/storage/public-origin changes that require a separate migration/proxy procedure. They never run SQL migrations or roll a database back.

If candidate readiness fails, the engine preserves the candidate failure and attempts the same bounded service sequence with the prior qualified pair. A rollback failure remains FAILED and requires reconciliation. Unknown install outcomes and process-crash locks/incomplete journals are never automatically replayed or deleted. Inspect the journal, active hash and actual SCM registrations/processes before any authorized reconciliation. Retain both release packages and their private environment files; do not clean them up during transition.

Readiness checks require managed Running services and loopback listener processes descended from their SCM process IDs, then bounded GETs to API health/Web. HTTP checks reject redirects, oversized bodies, malformed contracts, unavailable SQL and production Mock configuration; simulation must be a JSON boolean. Readiness makes no model call and does not certify Ollama availability, TLS edge behavior, model quality or capacity.

The automated evidence combines native read-only preflight/identity/XML/HTTP fixtures with injected service-control scenarios for install/replay/CAS/candidate failure/rollback failure. This is **MOCK VERIFIED** for service transitions, not an installed-service drill. The final whole-program browser and production acceptance gates remain open. HTTPS/firewall automation, backup scheduling/retention/off-host monitoring and target-runtime/model/capacity work remain partial and tracked separately. The qualified production pair/standalone artifacts have not been published or deployed from the dirty development source.

The package also carries artifact backup bundle/job/monitor tools and `backup-job.example.json`. Their current26-case guarded local file/encryption/receipt/restore/package regression passes; it includes unknown-outcome replay refusal and freshness/integrity alerts. Actual scheduled-task registration, retention/off-host transport and dashboard alert ingestion remain separate gaps; no task or service was installed during qualification. See BACKUP_MONITORING.md.

The next slice adds `backup-schedule.cjs`, the pinned schedule template and Windows preflight/create-only installer/runner/authority module. Its7-case guarded suite passes, including19 native driver/preflight assertions and real artifact success/failure/interruption cases; no actual task registration occurs. The earlier26-case aggregate is historical after those CLI/package extensions and its affected rerun remains tracked. SQL scheduling/coordinated snapshots, schedule replacement, retention/off-host/alert integration and actual service-account/trigger/reboot/process-stop acceptance remain separate gaps. See WINDOWS_BACKUP_SCHEDULING.md for exact configuration, pins and registration safeguards.
