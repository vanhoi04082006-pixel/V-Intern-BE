# V-INTERN — Production Readiness và Local AI Runtime

Báo cáo implementation/qualification cho đợt bắt đầu 03/12/2026. Đây là source local và bằng chứng thực tế; chưa xác nhận release đã deploy hoặc đủ điều kiện production.

## Kết luận chính

Đã triển khai Ollama configurable qua cùng AiService cho 12 Agent, strict synthetic Mock Provider, SQL admission/lease/fencing/recovery, CV chờ AI, model mapping/configuration có audit, admin local operations, giới hạn HTTP/parser/SQL pool, Windows service/config/backup/benchmark tooling và automated qualification. Máy development không cài Ollama, không tải model, không inference CPU/GPU và không đổi provider/config/data chính.

Backend **160 suites / 1.198 unit tests** xanh; SQL/E2E **68 suites / 540 tests** xanh với real SQL và fake external integrations; frontend **170 files / 944 tests** xanh. Build FE/BE xanh, lint 0 errors; còn warnings được ghi rõ. Các số này không chứng minh quality/capacity Ollama thật.

Queue SQL lưu **10.000 metadata receipts trong 61,492 giây**. Service-level CV intake đạt 20 và 100; mức 1.000 dừng an toàn sau 392 accepted, tổng 512 hồ sơ synthetic giữ lại. Chưa có cơ sở công bố 10.000 users hoặc 1.000 phỏng vấn đồng thời. Actual process crash/restart, SQL fencing và offline login/health đã chạy; inference của thử nghiệm là mock.

**Verdict: NOT YET QUALIFIED FOR PRODUCTION.** Còn gate model/hardware, semantic/fairness datasets, full/mixed/soak load, Windows service/reboot/HTTPS và full/off-host restore. Admin projection/metrics chưa bao phủ toàn bộ yêu cầu operations rộng; xem risk register. Đã có video 88 giây của UI trước với pause/resume/probe mock và SQL IDs được đối chiếu. Video UI cấu hình cuối còn chờ mở Brave thu nhỏ. Bản ghi Codex preview đứng hình đã bị loại.

## Cách đọc và provenance

Các chương dưới ghép từ tài liệu versioned trong V-INTERN-BE/docs/production-readiness. Machine context: AI_RUNTIME_CONTEXT.json. Source citations repo/path:start-end chỉ đúng snapshot dirty được hash trong source evidence JSON; baseline commit không bao gồm thay đổi chưa commit. Artifact testing nằm ở .runtime/production-readiness-20261203, private, không commit. Báo cáo không chứa credentials hoặc raw candidate/student material.


---

## Development now, production AI later

Ngày cập nhật: 04/12/2026. Đây là phần triển khai bổ sung cho audit và upgrade plan hiện có. Không đổi quyết định tuyển dụng, scoring, RBAC hoặc quyền ghi dữ liệu của backend.

### Ba chế độ

| Chế độ | Cấu hình | Hành vi |
|---|---|---|
| Development không AI | `AI_PROVIDER=ollama`, chưa có endpoint/model khả dụng | Backend/SQL/FE vẫn khởi động. Không tự cài Ollama hoặc tải model. Inference trả lỗi có kiểm soát; CV đủ điều kiện được giữ chờ. |
| Development synthetic | `NODE_ENV=development`, `AI_PROVIDER=mock`, `AI_MOCK_ENABLED=true`, DB có tên `VIntern_LocalAI_*`/`VIntern_E2E_*`/`VIntern_Test*`/`VIntern_Sandbox*` | Fixture bắt buộc theo task, cùng interface và validator nghiệp vụ. UI có nhãn AI MÔ PHỎNG. Không cho mock dùng DB chính hoặc NODE_ENV production. |
| Production / remote AI | `AI_PROVIDER=ollama`, `AI_LOCAL_ONLY=true`, `AI_MOCK_ENABLED=false` | Chỉ Ollama local/private đã khai báo; không fallback mock hoặc cloud. Không tự pull model. Thiếu runtime không làm mất liveness/non-AI functions. |

Template: `V-INTERN-BE/deploy/development-ai.env.example`, `deploy/local-ai.env.example`. Chúng là profile bổ sung, không thay thế DB/JWT/storage/SMTP/GitHub config cần thiết. Các giới hạn mẫu là cấu hình ban đầu để qualification, không phải sức chứa đã benchmark.

### Endpoint và mạng

`OLLAMA_BASE_URL` phải là origin, không chứa credential, path, query hoặc hash. Remote cần exact origin trong JSON `OLLAMA_ALLOWED_ORIGINS`. HTTPS được ưu tiên. HTTP private IPv4, service DNS một nhãn trong private Docker network, hoặc `host.docker.internal` chỉ chấp nhận khi bật explicit `OLLAMA_ALLOW_PRIVATE_HTTP=true`; HTTP public bị từ chối. Không mở cổng Ollama trực tiếp cho sinh viên hoặc Internet. HTTPS relay phải có authentication/mTLS hoặc firewall private phù hợp; không đặt token trong URL.

| Backend ở đâu | Ollama ở đâu | Cách nối |
|---|---|---|
| Native Windows | cùng Windows | loopback + port operator chọn |
| Docker container | cùng Docker network | service DNS + allowlist; không dùng localhost để gọi host khác |
| Docker Desktop | Windows host | `host.docker.internal` khi mạng thực tế cho phép; Ollama chỉ bind interface private cần thiết và firewall giới hạn container/subnet |
| WSL2 | Windows host / máy khác | dùng địa chỉ host/private thực sự kiểm chứng; NAT và mirrored networking khác nhau, không mặc định localhost xuyên qua mọi mode |
| Windows dev | server AI riêng | private HTTPS origin, exact allowlist và ACL/firewall. Agent không đổi source. |

Nghiêm cấm mở `0.0.0.0:11434` ra public để giải quyết nhanh vấn đề kết nối. Script native service mặc định yêu cầu loopback; remote/network service cần thiết kế private binding và firewall riêng trước qualification.

### Model và tài liệu PDF

`OLLAMA_MODEL_MAP_JSON` ánh xạ agentId, featureId hoặc task vào model; nhiều khóa dùng chung một model được hỗ trợ. Danh sách khóa hiện tại được API quản trị trả về. Thứ tự ưu tiên: agentId → featureId → task → default. `/api/show` được kiểm tra trước khi gửi prompt: phải có `completion`, không phải remote alias. CV chấm bố cục cần thêm `vision` và bộ chuyển PDF.

PDF được rasterize bằng executable `pdftoppm` do operator cài dưới project, cấu hình `OLLAMA_PDF_RENDERER`, `PROJECT_STORAGE_ROOT` và các giới hạn trang/kích thước/thời gian. Temp nằm trong `.runtime/ai-pdf` dưới storage root. Không tự tải tool. Child process không nhận secrets; argument array không shell; ảnh/temp được giới hạn và dọn theo danh sách file xác định. Rasterizer phải chạy bằng service account quyền thấp, được cập nhật và qualification với PDF synthetic trước khi nhận PDF thật.

Không được âm thầm bỏ rubric bố cục hoặc chấm bố cục từ text-only để lách việc thiếu model vision. Đợt tuyển không dùng policy chấm bố cục không bị chặn chỉ vì thiếu renderer. Kết quả contract mock không chứng minh chất lượng OCR, bố cục hoặc fairness của model thật.

### Admin

Mở Quản trị → Vận hành & Cấu hình → Cấu hình:

1. Xem provider thực tế, nhãn mô phỏng, RAM/API metrics, model tags/loaded models. GPU/VRAM và online users chưa có nguồn đo trả **Chưa đo**.
2. Tạm dừng/tiếp tục nhận inference; xem và hủy lượt chờ/đang chạy. Giảm concurrency không giết lượt đang chạy.
3. Thay global/model/workload/queue limits: version CAS, quyền admin + `settings.update`, audit SQL. Đây là per-database global admission, khác per-process HTTP/SQL pool limits.
4. Cấu hình endpoint/default model/model map/context/output/timeout/retries. Lưu dùng cho lần restart kế tiếp; UI phân biệt active version và stored version. Provider selection vẫn do deployment env quyết định.
5. Kiểm tra model mặc định chỉ gọi metadata `/api/show`, không inference/pull/load. Kiểm tra AI có kiểm soát gọi JSON `{ok:true}` qua AiService/admission; giới hạn 2 lần/phút. Probe không đánh giá chất lượng nghiệp vụ.
6. Reservation chưa rõ inference đã dừng được giữ lại. Chỉ giải phóng sau khi xác minh worker/provider thực sự dừng, tick xác nhận và lưu audit. Không tự refund/replay unknown outcome.

