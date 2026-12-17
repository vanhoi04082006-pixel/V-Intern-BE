# Qualification và capacity

Không cài Ollama/model hoặc chạy CPU/GPU inference trên máy development. Các phép đo hiện tại không được quy đổi thành số người dùng hoặc throughput AI thật.

## Phân loại

- **VERIFIED**: hành vi cụ thể đã chạy thật, ví dụ transaction SQL, auth/API, process crash, checksum/restore.
- **MOCK VERIFIED**: cùng contract/provider interface nhưng output inference là synthetic. Không xác nhận chất lượng model.
- **READY FOR PRODUCTION VALIDATION**: implementation/tool đã có, cần server và dữ liệu qualification đúng phạm vi.
- **BLOCKED BY HARDWARE**: GPU/VRAM/model loading/real inference/concurrency không thể đo tại máy này.
- **FAILED**: test hoặc setup thất bại, giữ log và nguyên nhân; chỉ đổi trạng thái khi có kết quả chạy lại đúng phạm vi.

`SAFE_STOP` là điều kiện dừng an toàn của benchmark, không phải PASS hay một mức sức chứa đã chứng minh.

## Các tool đã bổ sung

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

## Những bằng chứng đã có

Artifacts gốc nằm `.runtime/production-readiness-20261203`, giữ log fail và pass. `runtime-crash-offline.json` ghi actual process kill, SQL recovery, `ai_runs` failed, unknown capacity giữ lại, audited reconciliation và probe mới; mock output có nhãn rõ. `sql-recovery-v2.json` xác minh sự khác nhau giữa trước và sau provider dispatch.

Metadata load đầu tiên đạt20/100/1.000, 10.000 dừng ở budget60s. Sau index, mức10.000 đạt9.300 rồi dừng ở budget180s. Tối ưu enqueue bằng cách giữ capacity check có khóa và chuyển recovery UPDATE sang claim/background sweep đã đạt10.000/10.000 trong61.492ms ở cùng budget180s, batch4, không dispatch inference. Đây là kết quả sau migration index và thay đổi enqueue; không xóa/chỉnh artifact cũ. Nếu chạy lại với index hoặc budget khác, dùng filename mới và công khai khác biệt.

Backup synthetic16.6MB đã VERIFYONLY/CHECKSUM, SHA256, restore vào DB mới và physical DBCC. Full DBCC có ca đợi memory grant `RESOURCE_SEMAPHORE` trên máy8GB; không tăng memory SQL shared hay nới quyền app để làm xanh. Physical-only không thay thế full corruption/logical consistency qualification trên server.

Video bằng chứng phải kiểm tra frame thực sự phản ánh UI thay đổi. Đoạn ghi khung preview đứng hình bị loại khỏi bằng chứng thao tác; không ghép screenshot thành video để gọi là thao tác thật. Video và credential riêng không commit vào repository.

## Workload matrix cần chạy trên staging/server

| Luồng | Kịch bản cần phân biệt |
|---|---|
| CV | upload/verify accepted → waiting → parse/visual policy/facts/match/coordinator → persisted outcome;20/100/1.000/10.000 arrivals, không gửi email thật |
| Interview | mở nhiều phiên, first question, next question, clarify, submit/grading; thời gian chờ, cancel và phiên timeout; không gọi question count là token count |
| Code review | immutable GitHub evidence fixture + signed local runner fixture → strict review → domain authorization/current SHA → instructor workflow; nhiều submissions, duplicate triggers, worker chết |
| Mentor | concurrent same-conversation versus different conversations; order/lease/cancel; không reorder persisted messages để che lỗi |
| Planning/evaluation/recommendations | prepared context, schema, access isolation, root budget, stale context, confirmation/commit policy hiện hành |
| Non-AI | auth, dashboard, nhiệm vụ, nộp URL, GitHub metadata, notification, admin queue khi AI unavailable; external APIs fake/throttled |

Bộ E2E hiện có kiểm tra nhiều contract trên SQL thật và fake provider. Nó không tự chứng minh mọi arrival level trên bảng đã hoàn thành. Các mức full CV/mixed workload chưa đo phải giữ **READY FOR PRODUCTION VALIDATION**, không gộp với metadata queue tests.

## Cách xác định capacity

Đo arrival rate theo feature, phân bố input/output/context, thời gian inference/model load, number of models loaded và service time p50/p95/p99. Xác định backlog age/throughput/error rate, API/SQL/upload RAM, CPU, VRAM và disk IO. Số liệu phải tách cold/warm cache và workload đồng nhất/hỗn hợp.

Một mô hình ước tính là `arrival jobs/s = active users × requests/user/s × AI fraction`, `required active slots ≈ arrival jobs/s × mean service seconds`. Chỉ là công cụ planning; tail latency, burst, multi-step calls, PDF preprocessing, checkpoint SQL và GPU contention cần đo thực tế. Không đưa con số giá/model speed bịa vào phép tính.

Tăng tải từng bước, explicit duration/concurrency/resource limits. Dừng khi RAM/disk guard, timeout/error budget hoặc latency SLO đã chốt vượt ngưỡng. Không giảm test coverage/threshold để có kết quả đẹp. Soak, OOM, disk-full, reboot và power-loss chỉ diễn tập ở môi trường disposable đủ tài nguyên.

## Hardware tiers

Development: chạy FE/BE/SQL + mock, không model. Small production: một Windows host có đủ RAM/VRAM cho model đã chọn, storage IOPS và headroom được chứng minh. Medium: có thể tách private AI server trước khi thêm framework/queue mới. Large: chỉ tách database, workers, nhiều GPU/API replicas/load balancer sau khi profiling chỉ rõ bottleneck. Không thể gán số users cho từng tier khi chưa biết model/context và workload.

Một Windows host là SPOF của API, SQL, storage và GPU. Backup off-host, restore rehearsal, alerting và release rollback giảm recovery risk; chúng không tạo HA. RPO/RTO cần được nghiệp vụ chốt rồi diễn tập và đo, hiện chưa có cam kết định lượng.

## Root budget và credits

SQL inference admission giới hạn CPU/GPU slots; invocation ledger giới hạn attempts/tokens/estimated credits theo workflow. Hai cơ chế có mục đích khác nhau. Enforce ledger yêu cầu rate card cho key `ollama:<model-tag>` trong `AI_EXECUTION_RATE_CARD_JSON`; đổi/add model map phải cập nhật rate card tương ứng và restart. Có thể dùng `operator_credit` cho self-hosted compute; giá trị phải do operator xác định, không gọi chúng là invoice provider. Không tự refund unknown outcome; token estimate không phải hard context/provider billing guarantee.

CV intake thực với PDF synthetic:20 hồ sơ trong3.401ms,100 trong15.947ms,2 callers. Mức1.000 dừng an toàn sau392/1.000 trong60.289ms; tổng512 application/unverified đã lưu. Chưa chạy mức10.000 CV sau stop condition. Đây là service/parser/storage/SQL/outbox intake, không có HTTP arrival hoặc chấm AI. Script `qualify-cv-intake-load.cjs` cho phép chọn concurrency1..16, time/RAM/disk guards; không gửi mail và không verify/chấm hồ sơ.
