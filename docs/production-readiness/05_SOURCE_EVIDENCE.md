# Source evidence index

Source đang dirty; không tương đương release đã deploy. Hash từng file và repository baseline lưu trong `.runtime/production-readiness-20261203/SOURCE_EVIDENCE_CURRENT.json`. Inventory là kiểm kê đường dẫn, không tuyên bố đọc/chạy từng dòng.

- V-INTERN-BE: branch codex/integration-readiness-20261203, commit acc3a0d19ad0c484a96a2bc85e98c2368a744b2b; 789 paths trong phạm vi source/test/scripts/deploy/CI; 71 working-tree entries.
- V-INTERN FE: branch codex/integration-readiness-20261203, commit a2fc3d5baa328a4bb523f33714f3e804d29c0b4a; 779 paths trong phạm vi source/test/scripts/deploy/CI; 49 working-tree entries.

| ID | Evidence |
|---|---|
| provider | `V-INTERN-BE/src/ai/providers/ollama.provider.ts:29-53` |
| remotePolicy | `V-INTERN-BE/src/ai/providers/ollama.provider.ts:16-40` |
| mock | `V-INTERN-BE/src/ai/providers/mock.provider.ts:7-31` |
| pdf | `V-INTERN-BE/src/ai/providers/pdf-images.ts:9-26` |
| selection | `V-INTERN-BE/src/ai/ai.module.ts:45-69` |
| facade | `V-INTERN-BE/src/ai/ai.service.ts:73-97` |
| mappedBudget | `V-INTERN-BE/src/ai/ai.service.ts:101-125` |
| mappedProvider | `V-INTERN-BE/src/ai/providers/ollama.provider.ts:62-86` |
| simulationHeader | `V-INTERN-BE/src/common/ai-simulation.interceptor.ts:6-12` |
| cvParser | `V-INTERN-BE/src/applications/cv-storage.ts:66-90` |
| cpu | `V-INTERN-BE/src/common/host-cpu-metrics.ts:4-9` |
| admission | `V-INTERN-BE/src/ai/execution/sql-local-admission.ts:10-34` |
| policy | `V-INTERN-BE/src/ai/operations/local-ai-policy.ts:25-41` |
| operations | `V-INTERN-BE/src/ai/operations/ai-operations.controller.ts:8-28` |
| controls | `V-INTERN-BE/src/ai/operations/local-ai-operations.ts:32-56` |
| projection | `V-INTERN-BE/src/ai/operations/workflow-jobs.ts:4-16` |
| inferenceJobs | `V-INTERN-BE/src/ai/operations/local-ai-jobs.ts:5-15` |
| uiJobs | `V-INTERN FE/src/components/admin/local-ai-jobs.tsx:10-34` |
| cvWait | `V-INTERN-BE/src/applications/application-workflow.service.ts:101-125` |
| apiAdmission | `V-INTERN-BE/src/common/request-admission.ts:3-14` |
| metrics | `V-INTERN-BE/src/common/http-metrics.ts:3-14` |
| sqlPool | `V-INTERN-BE/src/config/database-pool.ts:2-7` |
| registry | `V-INTERN-BE/src/agents/definitions/business-agents.ts:50-74` |
| strategy | `V-INTERN-BE/src/ai/execution/execution-strategy.ts:10-28` |
| ui | `V-INTERN FE/src/components/admin/local-ai-operations.tsx:9-33` |
| uiPolicy | `V-INTERN FE/src/components/admin/local-ai-configuration.tsx:9-33` |
| simulation | `V-INTERN FE/src/components/shared/ai-simulation-notice.tsx:5-9` |
| windows | `V-INTERN-BE/deploy/windows/Start-VInternService.ps1:2-26` |
| backup | `V-INTERN-BE/deploy/windows/Backup-VInternSql.ps1:2-26` |
| realCrash | `V-INTERN-BE/scripts/qualify-local-ai-runtime.cjs:14-22` |