API `/admin/ai-operations/jobs` chiếu các nguồn CV/Agent/code-review/mail hiện có, tối đa 25/source và 50 tổng sau lọc. Không phải tổng số job toàn hệ thống, không lộ payload/CV/source code/mail recipients. Nguồn truy vấn thất bại báo unavailable thay vì số 0 giả. Inference receipts không thay thế durable domain jobs.

### Khi AI offline

CV đã verify giữ trạng thái queue với `lastCode=WAITING_FOR_AI`; UI candidate hiển thị chờ AI. Worker không tiêu tốn attempt chỉ vì model/renderer bắt buộc chưa sẵn sàng. Các job chờ được xét lại theo worker tick; không reset tài khoản hay mất upload. Các tác vụ realtime vẫn báo lỗi có kiểm soát và người dùng thử lại; không giả một câu hỏi/điểm số thành kết quả thật.

Mentor/interview/code-review không được tự replay business mutations chỉ từ inference receipt. Context/authorization/lease phải được kiểm tra ở domain boundary. Review dang dở có chính sách retry theo submission và SHA, không tự kết luận điểm chính thức. Phần phục hồi mỗi workflow tiếp tục dùng contract hiện có và được kiểm tra trong bộ E2E.

### Kiểm tra bằng CLI

`node V-INTERN-BE/scripts/check-local-ai.cjs` dùng `VINTERN_API_BASE_URL`, `VINTERN_OPERATOR_TOKEN` trong process environment và `VINTERN_CHECK_OUTPUT` dưới project. Không ghi token vào command line hoặc log. Chỉ thêm `--inference` khi đã chốt phạm vi probe. Read-only check offline không được coi là inference VERIFIED.

Script qualification chỉ dùng DB synthetic explicit. Bản migration 56/57 phải chạy trên staging trước; chưa áp dụng vào primary trong đợt development này.

### Fixture cho development

Mock dùng fixture explicit theo task; có thể ghi đè bằng khóa `agentId:task` hoặc `featureId:task`. Fixture `{"$mockSequence":[response0,response1]}` chọn theo số observation do backend chuẩn bị, tách biệt các execution đồng thời; hết sequence báo lỗi, không tự bịa kết quả. Payload vẫn đi qua validator nghiệp vụ và luôn có `simulated:true`. HTTP response trong mode mock được đánh dấu `X-VIntern-AI-Simulation: true`. Profile development chỉ có connectivity fixture; dataset cho nghiệp vụ phải được chuẩn bị theo schema và tài nguyên synthetic của từng luồng.

Template production đặt ledger ở enforce với rate card rỗng để fail closed. Điền đầy đủ credits/rates cho actual model tags, chạy probe và workload qualification trước khi bật `APPLICATION_WORKER_ENABLED=true`. Lưu model map trong admin không tự tạo rate card mới hoặc cấp thêm ngân sách.

CV parser có các biến `CV_PARSER_MAX_CONCURRENT`, `CV_PARSER_HEAP_MB`, `CV_PARSER_TIMEOUT_MS`, `CV_PARSER_MAX_OUTPUT_BYTES`; defaults giữ hành vi2 parser/128MB/20s/512000bytes. Đây là per-process limits, cần nhân theo replica và kiểm chứng bộ nhớ thật.

Admin cũng có `/admin/ai-operations/local/jobs`: lọc theo Job/request/user/resource UUID, model, Agent, workload, status; 30 receipts/trang, offset tối đa10.000. Live offset window có thể dịch khi có arrivals mới, không bảo đảm snapshot toàn bộ lịch sử. Không trả prompts/input/output private. Đổi ưu tiên0..10 chỉ cho job QUEUED còn deadline, giữ SQL control lock/version CAS và audit. UI không dùng nút Retry generic để replay nghiệp vụ từ inference receipt.

---

## Windows production deployment

Trạng thái: bộ script/config đang được qualification trên development; cài service, reboot, GPU/inference và public HTTPS phải kiểm chứng trên Windows Server thật. Không cài Ollama hoặc model trên development.

### Chuẩn bị release

1. Chốt cặp commit FE/BE, chạy CI và regression; giữ hai build trước để rollback. Không build trực tiếp đè release đang chạy.
2. Dùng Node phiên bản trong repository, SQL Server/TLS, private storage, secrets và grader phù hợp. Source, project-local npm/tool caches, SQL files, uploads, model storage, logs, backup nằm dưới project root theo AGENTS.md.
3. Trong workspace hiện tại, mỗi PowerShell build/test/npm process chạy `manual-runtime/Use-ProjectStorage.ps1` trước. Release cũng có helper portable `deploy/windows/Use-ReleaseStorage.ps1` và `scripts/project-storage.cjs`, không phụ thuộc thư mục tool ngoài repository. Dùng `npm ci` từ lockfile, không global install. BE: `npm run build`; FE: `VINTERN_STANDALONE=1`, `npm run build`; copy `.next/standalone`, static và public vào release package theo Next standalone contract. `NEXT_PUBLIC_API_BASE_URL` là build-time value, cần HTTPS endpoint đúng môi trường.
4. Cài Ollama từ nguồn chính thức trên server, đặt `OLLAMA_MODELS` và TEMP/TMP dưới project trước khi tải model. Dùng local-only/cloud-disabled service config. Không dùng một model `*-cloud` hay local alias trỏ remote. Chỉ tải model sau khi kiểm tra hardware/license và dung lượng.
5. Tạo private API/web/Ollama env files, không commit; hạn chế ACL cho administrator và service identity. Dedicated service identity chỉ có quyền đọc release, ghi thư mục runtime/upload/log cần thiết; DB account không sysadmin. Không dùng admin desktop session để giữ app chạy.

### Service scripts

`V-INTERN-BE/deploy/windows/Start-VInternService.ps1` đọc manifest + literal env assignments; không execute env text. API bắt buộc production/Ollama/local-only/mock-disabled, tracing tự động tắt, bind loopback. Web standalone bind loopback. Ollama là optional service với explicit production approval, model/temp storage dưới project; chỉ cho `serve`, không `pull`.

Sao chép `release-manifest.example.json` thành file private dưới project, điền **hai commit hash 40 ký tự**, executable, build entrypoints, workingDirectory, env file. Manifest là allowlisted operator input, chỉ admin được sửa. Generator không tự cài dịch vụ:

```powershell
& .\manual-runtime\Use-ProjectStorage.ps1
& .\V-INTERN-BE\deploy\windows\New-VInternServiceConfiguration.ps1 `
  -Manifest '<project>\private\release-manifest.json' `
  -OutputDirectory '<project>\services\release-id' `
  -PowerShellExecutable '<existing-pwsh.exe>' `
  -StorageRoot '<absolute-project-root>'
```

Đặt `PROJECT_STORAGE_ROOT` cùng root với `-StorageRoot`; có thể lưu release builds trong các thư mục version dưới root và giữ runtime/private data ở root chung. Node CLI nhận biến này từ process environment. Package BE phải gồm dist, runtime dependencies, scripts và deploy/windows; không chỉ copy dist rồi bỏ các deployment helpers.

Generator tạo XML WinSW Automatic + delayed auto-start, bounded rolling logs, restart delay và 45s stop timeout. Default identity `NT AUTHORITY\LocalService`, không LocalSystem. Dùng WinSW binary từ official release, xác minh checksum/signature, lưu dưới project; đặt binary cùng tên XML, operator chạy install/start bằng quyền quản trị. Không đưa service password vào source. Chưa cài hay chạy service trong qualification development.

SQL Server và Ollama phải sẵn sàng theo startup policy; AI offline không làm chết non-AI app. DB unavailable vẫn làm readiness fail. Cần giám sát restart loop; restart vô hạn không thay thế incident alert hoặc disk/memory monitoring.

### HTTPS và private services

Native Windows có thể dùng IIS + ARR/URL Rewrite hiện hữu; `iis-web.config.example` chỉ là routing template tới API8080/web3001 loopback. Operator phải cài/kiểm chứng IIS modules, bật ARR reverse proxy, cấu hình HTTPS certificate/binding, preserve host, forwarded headers, request/body/timeouts, WebSocket/SSE nếu dùng. Template chưa phải public HTTPS qualification.

Docker deployment tiếp tục dùng compose/nginx đã có. Không trộn loopback của native host với localhost trong container. SQL/Ollama/grader không publish Internet; firewall chỉ cho edge HTTPS443 và administration network cần thiết. TLS SQL production phải validate certificate. Grader tách khỏi API, job code untrusted không chạy dưới account API/SQL/Ollama.

### Migrations và rollback

Backup/verify trước, pause intake nếu cần, đợi hoặc reconcile unknown inference; apply additive migrations từ qualified BE release bằng operator account. App runtime `synchronize=false`, không tự chạy schema migration mỗi boot.

Migrations56/57 thêm admission tables/index/correlation; down57 chặn khi còn correlation/dispatched evidence. Rollback ưu tiên **flag/provider config + cặp release trước**, giữ additive schema/evidence. Không drop ledger/checkpoint để đạt rollback. Nếu dữ liệu/schema không tương thích, restore vào DB khác rồi diễn tập chuyển connection; không `WITH REPLACE` trên primary. FE/BE phải rollback cùng compatibility contract.

### Backup và restore

`scripts/backup-local-sql.cjs`: COPY_ONLY + CHECKSUM bằng app/operator SQL connection; restore chỉ tên `VIntern_RestoreTest_*` mới, không drop/replace. App thiếu CREATE DATABASE/VERIFY permission là đúng least privilege; không cấp sysadmin để chạy app.

`deploy/windows/Backup-VInternSql.ps1`: native SQL host, Windows integrated operator login, private paths, CHECKSUM + SHA256 + VERIFYONLY, optional fresh synthetic restore. Default physical check ít RAM (`PHYSICAL_ONLY,TABLOCK,MAXDOP=1`), `-FullCheck` cho full DBCC trên server đủ tài nguyên. Phân biệt hai mức kiểm tra trong báo cáo; command timeout180s, không nới quyền app.

Qualification 03/12 đã tạo backup synthetic, verify checksum, restore mới và kiểm tra physical; artifact giữ dưới `.runtime/production-readiness-20261203/backup-rehearsal`. Đây không phải diễn tập off-host disaster recovery. Cần backup cả uploads/private evidence/secrets được mã hóa, kiểm tra consistency point và giữ bản off-host do operator cấu hình. Không tự purge backup; chưa chốt RPO/RTO số giờ/phút khi chưa đo và chưa có retention policy.

### Gate trước go-live

Connectivity/model metadata → bounded inference probe → human-reviewed CV/interview/code quality fixtures → controlled concurrency ladder → sustained mixed workload → failure/cancel/worker-crash/restart → backup/restore + release rollback → reboot và không đăng nhập desktop → HTTPS/RBAC/privacy checks.

Không lấy số user đăng nhập, số request/giây, số job queued và concurrency inference làm cùng một số. Chưa đủ dữ liệu để công bố 1.000/10.000 người dùng đồng thời. Chỉ tăng concurrency sau benchmark server thật, giữ RAM/VRAM/SQL/latency headroom và stop conditions.

Official references: [Ollama Windows](https://docs.ollama.com/windows), [Ollama API](https://docs.ollama.com/api/generate), [WinSW XML configuration](https://github.com/winsw/winsw/blob/v3/docs/xml-config-file.md), [SQL restore verification](https://learn.microsoft.com/en-us/sql/t-sql/statements/restore-statements-verifyonly-transact-sql).

---

## Qualification và capacity

Không cài Ollama/model hoặc chạy CPU/GPU inference trên máy development. Các phép đo hiện tại không được quy đổi thành số người dùng hoặc throughput AI thật.

### Phân loại

- **VERIFIED**: hành vi cụ thể đã chạy thật, ví dụ transaction SQL, auth/API, process crash, checksum/restore.
- **MOCK VERIFIED**: cùng contract/provider interface nhưng output inference là synthetic. Không xác nhận chất lượng model.
- **READY FOR PRODUCTION VALIDATION**: implementation/tool đã có, cần server và dữ liệu qualification đúng phạm vi.
- **BLOCKED BY HARDWARE**: GPU/VRAM/model loading/real inference/concurrency không thể đo tại máy này.
- **FAILED**: test hoặc setup thất bại, giữ log và nguyên nhân; chỉ đổi trạng thái khi có kết quả chạy lại đúng phạm vi.

`SAFE_STOP` là điều kiện dừng an toàn của benchmark, không phải PASS hay một mức sức chứa đã chứng minh.

### Các tool đã bổ sung

| Tool | Phạm vi | Điều kiện bảo vệ |
|---|---|---|
| `scripts/qualify-local-ai-recovery.cjs` | SQL claim race, stale preparation, dispatched unknown hold, cancellation/fencing | DB synthetic explicit; không purge nghiệp vụ; trả control ban đầu |
| `scripts/qualify-local-ai-runtime.cjs` + `start-local-ai-sandbox.cjs` | backend child-process kill/restart thật, health/login khi Ollama vắng, probe mock | loopback, DB synthetic, secrets cloud/GH/SMTP bị loại khỏi child, không gọi model thật |
| `scripts/qualify-e2e-isolated-suites.cjs` | nguyên bộ E2E hiện có, DB mới riêng mỗi suite | Windows integrated SQL operator; tên DB CI numeric; file MDF/LDF dưới project; chỉ thu hồi DB synthetic mới do đúng lần chạy tạo và pass; giữ DB fail |
| `scripts/qualify-local-ai-metadata.cjs` | enqueue/persistence metadata20/100/1.000/10.000 | RAM/disk/time guards, batch4; không inference, không HTTP/CV/user workload |
| `scripts/qualify-mock-inference.cjs` | provider structured output + SQL admission lifecycle | fixture strict, max2 callers, global inference1, RAM/disk/time guards, kết quả simulation |
| `scripts/check-local-ai.cjs` | admin API metadata hoặc một bounded schema probe | operator token trong env, không log token, output dưới project |
| `scripts/benchmark-ollama.cjs` | direct Ollama JSON microbenchmark trên server thật | hai explicit approval flags, maintenance window, 1..8 client concurrency, tối đa100 requests, timeout/RAM/disk guards, không pull model |
| `deploy/windows/Backup-VInternSql.ps1` | backup/verify/restore physical hoặc full DBCC | integrated operator; private local paths; không replace/drop primary; target restore mới |

Các lượt chạy ban đầu dùng chung một DB không phù hợp toàn bộ suite vì một số test yêu cầu fresh schema/fixture; log gốc được giữ và harness tạm đã thay bằng bộ per-suite. Không sửa assertion để chấp nhận dữ liệu nhiễu. Riêng assertion runner cũ `not_probed` được cập nhật sang contract mới `not_configured` + `gradeVerified=false`, với runner credentials bị loại khỏi test.

### Những bằng chứng đã có

Artifacts gốc nằm `.runtime/production-readiness-20261203`, giữ log fail và pass. `runtime-crash-offline.json` ghi actual process kill, SQL recovery, `ai_runs` failed, unknown capacity giữ lại, audited reconciliation và probe mới; mock output có nhãn rõ. `sql-recovery-v2.json` xác minh sự khác nhau giữa trước và sau provider dispatch.

Metadata load đầu tiên đạt20/100/1.000, 10.000 dừng ở budget60s. Sau index, mức10.000 đạt9.300 rồi dừng ở budget180s. Tối ưu enqueue bằng cách giữ capacity check có khóa và chuyển recovery UPDATE sang claim/background sweep đã đạt10.000/10.000 trong61.492ms ở cùng budget180s, batch4, không dispatch inference. Đây là kết quả sau migration index và thay đổi enqueue; không xóa/chỉnh artifact cũ. Nếu chạy lại với index hoặc budget khác, dùng filename mới và công khai khác biệt.

Backup synthetic16.6MB đã VERIFYONLY/CHECKSUM, SHA256, restore vào DB mới và physical DBCC. Full DBCC có ca đợi memory grant `RESOURCE_SEMAPHORE` trên máy8GB; không tăng memory SQL shared hay nới quyền app để làm xanh. Physical-only không thay thế full corruption/logical consistency qualification trên server.

Video bằng chứng phải kiểm tra frame thực sự phản ánh UI thay đổi. Đoạn ghi khung preview đứng hình bị loại khỏi bằng chứng thao tác; không ghép screenshot thành video để gọi là thao tác thật. Video và credential riêng không commit vào repository.

### Workload matrix cần chạy trên staging/server

| Luồng | Kịch bản cần phân biệt |
|---|---|
| CV | upload/verify accepted → waiting → parse/visual policy/facts/match/coordinator → persisted outcome;20/100/1.000/10.000 arrivals, không gửi email thật |
| Interview | mở nhiều phiên, first question, next question, clarify, submit/grading; thời gian chờ, cancel và phiên timeout; không gọi question count là token count |
| Code review | immutable GitHub evidence fixture + signed local runner fixture → strict review → domain authorization/current SHA → instructor workflow; nhiều submissions, duplicate triggers, worker chết |
| Mentor | concurrent same-conversation versus different conversations; order/lease/cancel; không reorder persisted messages để che lỗi |
| Planning/evaluation/recommendations | prepared context, schema, access isolation, root budget, stale context, confirmation/commit policy hiện hành |
| Non-AI | auth, dashboard, nhiệm vụ, nộp URL, GitHub metadata, notification, admin queue khi AI unavailable; external APIs fake/throttled |

Bộ E2E hiện có kiểm tra nhiều contract trên SQL thật và fake provider. Nó không tự chứng minh mọi arrival level trên bảng đã hoàn thành. Các mức full CV/mixed workload chưa đo phải giữ **READY FOR PRODUCTION VALIDATION**, không gộp với metadata queue tests.

### Cách xác định capacity

Đo arrival rate theo feature, phân bố input/output/context, thời gian inference/model load, number of models loaded và service time p50/p95/p99. Xác định backlog age/throughput/error rate, API/SQL/upload RAM, CPU, VRAM và disk IO. Số liệu phải tách cold/warm cache và workload đồng nhất/hỗn hợp.

Một mô hình ước tính là `arrival jobs/s = active users × requests/user/s × AI fraction`, `required active slots ≈ arrival jobs/s × mean service seconds`. Chỉ là công cụ planning; tail latency, burst, multi-step calls, PDF preprocessing, checkpoint SQL và GPU contention cần đo thực tế. Không đưa con số giá/model speed bịa vào phép tính.

Tăng tải từng bước, explicit duration/concurrency/resource limits. Dừng khi RAM/disk guard, timeout/error budget hoặc latency SLO đã chốt vượt ngưỡng. Không giảm test coverage/threshold để có kết quả đẹp. Soak, OOM, disk-full, reboot và power-loss chỉ diễn tập ở môi trường disposable đủ tài nguyên.

### Hardware tiers

Development: chạy FE/BE/SQL + mock, không model. Small production: một Windows host có đủ RAM/VRAM cho model đã chọn, storage IOPS và headroom được chứng minh. Medium: có thể tách private AI server trước khi thêm framework/queue mới. Large: chỉ tách database, workers, nhiều GPU/API replicas/load balancer sau khi profiling chỉ rõ bottleneck. Không thể gán số users cho từng tier khi chưa biết model/context và workload.

Một Windows host là SPOF của API, SQL, storage và GPU. Backup off-host, restore rehearsal, alerting và release rollback giảm recovery risk; chúng không tạo HA. RPO/RTO cần được nghiệp vụ chốt rồi diễn tập và đo, hiện chưa có cam kết định lượng.

### Root budget và credits

SQL inference admission giới hạn CPU/GPU slots; invocation ledger giới hạn attempts/tokens/estimated credits theo workflow. Hai cơ chế có mục đích khác nhau. Enforce ledger yêu cầu rate card cho key `ollama:<model-tag>` trong `AI_EXECUTION_RATE_CARD_JSON`; đổi/add model map phải cập nhật rate card tương ứng và restart. Có thể dùng `operator_credit` cho self-hosted compute; giá trị phải do operator xác định, không gọi chúng là invoice provider. Không tự refund unknown outcome; token estimate không phải hard context/provider billing guarantee.

CV intake thực với PDF synthetic:20 hồ sơ trong3.401ms,100 trong15.947ms,2 callers. Mức1.000 dừng an toàn sau392/1.000 trong60.289ms; tổng512 application/unverified đã lưu. Chưa chạy mức10.000 CV sau stop condition. Đây là service/parser/storage/SQL/outbox intake, không có HTTP arrival hoặc chấm AI. Script `qualify-cv-intake-load.cjs` cho phép chọn concurrency1..16, time/RAM/disk guards; không gửi mail và không verify/chấm hồ sơ.

---

## Kiến trúc và phạm vi nghiệp vụ

AS-IS giữ NestJS modular monolith + Next.js + SQL Server/TypeORM + LangChain/LangGraph và safe LangSmith outbox hiện có. Không thêm Redis, Kafka, vector DB, microservice hoặc Kubernetes. Ranh giới scoring, authorization và database mutation tiếp tục ở backend.

### Runtime sau thay đổi

```mermaid
flowchart LR
  U[Ứng viên / sinh viên / giảng viên / admin] --> FE[Next.js]
  FE --> API[NestJS auth / RBAC / resource authority]
  API --> Domain[CV / interview / mentor / planning / review / evaluation]
  Domain --> Facade[AiService + invocation envelope]
  Facade --> Engine[Business Agent engine / LangGraph runtime]
  Engine --> Facade
  Facade --> Provider[Unified provider interface]
  Provider --> Gate[SQL admission: priority / limits / lease / fencing]
  Gate --> Ollama[Configured local or private Ollama]
  Gate --> Mock[Explicit synthetic provider in isolated dev/test]
  API --> SQL[(SQL Server domain / jobs / checkpoints / audit)]
  Gate --> SQL
  Domain --> Runner[Separate signed WSL/Docker grader]
  Domain --> GH[GitHub evidence integration]
  Engine --> Outbox[Safe SQL telemetry outbox]
  Outbox --> Export[Bounded metadata exporter]
  Export --> LS[LangSmith]
```

Hai provider Ollama/mock là hai lựa chọn cấu hình loại trừ nhau; sơ đồ không phải fallback. Các cloud adapter cũ vẫn có để giữ compatibility nhưng bị cấm khi `AI_LOCAL_ONLY=true`. Không đổi primary sang provider mới trước qualification.

### Admission và phục hồi

```mermaid
stateDiagram-v2
  [*] --> QUEUED: SQL receipt + deadline
  QUEUED --> PROCESSING: serialized claim / capacity held
  PROCESSING --> PREPARED: model metadata / PDF prep
  PREPARED --> DISPATCHED: fenced dispatch marker
  DISPATCHED --> COMPLETED: validated response + live lease
  PROCESSING --> FAILED: expired before dispatch / release slot
  PREPARED --> FAILED: expired before dispatch / release slot
  DISPATCHED --> UNKNOWN_HOLD: crash / cancellation / transport uncertainty
  UNKNOWN_HOLD --> FAILED: operator confirms provider stopped / audit release
  QUEUED --> TIMED_OUT: deadline
  QUEUED --> CANCELLED: authorized control
```

PREPARED/DISPATCHED/UNKNOWN_HOLD là diễn giải các trường `status`, `dispatched`, `capacityHeld`, `errorCode`, không phải enum SQL mới. Unknown giữ capacity để tránh oversubscription. Timer recovery không replay business input; input không được serialize trong admission table.

`ai_local_control` khóa `UPDLOCK,HOLDLOCK` giữ cap chung giữa API workers cùng DB. Global/model/workload limits và priority aging bảo vệ tài nguyên. Những giá trị này không điều khiển trực tiếp GPU driver; Ollama process còn cần `OLLAMA_NUM_PARALLEL`, `OLLAMA_MAX_LOADED_MODELS`, `OLLAMA_MAX_QUEUE` phù hợp. Limits API, SQL pool và CV worker là per-process, phải nhân theo số replica.

### Tất cả Agent/workload hiện có

Registry có11 business Agent definitions và1 knowledge-assistant. Tên Agent không bảo đảm mỗi execution phải là agent loop; policy structured/agentic hiện có được giữ.

| Agent / task | Mục đích / integration | Recovery boundary |
|---|---|---|
| cv-analyst | bằng chứng CV → facts, schema backend | CV revision, lease, facts checkpoint; chờ runtime thay vì hao attempt |
| role-matcher | facts + career catalog → role proposal | current catalog/context hash; backend chọn/lưu theo rule |
| interview-coordinator | gợi ý slot đã qualified | booking capacity transaction; không tự tạo slot từ model |
| interview-conversation | câu hỏi / clarify theo phiên | session ownership/count/answer ledger; realtime error rõ, không tự bịa câu hỏi |
| interview-evaluator | rubric + answers → đề xuất đánh giá | backend rubric/scoring/decision hiện hành; không thay rule tuyển dụng |
| project-planner | project context → sprint plan | reviewed plan/version; domain commit authority |
| code-reviewer | source evidence + trusted tests → review | immutable SHA, task version, review lease; runner riêng, giảng viên xác nhận điểm |
| learning-mentor | hội thoại và retrieval có phân quyền | SQL message ordering/lease/cancel; không gộp context người khác |
| performance-advisor | context sinh viên → recommendation | actor/resource scope + schema; không cấp quyền mới |
| replacement-advisor | context tham gia → replacement advice | backend rules/commit policy, không tự thay sinh viên từ prompt |
| instructor-assistant | evaluation context → hỗ trợ nhận xét | owner/grants và version được recheck |
| knowledge-assistant | retrieval/tools theo nguồn cho phép | private checkpoint, bounded tool loop, resource visibility |
| cv-quality-screening (structured task) | PDF hình ảnh + rubric → quality proposal | verified page count, vision capability, same output validator; không phải Agent thứ13 |

Model routing cho cả12 Agent qua cùng AiService/provider contract; không viết Ollama URL trong từng Agent. Registry policy và schema vẫn authority. Thay strategy cần dataset/approval gates hiện có; không tự chuyển mọi Agent sang one-call chỉ vì đổi provider.

### Lifecycle quan trọng

```mermaid
sequenceDiagram
  participant C as Candidate
  participant API as NestJS
  participant DB as SQL Server
  participant W as CV worker
  participant G as AiService/admission
  participant O as Ollama
  C->>API: Upload + verify CV
  API->>DB: Durable application / private document
  W->>O: Cached tags / required capability metadata
  alt AI unavailable
    W->>DB: WAITING_FOR_AI; preserve attempts/data
    API-->>C: Waiting status
  else Required runtime available
    W->>DB: Claim current revision + lease
    W->>G: Prepared context / strict schema
    G->>DB: Budget + queued receipt + fenced claim
    G->>O: Bounded structured inference
    O-->>G: Actual output/usage
    G->>DB: Validated run/receipt
    W->>DB: Domain guard + persist facts/match/booking
    API-->>C: Real domain outcome
  end
```

### Trạng thái qualification

Unit/HTTP contract tests cho Ollama/mock, SQL admission/recovery, actual backend process crash và offline startup đã chạy trong development. E2E hiện có tiếp tục chạy với SQL thật/fake integrations, không gọi model trả phí. Qualification từng arrival level cho full CV, phỏng vấn đồng thời, mixed grading và production rollback/reboot vẫn cần log hoàn chỉnh trước khi công bố đạt.

Không tuyên bố graph recovery giải quyết mọi side effect: CV/bookings, task state, GitHub effects, email delivery và signed runner có idempotency/authority khác nhau. Admission state không đủ chứng minh business success. Không tự resume code review/decision hoặc gửi lại mail từ một receipt hết lease.

---

## Source evidence index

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

---

## Kết quả qualification

Đợt triển khai bắt đầu 03/12/2026. Chỉ dùng SQL fixture/synthetic cho qualification; primary không được reset, migration hoặc chuyển provider. Timestamp UTC trong từng artifact là nguồn thời gian của lần chạy. Source dirty không phải một release đã commit/deploy.

### Kết quả cuối theo phạm vi

| Kiểm tra | Kết quả thực tế | Phân loại / artifact |
|---|---|---|
| Backend unit | 160 suites, 1.198 tests PASS, 0 failed/skipped | VERIFIED — `be-unit-final-ops.json` và `.log` |
| Backend build | `nest build`, exit 0 | VERIFIED — `be-build-final-ops.log` |
| Backend lint | 0 errors, 16 warnings console hiện có | VERIFIED cho gate error — `be-lint-final-ops.log` |
| E2E | 46 suites, 385 tests PASS, fresh SQL riêng mỗi suite | VERIFIED contract/SQL; AI/external integrations giả lập — `isolated-e2e-v7.json` |
| SQL suites | 21 suites/149 tests và suite local operations mới/6 tests | VERIFIED — `isolated-sql-v2.json`, `local-jobs-http-final.json` |
| SQL/HTTP regression cuối | applications, authentication, local operations: 3 suites/46 tests PASS | VERIFIED — `final-http-sql-contracts.json`; đã nằm trong các bộ trên, không cộng lặp |
| Frontend toàn bộ | 170 files, 944 tests PASS | VERIFIED — `fe-all-tests-final-ops.log` |
| Frontend sau sửa nhãn cuối | local operations: 1 file/1 test PASS | VERIFIED — `fe-operations-final.log`; không cộng như test mới |
| Frontend build cuối | Next production build thành công, output riêng `.next-qualification` | VERIFIED — `fe-build-final-ops.log` |
| Frontend typecheck/lint | typecheck PASS; lint 0 errors, 51 warnings hiện có | VERIFIED — `fe-typecheck-v9.log`, `fe-lint-final-ops.log`; build cuối cũng chạy TypeScript |
| SDK/provider contracts | Ollama HTTP giả, JSON/domain validation, model map, abort, PDF adapter giả, mock guards | MOCK VERIFIED về inference; nằm trong unit tests |
| Reservation đúng model | test ban đầu tái hiện quote/log nhầm default model; sửa bind model trước reservation; 3 suites/27 tests PASS | VERIFIED contract — `mapped-model-quote-red.log`, `mapped-model-quote-green-verified.log` |
| SQL recovery | 6 checks PASS: migration, preparation expiry, unknown dispatch, cancel, late cancel, invalid output | VERIFIED — `sql-recovery-v3.json` |
| Actual process crash | kill backend child đang dispatch mock, restart, run failed/fenced, hold/reconcile, probe tiếp; AI offline health/login vẫn dùng được | MOCK VERIFIED overall — `runtime-crash-offline-final.json`; SQL/process/HTTP là thật |
| Windows scripts | Node syntax, PowerShell parse, WinSW XML generation, reject dev profile; literal env không execute command | VERIFIED contract — `node-script-syntax-final.json`, `windows-script-parse-final.json`, `service-startup-contract.json` |
| Backup/restore synthetic | COPY_ONLY/CHECKSUM, SHA256, VERIFYONLY, restore DB mới, physical DBCC PASS | VERIFIED theo đúng phạm vi — `backup-rehearsal/`; chưa off-host DR/full server qualification |
| Production dependency audit | FE: 0; BE: 3 moderate trong chuỗi TypeORM/glob/minimatch, 0 high/critical | VERIFIED npm advisory snapshot — `*-production-dependency-audit.json`; không đổi dependency |

Tổng duy nhất của E2E+SQL là **68 suites / 540 tests**. Không cộng lượt rerun hay bộ unit vào con số này. Toàn bộ artifact ở `.runtime/production-readiness-20261203/`, private, không commit log/credential.

### Load measurements

| Phạm vi | Mức | Kết quả | Ý nghĩa |
|---|---|---|---|
| SQL queued metadata, batch 4 | 20 / 100 / 1.000 / 10.000 | đủ từng mức; 0,172 / 0,439 / 3,289 / **61,492 giây** | VERIFIED persistence/admission metadata; không CV/HTTP/inference |
| Mock structured provider + SQL admission | 20 / 100 | 20 completed/3,075 giây; 100 completed/14,109 giây | MOCK VERIFIED, max 2 callers/global 1; không model capacity |
| Real service-level PDF intake, 2 callers | 20 / 100 | 20 accepted/3,401 giây; 100 accepted/15,947 giây | VERIFIED parser/storage/application/outbox; chưa HTTP/verify/AI/email delivery |
| Cùng CV intake | 1.000 | **392/1.000**, dừng ở 60,289 giây; tổng 512 retained synthetic applications | SAFE_STOP_TIME_BUDGET; không PASS mức 1.000 |
| CV 10.000, interview 1.000, mixed/realtime, login/dashboard/submission 10.000 | chưa chạy đủ | NOT VERIFIED | Không suy từ queue metadata hoặc mock ra số người dùng |

Artifact: `sql-metadata-load-enqueue-optimized.json`, `mock-provider-load.json`, `cv-intake-load.json`. P50/P95/P99 ghi ở các artifact có đo. Không bịa percentile khi harness không thu thập. Các giới hạn time/RAM/disk và số callers là cấu hình kiểm thử, không phải SLO production đã chốt.

### Lỗi đã gặp và xử lý

- Các lượt E2E đầu dùng chung fixture hoặc sai migration prefix; thay bằng harness fresh database per suite, giữ DB/log thất bại. Suite migration tự quản schema, không premigrate. Bộ cuối 46+22 xanh.
- Assertion runner cũ `not_probed` không đúng contract mới; kiểm tra `not_configured` và `gradeVerified=false` khi test không có runner config. Test child loại credentials/live integrations; không probe/chấm bài thật.
- Telemetry fixture thiếu explicit endpoint/sample=1; cấu hình fake sink rõ ràng để thực sự có event, giữ assertions.
- FE feedback test cũ bị ảnh hưởng vì panel độc lập mới gọi API; mock đúng child panels, giữ feedback assertions. Bộ 942 xanh.
- Sai model quote phát hiện bằng test đỏ; binding được đóng trước log, attempt reservation và dispatch, dùng cùng model trong retry. Test freeze model tránh mutable execution metadata đổi route giữa chừng.
- Cancel sau operation hoàn tất và invalid schema không còn giữ capacity vô cớ; cancel/stale result vẫn không commit. Dispatch không rõ kết quả vẫn giữ hold.
- SQL metadata 10.000 trước tối ưu từng SAFE_STOP ở 60s, rồi 9.300/10.000 ở 180s. Tối ưu enqueue giữ serialized cap nhưng chuyển recovery UPDATE sang claim/background sweep; lần cuối 10.000 đủ ở 61,492 giây. Giữ nguyên log cũ.
- Full DBCC có lần đợi memory grant trên máy 8GB. Không sửa shared SQL memory hay cấp app sysadmin; final restore được công bố ở mức physical check.
- Video ghi Codex preview bị đứng hình: loại khỏi bằng chứng. Không coi thao tác API/CUA thành video thành công khi frame không thay đổi.

### Commands và khả năng chạy lại

Các nhóm lệnh đã chạy gồm `npm test -- --json --outputFile=...`, `npm run build`, `npm run lint` ở BE; `npm test`, `npm run typecheck`, `npm run lint`, `npm run build -- --webpack` ở FE. Trước mỗi process PowerShell đã dùng `manual-runtime/Use-ProjectStorage.ps1`; FE qualification đặt `VINTERN_QUALIFICATION=1`. Test không gọi paid provider.

Harness được lưu trong `scripts/qualify-*.cjs`. Các biến `AI_QUALIFICATION_DATABASE`, `AI_QUALIFICATION_OUTPUT`, levels/time/RAM/disk controls phải chỉ tới synthetic DB và output mới. SQL/E2E harness dùng `LOCAL_AI_E2E_OPERATOR_INSTANCE`, `LOCAL_AI_E2E_OUTPUT`, `LOCAL_AI_E2E_SUITE_KIND` và optional `LOCAL_AI_E2E_FILES`; native Windows integrated operator tạo DB riêng. Đọc guards trước khi chạy; không thay prefix để chĩa vào primary. CV harness từ chối DB đã có applications: tạo fixture mới, không xóa 512 hồ sơ để rerun.

### Chưa thể nghiệm thu

Ollama inference thật, vision/OCR quality, tokens/s, GPU/VRAM limits/model concurrency là **BLOCKED BY HARDWARE**. Deploy services thực, reboot, public HTTPS, full/off-host restore, sustained mixed load và model semantic/fairness evaluation là **READY FOR PRODUCTION VALIDATION**. Video cũ đã **VERIFIED LIMITED SCOPE** qua 13 frame samples: có pause/resume và probe mock, completed count22→23; Run/Job IDs tồn tại trong SQL synthetic. Video 88,08 giây: .runtime/production-readiness-20261203/ui-proof/V-INTERN-mock-SQL-operations-real-clicks.mp4; SHA256 48f2f3687656f79be40adeada92a2e6bd511cd13a8d133c1ce88f5bf5d5e6544. Đây là UI trước chỉnh sửa cuối, không bao phủ toàn bộ terminal tests. Video UI cấu hình cuối còn **BLOCKED BY MANUAL BROWSER STEP**: cần mở lại Brave thu nhỏ; bản ghi đứng hình đã loại. Chi tiết VIDEO_EVIDENCE_REVIEW.json cùng thư mục.

Không có test failure cuối chưa xử lý trong các bộ đã nêu. Điều này không biến các mục chưa chạy thành PASS và không đồng nghĩa production-ready.

### Kiểm tra artifact và dữ liệu

Kiểm tra cuối primary:4 users,55 migrations,12 project templates,185 interview questions; MDF/LDF ở project E. Không reset hoặc migration primary. Trích dẫn source đã kiểm tra file/line bounds, code fences và liên kết tương đối; không có lỗi trong report-validation.json. Mermaid đã rà cấu trúc nhưng chưa render bằng engine. Secret scan135 file thay đổi/untracked không phát hiện key pattern chưa xử lý;3 URL có credential là fixture loopback hoặc reserved .example cố tình sai, được test từ chối. Đây là scan theo pattern, không bảo đảm toàn bộ repository không có secret. Dependencies/lockfiles/CI không bị thay đổi trong đợt local này.


Bổ sung operations cuối: filter/priority test đỏ rồi xanh (local-job-filters-red.log, local-job-priority-red.log, local-job-controls-green.log). FE test mới2cases xanh trong full944. SQL/HTTP local-jobs-http-final.json đạt6cases gồm filter model/Agent/resource, pagination bounds, admin-only mutation, audit và version conflict/terminal guard. Lượt command FE đầu bị sai working directory nên không tạo log; đã chạy lại đúng thư mục và ghi fe-local-jobs-green-v2.log. Không coi command lỗi này là PASS.

---

## Quyết định, rủi ro và gate còn mở

### Quyết định đã triển khai

1. Giữ NestJS modular monolith, Next.js, SQL Server/TypeORM, LangChain/LangGraph và safe LangSmith exporter. Tái sử dụng `AiService`, Agent registry, invocation ledger và durable domain queues; không thêm Redis/Kafka/vector DB/framework mới.
2. Ollama và mock tuân thủ cùng provider contract. Mock chỉ explicit ở development/test + DB synthetic, luôn có nhãn simulation. Production không failover sang mock/cloud. Provider lỗi không làm chết các chức năng không cần AI.
3. SQL admission lưu receipt/lease/fencing và capacity toàn DB; domain queues/checkpoints giữ business input/state. Receipt không chứa đủ payload để auto replay mọi workflow. Không làm một generic Retry có thể lặp mutation tuyển dụng/điểm/email/GitHub.
4. Ưu tiên interview có aging cho workload khác. Global/model/feature limits cấu hình được; operator phải benchmark trước tăng. SQL pool, HTTP caps và CV parser/worker là per-process, khác admission global.
5. Context/tokens/attempts/estimated credits giữ chung root budget; selected model được bind trước quote. Unknown provider outcome không tự refund/release; có explicit audited operator reconciliation sau khi xác minh đã dừng.
6. Endpoint/mapping có validation, deployment allowlist, quyền admin/settings.update, version CAS và audit. Lưu policy chờ restart, không giả thay route đang chạy. Production templates enforce rate card fail-closed.
7. Windows native services là hướng ưu tiên để API/web/Ollama không phụ thuộc desktop login; WSL/Docker giữ grading isolation. Generator/script đã có, chưa cài service/reboot trên máy development.
8. Chất lượng CV, interview, code và fairness cần human-reviewed datasets. Giữ business rules và luồng tuyển dụng tự động hiện tại; không thêm human approval bắt buộc vào tuyển dụng trong đợt này. Instructors vẫn giữ bước đánh giá điểm theo domain hiện hành.

### Risk register

| ID / ưu tiên | Rủi ro và bằng chứng | Hành động / acceptance | Trạng thái |
|---|---|---|---|
| PR-01 / P1 gate | Chưa có hardware/model thật; mock không chứng minh schema adherence/vision/speed | Chạy connectivity + bounded inference + golden dataset + cold/warm/mixed benchmark, chọn limits có headroom | BLOCKED BY HARDWARE |
| PR-02 / P1 gate | Chưa diễn tập service install/reboot/HTTPS/firewall trên Windows Server | Dùng generated WinSW config + qualified FE/BE pair; reboot không desktop login, cert/TLS/private ports/health kiểm chứng | READY FOR PRODUCTION VALIDATION |
| PR-03 / P1 | Một host là SPOF; backup mới ở cùng volume; physical DBCC không đủ full DR | Encrypted off-host SQL + uploads + secrets backup, full DBCC, timed restore, business RPO/RTO/retention và rollback rehearsal | Chưa nghiệm thu DR |
| PR-04 / P1 | Full CV 1.000/10.000 và mixed workload chưa đạt/chưa đo | Bounded arrival ladder; không tăng parallelism mù; đo SQL/HTTP/parser/queue/model riêng. CV 1.000 SAFE_STOP giữ nguyên | READY FOR PRODUCTION VALIDATION |
| PR-05 / P2 | Production npm audit BE có 3 moderate (TypeORM/glob/minimatch); FE 0 | Triage dependency path, isolated compatible fix và full migration/regression. Không áp major TypeORM để làm audit xanh vội | OPEN technical debt; không chứng minh khai thác public |
| PR-06 / P2 | Admin đã có inference filters/paging/queued-priority edit; worker lifecycle và domain-wide history/replay chưa tập trung; bounded projection không phải toàn bộ queue | Chỉ thêm action theo owner-domain contract, idempotency, permissions/audit; filters/pagination phải phản ánh nguồn thật | PARTIAL implementation; không coi đã đáp ứng mọi mục operations |
| PR-07 / P2 | Online users, disk/network/GPU toàn máy, DB active connections chưa có telemetry nguồn tin cậy | Thêm exporter/metric theo hạ tầng thực, retention/alert limits; UI hiện Unknown/Chưa đo, không số 0 giả | Chưa triển khai đầy đủ |
| PR-08 / P2 | Video cũ pause/resume/probe đã kiểm tra, UI cấu hình cuối còn preview đứng hình | Mở Brave đang thu nhỏ, login synthetic ngoài vùng quay, quay clicks và kiểm tra decoded frames/hash; giữ credentials private | PARTIAL VERIFIED; final video BLOCKED BY MANUAL BROWSER STEP |
| PR-09 / P2 | Endpoint remote HTTP có risk nếu mạng/DNS bị chiếm; allowlist không thay TLS | Private exact origin + TLS/reverse proxy/VPN/network ACL; không public Ollama; Docker service name chỉ opt-in private HTTP | Contract verified; network deployment chưa verify |
| PR-10 / P2 | Admin model-map mới có thể thiếu rate card/capability/semantic qualification | Update rate keys cho actual tags, check metadata, restart, bounded probe rồi business dataset; fail closed giữ nguyên | Workflow đã document; server qualification chưa có |
| PR-11 / P2 | CV visual path phụ thuộc renderer binary và vision model server | Pin/verify renderer, private temp/ACL, adversarial PDFs + visual golden set; không text-only thay rubric | MOCK VERIFIED adapter, real quality chưa verify |
| PR-12 / P3 | Lint 16 BE/51 FE warnings hiện có | Dọn theo change riêng, không disable rule để che; gate hiện tại 0 errors | OPEN maintenance |

P0 chưa có bằng chứng trong phạm vi thay đổi đã kiểm chứng; không tuyên bố repository không còn lỗ hổng. Rủi ro chưa kiểm chứng không phải bug đã khai thác. `READY FOR PRODUCTION VALIDATION` cũng không có nghĩa mọi yêu cầu operation rộng đã implement; PR-06/07 ghi rõ phần thiếu implementation.

### Kế hoạch tiếp nối có gate

| Phase | Việc và rollback | Điều kiện hoàn thành |
|---|---|---|
| Development foundation | Provider, strict mock, SQL admission, CV waiting, admin config/monitoring, parser limits; rollback về provider/release cũ, giữ additive tables | Unit/build/SQL-E2E contracts xanh; no primary mutation; đã có bằng chứng trong 06 |
| Operations completion | Domain-specific retry/cancel/history, metric sources/alerts nếu nhu cầu được xác nhận; rollback UI/action flag, giữ audit | Không generic replay; authorization/idempotency tests + real measurements; PR-06/07 còn mở |
| Real server qualification | Cài runtime/renderer/Ollama/models có license; configure endpoint/map/budget; bounded workload ladder, quality/fairness | Chưa được gọi là PASS trước actual outputs/metrics; rollback config/release pair |
| Reliability and release | Services/HTTPS/private network, full backup/off-host restore, reboot, soak/mixed load, signed grader regression, video thực | Qualified pair FE/BE, measured RPO/RTO, operator incident procedure, không security blocker |

Giữ primary và system catalogs, không reset tài khoản để tạo fixture. Migrations56/57 chỉ chạy synthetic ở đợt này. Không commit/push/merge/deploy hay thay `.env` chính. Source và tài liệu còn local dirty, cần review/CI release-pair trước phát hành.

### Source và giới hạn external verification

Source pointers ở 05 và machine-readable context. Contract Ollama dựa vào adapter/tests và API references, không có Ollama installation/runtime trên máy hiện tại. Lượt mở lại tài liệu official cuối gặp network response decoding error; không dùng lỗi network làm bằng chứng API đã đổi hay runtime hỗ trợ. Dependency advisory là snapshot npm audit thực tế, không khẳng định version/package tương lai sẽ tự khắc phục.

## Source excerpts cho reviewer độc lập

Logic dưới đây là static evidence, không chứa secret hay dữ liệu ứng viên. Kiểm chứng runtime nằm ở phần testing.

### mappedProvider

V-INTERN-BE/src/ai/providers/ollama.provider.ts:62-86

```typescript
  forRequest(task:string,root?:{agentId?:string|null;featureId?:string|null}):AiProvider{
    const model=this.modelFor(task,root);
    return {name:this.name,model,generateStructured:<T>(request:AiStructuredRequest<T>,signal?:AbortSignal)=>this.generateSelected(request,model,signal)};
  }
  generateStructured<T>(request: AiStructuredRequest<T>, signal?: AbortSignal): Promise<AiStructuredResult<T>> {
    return this.generateSelected(request,this.modelFor(request.task,request.execution?.root),signal);
  }
  private async generateSelected<T>(request:AiStructuredRequest<T>,selected:string,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
    const root=request.execution?.root;
    if(this.admission){
      return this.admission.run({requestId:root?.requestId ?? null,actorId:root?.actorId ?? null,aiRunId:request.invocationRunId,resourceId:root?.resourceId,resourceType:root?.resourceType,agentId:root?.agentId,feature:root?.featureId ?? request.task,model:selected,priority:/interview/.test(root?.featureId ?? request.task)?5:0},signal,(child,dispatch)=>this.generateOnce(request,selected,child,dispatch));
    }
    return this.generateOnce(request,selected,signal);
  }
  private async generateOnce<T>(request: AiStructuredRequest<T>, model:string,signal?: AbortSignal,dispatch?:()=>Promise<void>): Promise<AiStructuredResult<T>> {
    signal?.throwIfAborted();
    if (request.document && !this.options.pdf) throw new AiProviderError('request','Local Ollama requires a configured PDF image renderer.',{retryable:false});
    const requestedOutput = request.modelOptions?.maxOutputTokens ?? this.options.maxOutputTokens;
    if (!Number.isSafeInteger(requestedOutput) || requestedOutput < 1) throw new AiProviderError('request','Invalid Ollama output limit.');
    const output=Math.min(requestedOutput,this.options.maxOutputTokens);
    const prompt = JSON.stringify(request.input);
    // Conservative byte estimate for admission; num_ctx is the actual engine context setting.
    if (Buffer.byteLength(prompt+request.systemPrompt,'utf8') + output > this.options.contextTokens) throw new AiProviderError('request','Ollama input exceeds its configured context.');
    const capabilities=await this.inspectLocalModel(model,signal);
    if(request.document&&!capabilities.includes('vision'))throw new AiProviderError('request','This Ollama model does not support document images.');
```

### mappedBudget

V-INTERN-BE/src/ai/ai.service.ts:101-125

```typescript
      : this.provider instanceof OllamaProvider ? this.provider.forRequest(params.request.task,params.execution)
      : configured && this.provider instanceof GeminiProvider ? this.provider.withRuntimeOptions(configured.policy) : this.provider;

    const startedAt = new Date();
    // Provenance row is written through a dedicated short transaction so a
    // provider outage still leaves an honest failed-run record (spec 39).
    const run = await this.dataSource.transaction(async (em) => {
      const row = em.create(AiRun, {
        feature: params.feature,
        provider: provider.name,
        model: provider.model,
        status: 'running',
        userId: params.userId,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        promptVersion: params.promptVersion,
        startedAt,
      });
      return em.save(row);
    });
    if(params.execution&&params.execution.mode!=='off')await this.dataSource.query('UPDATE ai_runs SET executionId=@1 WHERE id=@0',[run.id,params.execution.executionId]);

    const observed: { usage?: AiTokenUsage } = {};
    const request = { ...params.request, invocationRunId:run.id, observeUsage: (usage: AiTokenUsage) => { observed.usage = usage; params.request.observeUsage?.(usage); },
      ...(params.execution && this.executions ? { execution: { mode: params.execution.mode, root: params.execution,
```

### mock

V-INTERN-BE/src/ai/providers/mock.provider.ts:7-31

```typescript
export class MockAiProvider implements AiProvider {
 readonly name='mock';readonly model='synthetic-fixtures';private calls=0;private readonly fixtures:Record<string,unknown>;
 constructor(private readonly config:ConfigService,private readonly admission?:SqlLocalAdmission){
  if(!['test','development'].includes(config.get<string>('NODE_ENV',''))||config.get('AI_MOCK_ENABLED')!=='true'||!/^VIntern_(?:Sandbox|E2E|Test|LocalAI)[A-Za-z0-9_]*$/i.test(config.get<string>('DB_NAME','')))throw Error('Mock AI requires explicit opt-in and an isolated synthetic database outside production.');
  const raw=config.get<string>('AI_MOCK_RESPONSES_JSON','{}');if(Buffer.byteLength(raw)>262144)throw Error('Mock fixtures exceed limit.');
  const parsed:unknown=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.keys(parsed).length>128)throw Error('Invalid mock fixtures.');this.fixtures=parsed as Record<string,unknown>;
 }
 onModuleDestroy(){this.admission?.shutdown();}
 onModuleInit(){this.admission?.start();}
 async generateStructured<T>(request:AiStructuredRequest<T>,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
  if(this.admission){const root=request.execution?.root;return this.admission.run({requestId:root?.requestId??null,actorId:root?.actorId??null,aiRunId:request.invocationRunId,resourceId:root?.resourceId,resourceType:root?.resourceType,agentId:root?.agentId,feature:root?.featureId??request.task,model:this.model,priority:0},signal,async(child,dispatch)=>{await dispatch();return this.generateOnce(request,child);});}
  return this.generateOnce(request,signal);
 }
 private async generateOnce<T>(request:AiStructuredRequest<T>,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
  signal?.throwIfAborted();const began=Date.now(),call=++this.calls;
  const latency=Number(this.config.get('AI_MOCK_LATENCY_MS',0));if(!Number.isSafeInteger(latency)||latency<0||latency>10000)throw Error('Invalid mock latency.');await delay(latency,undefined,{signal});
  const failures=Number(this.config.get('AI_MOCK_FAILURES_BEFORE_SUCCESS',0));if(!Number.isSafeInteger(failures)||failures<0||failures>10000)throw Error('Invalid mock failure count.');
  if(call<=failures)throw new AiProviderError('server','Synthetic AI failure.',{status:503,retryable:true});
  if(!['normal','timeout'].includes(this.config.get<string>('AI_MOCK_SCENARIO','normal')))throw Error('Invalid mock scenario.');
  if(this.config.get('AI_MOCK_SCENARIO')==='timeout')throw new AiProviderTimeoutError(latency);
  const root=request.execution?.root;
  const key=[root?.agentId?`${root.agentId}:${request.task}`:null,root?.featureId?`${root.featureId}:${request.task}`:null,request.task].find(key=>key!==null&&Object.hasOwn(this.fixtures,key));
  if(!key)throw new AiProviderError('request','No synthetic fixture for this task.',{status:400,retryable:false});
  let fixture=this.fixtures[key];
  if(fixture&&typeof fixture==='object'&&!Array.isArray(fixture)&&Object.hasOwn(fixture,'$mockSequence')){
```

### admission

V-INTERN-BE/src/ai/execution/sql-local-admission.ts:10-34

```typescript
export class SqlLocalAdmission {
  private readonly stop = new AbortController();
  private recovery?:ReturnType<typeof setInterval>;private recovering=false;
  private readonly leaseMs:number;private readonly heartbeatMs:number;private readonly pollMs:number;private readonly recoveryMs:number;
  constructor(private readonly db:DataSource,private readonly config:ConfigService){
    for(const key of ['OLLAMA_GLOBAL_CONCURRENCY','OLLAMA_MODEL_CONCURRENCY','OLLAMA_FEATURE_CONCURRENCY'])this.number(key,64);
    this.number('OLLAMA_QUEUE_LIMIT',10000);this.number('OLLAMA_ADMISSION_TIMEOUT_MS',600000);
    const timing=(key:string,fallback:number,min:number,max:number)=>{const n=Number(config.get(key,fallback));if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`Invalid ${key}`);return n;};
    this.leaseMs=timing('OLLAMA_LEASE_MS',15000,5000,120000);this.heartbeatMs=timing('OLLAMA_HEARTBEAT_MS',3000,500,30000);this.pollMs=timing('OLLAMA_QUEUE_POLL_MS',200,100,5000);this.recoveryMs=timing('OLLAMA_RECOVERY_INTERVAL_MS',5000,1000,60000);
    if(this.heartbeatMs*3>this.leaseMs)throw Error('OLLAMA_HEARTBEAT_MS must be at most one third of OLLAMA_LEASE_MS');
  }
  start(){if(this.recovery)return;this.recovery=setInterval(()=>{if(this.recovering)return;this.recovering=true;void this.recover().catch(()=>undefined).finally(()=>{this.recovering=false;});},this.recoveryMs);this.recovery.unref();}
  recover(){return this.locked(async()=>undefined);}
  shutdown(){if(this.recovery)clearInterval(this.recovery);this.stop.abort(new AiRunInterruptedError());}
  private number(key:string,max:number){const n=Number(this.config.get(key));if(!Number.isSafeInteger(n)||n<1||n>max)throw Error(`Explicit calibrated ${key} is required.`);return n;}
  private async locked<T>(work:(em:EntityManager,c:Control)=>Promise<T>,sweep=true):Promise<T>{
    return this.db.transaction(async em=>{
      const [control]:Control[]=await em.query('SELECT * FROM ai_local_control WITH(UPDLOCK,HOLDLOCK) WHERE id=1');
      if(!control)throw Error('Local AI admission migration is required.');
      if(!control.initialized){
        const values=[this.number('OLLAMA_GLOBAL_CONCURRENCY',64),this.number('OLLAMA_MODEL_CONCURRENCY',64),this.number('OLLAMA_FEATURE_CONCURRENCY',64),this.number('OLLAMA_QUEUE_LIMIT',10000)];
        await em.query('UPDATE ai_local_control SET globalLimit=@0,modelLimit=@1,featureLimit=@2,queueLimit=@3,initialized=1 WHERE id=1',values);
        [control.globalLimit,control.modelLimit,control.featureLimit,control.queueLimit]=values;
      }
      // Enqueue only admits metadata. Recovery runs on claims and the bounded background sweep,
```

### cvWait

V-INTERN-BE/src/applications/application-workflow.service.ts:101-125

```typescript
  async tick() {
    if (this.running>=this.parallelism()) return 0;
    this.running++;
    const lease = randomUUID();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      this.availability ??= new OllamaAvailability(this.config);
      if(!await this.availability.available(false,['cv-analyst','cv-analysis','role-matcher','cv-role-match','interview-coordinator','interview-coordination'])){
        await this.db.query("UPDATE TOP(100) cv_applications SET lastCode='WAITING_FOR_AI' WHERE status='queued' AND verifiedAt IS NOT NULL AND (lastCode IS NULL OR lastCode<>'WAITING_FOR_AI')");
        return 0;
      }
      const [app]: ClaimedApplication[] = await this.db.query(
        `;WITH due AS(
          SELECT TOP(1) * FROM cv_applications WITH(UPDLOCK,ROWLOCK)
          WHERE verifiedAt IS NOT NULL
          AND (status='queued' OR status='analyzing' AND (leaseUntil IS NULL OR leaseUntil<=SYSUTCDATETIME()))
          ORDER BY CASE WHEN lastCode='WAITING_FOR_AI' THEN 1 ELSE 0 END,
            CASE WHEN lastCode='WAITING_FOR_AI' THEN updatedAt ELSE createdAt END,id
        )
        UPDATE due SET status='analyzing',lastCode=NULL,leaseToken=@0,leaseUntil=DATEADD(second,90,SYSUTCDATETIME()),
          workerAttempts=CASE WHEN workerAttempts<@1 THEN workerAttempts+1 ELSE workerAttempts END,
          processingAttempt=processingAttempt+1,updatedAt=SYSUTCDATETIME()
        OUTPUT inserted.*,deleted.workerAttempts AS priorWorkerAttempts,deleted.leaseToken AS priorLeaseToken`,
        [lease, maxWorkerAttempts],
      );
```

### simulationHeader

V-INTERN-BE/src/common/ai-simulation.interceptor.ts:6-12

```typescript
export class AiSimulationInterceptor implements NestInterceptor {
 constructor(private readonly config:ConfigService){}
 intercept(context:ExecutionContext,next:CallHandler){
  if(context.getType()==='http'&&this.config.get('AI_PROVIDER')==='mock')context.switchToHttp().getResponse<Response>().setHeader('X-VIntern-AI-Simulation','true');
  return next.handle();
 }
}
```


## Giao nhận và bước tiếp theo

Thay đổi ở local working tree. Không commit/push/merge, không cài services, không migration/reset primary. Primary SQL files đã kiểm tra nằm trong project; giữ nguyên accounts/catalogs. Không dùng qualification fixtures thay dữ liệu thật.

Khi có server: qualified FE/BE pair → private config/ACL → backup/verify và additive migrations → Ollama/model/renderer trên server → metadata/capability check → rate card/enforce budget → controlled probe → business/golden tests → bounded concurrency ladder → crash/cancel/restore/reboot/HTTPS/soak → quyết định go-live bằng bằng chứng. Không cần sửa từng Agent để đổi endpoint/model; model/capability không đáp ứng thì qualification fail rõ ràng.

Video UI cấu hình cuối còn cần bước thủ công: mở lại Brave đang thu nhỏ và trả quyền browser. Video cũ được review ở VIDEO_EVIDENCE_REVIEW.json chỉ chứng minh pause/resume/probe mock trên UI trước. Sau đó quay actual visible clicks, kiểm tra decoded frames/hash, lưu private dưới project. Không thay bằng slideshow, screenshot ghép hay video đứng hình.
