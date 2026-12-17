# Development now, production AI later

Ngày cập nhật: 04/12/2026. Đây là phần triển khai bổ sung cho audit và upgrade plan hiện có. Không đổi quyết định tuyển dụng, scoring, RBAC hoặc quyền ghi dữ liệu của backend.

## Ba chế độ

| Chế độ | Cấu hình | Hành vi |
|---|---|---|
| Development không AI | `AI_PROVIDER=ollama`, chưa có endpoint/model khả dụng | Backend/SQL/FE vẫn khởi động. Không tự cài Ollama hoặc tải model. Inference trả lỗi có kiểm soát; CV đủ điều kiện được giữ chờ. |
| Development synthetic | `NODE_ENV=development`, `AI_PROVIDER=mock`, `AI_MOCK_ENABLED=true`, DB có tên `VIntern_LocalAI_*`/`VIntern_E2E_*`/`VIntern_Test*`/`VIntern_Sandbox*` | Fixture bắt buộc theo task, cùng interface và validator nghiệp vụ. UI có nhãn AI MÔ PHỎNG. Không cho mock dùng DB chính hoặc NODE_ENV production. |
| Production / remote AI | `AI_PROVIDER=ollama`, `AI_LOCAL_ONLY=true`, `AI_MOCK_ENABLED=false` | Chỉ Ollama local/private đã khai báo; không fallback mock hoặc cloud. Không tự pull model. Thiếu runtime không làm mất liveness/non-AI functions. |

Template: `V-INTERN-BE/deploy/development-ai.env.example`, `deploy/local-ai.env.example`. Chúng là profile bổ sung, không thay thế DB/JWT/storage/SMTP/GitHub config cần thiết. Các giới hạn mẫu là cấu hình ban đầu để qualification, không phải sức chứa đã benchmark.

## Endpoint và mạng

`OLLAMA_BASE_URL` phải là origin, không chứa credential, path, query hoặc hash. Remote cần exact origin trong JSON `OLLAMA_ALLOWED_ORIGINS`. HTTPS được ưu tiên. HTTP private IPv4, service DNS một nhãn trong private Docker network, hoặc `host.docker.internal` chỉ chấp nhận khi bật explicit `OLLAMA_ALLOW_PRIVATE_HTTP=true`; HTTP public bị từ chối. Không mở cổng Ollama trực tiếp cho sinh viên hoặc Internet. HTTPS relay phải có authentication/mTLS hoặc firewall private phù hợp; không đặt token trong URL.

| Backend ở đâu | Ollama ở đâu | Cách nối |
|---|---|---|
| Native Windows | cùng Windows | loopback + port operator chọn |
| Docker container | cùng Docker network | service DNS + allowlist; không dùng localhost để gọi host khác |
| Docker Desktop | Windows host | `host.docker.internal` khi mạng thực tế cho phép; Ollama chỉ bind interface private cần thiết và firewall giới hạn container/subnet |
| WSL2 | Windows host / máy khác | dùng địa chỉ host/private thực sự kiểm chứng; NAT và mirrored networking khác nhau, không mặc định localhost xuyên qua mọi mode |
| Windows dev | server AI riêng | private HTTPS origin, exact allowlist và ACL/firewall. Agent không đổi source. |

Nghiêm cấm mở `0.0.0.0:11434` ra public để giải quyết nhanh vấn đề kết nối. Script native service mặc định yêu cầu loopback; remote/network service cần thiết kế private binding và firewall riêng trước qualification.

## Model và tài liệu PDF

`OLLAMA_MODEL_MAP_JSON` ánh xạ agentId, featureId hoặc task vào model; nhiều khóa dùng chung một model được hỗ trợ. Danh sách khóa hiện tại được API quản trị trả về. Thứ tự ưu tiên: agentId → featureId → task → default. `/api/show` được kiểm tra trước khi gửi prompt: phải có `completion`, không phải remote alias. CV chấm bố cục cần thêm `vision` và bộ chuyển PDF.

PDF được rasterize bằng executable `pdftoppm` do operator cài dưới project, cấu hình `OLLAMA_PDF_RENDERER`, `PROJECT_STORAGE_ROOT` và các giới hạn trang/kích thước/thời gian. Temp nằm trong `.runtime/ai-pdf` dưới storage root. Không tự tải tool. Child process không nhận secrets; argument array không shell; ảnh/temp được giới hạn và dọn theo danh sách file xác định. Rasterizer phải chạy bằng service account quyền thấp, được cập nhật và qualification với PDF synthetic trước khi nhận PDF thật.

Không được âm thầm bỏ rubric bố cục hoặc chấm bố cục từ text-only để lách việc thiếu model vision. Đợt tuyển không dùng policy chấm bố cục không bị chặn chỉ vì thiếu renderer. Kết quả contract mock không chứng minh chất lượng OCR, bố cục hoặc fairness của model thật.

## Admin

Mở Quản trị → Vận hành & Cấu hình → Cấu hình:

1. Xem provider thực tế, nhãn mô phỏng, RAM/API metrics, model tags/loaded models. GPU/VRAM và online users chưa có nguồn đo trả **Chưa đo**.
2. Tạm dừng/tiếp tục nhận inference; xem và hủy lượt chờ/đang chạy. Giảm concurrency không giết lượt đang chạy.
3. Thay global/model/workload/queue limits: version CAS, quyền admin + `settings.update`, audit SQL. Đây là per-database global admission, khác per-process HTTP/SQL pool limits.
4. Cấu hình endpoint/default model/model map/context/output/timeout/retries. Lưu dùng cho lần restart kế tiếp; UI phân biệt active version và stored version. Provider selection vẫn do deployment env quyết định.
5. Kiểm tra model mặc định chỉ gọi metadata `/api/show`, không inference/pull/load. Kiểm tra AI có kiểm soát gọi JSON `{ok:true}` qua AiService/admission; giới hạn 2 lần/phút. Probe không đánh giá chất lượng nghiệp vụ.
6. Reservation chưa rõ inference đã dừng được giữ lại. Chỉ giải phóng sau khi xác minh worker/provider thực sự dừng, tick xác nhận và lưu audit. Không tự refund/replay unknown outcome.

API `/admin/ai-operations/jobs` chiếu các nguồn CV/Agent/code-review/mail hiện có, tối đa 25/source và 50 tổng sau lọc. Không phải tổng số job toàn hệ thống, không lộ payload/CV/source code/mail recipients. Nguồn truy vấn thất bại báo unavailable thay vì số 0 giả. Inference receipts không thay thế durable domain jobs.

## Khi AI offline

CV đã verify giữ trạng thái queue với `lastCode=WAITING_FOR_AI`; UI candidate hiển thị chờ AI. Worker không tiêu tốn attempt chỉ vì model/renderer bắt buộc chưa sẵn sàng. Các job chờ được xét lại theo worker tick; không reset tài khoản hay mất upload. Các tác vụ realtime vẫn báo lỗi có kiểm soát và người dùng thử lại; không giả một câu hỏi/điểm số thành kết quả thật.

Mentor/interview/code-review không được tự replay business mutations chỉ từ inference receipt. Context/authorization/lease phải được kiểm tra ở domain boundary. Review dang dở có chính sách retry theo submission và SHA, không tự kết luận điểm chính thức. Phần phục hồi mỗi workflow tiếp tục dùng contract hiện có và được kiểm tra trong bộ E2E.

## Kiểm tra bằng CLI

`node V-INTERN-BE/scripts/check-local-ai.cjs` dùng `VINTERN_API_BASE_URL`, `VINTERN_OPERATOR_TOKEN` trong process environment và `VINTERN_CHECK_OUTPUT` dưới project. Không ghi token vào command line hoặc log. Chỉ thêm `--inference` khi đã chốt phạm vi probe. Read-only check offline không được coi là inference VERIFIED.

Script qualification chỉ dùng DB synthetic explicit. Bản migration 56/57 phải chạy trên staging trước; chưa áp dụng vào primary trong đợt development này.

## Fixture cho development

Mock dùng fixture explicit theo task; có thể ghi đè bằng khóa `agentId:task` hoặc `featureId:task`. Fixture `{"$mockSequence":[response0,response1]}` chọn theo số observation do backend chuẩn bị, tách biệt các execution đồng thời; hết sequence báo lỗi, không tự bịa kết quả. Payload vẫn đi qua validator nghiệp vụ và luôn có `simulated:true`. HTTP response trong mode mock được đánh dấu `X-VIntern-AI-Simulation: true`. Profile development chỉ có connectivity fixture; dataset cho nghiệp vụ phải được chuẩn bị theo schema và tài nguyên synthetic của từng luồng.

Template production đặt ledger ở enforce với rate card rỗng để fail closed. Điền đầy đủ credits/rates cho actual model tags, chạy probe và workload qualification trước khi bật `APPLICATION_WORKER_ENABLED=true`. Lưu model map trong admin không tự tạo rate card mới hoặc cấp thêm ngân sách.

CV parser có các biến `CV_PARSER_MAX_CONCURRENT`, `CV_PARSER_HEAP_MB`, `CV_PARSER_TIMEOUT_MS`, `CV_PARSER_MAX_OUTPUT_BYTES`; defaults giữ hành vi2 parser/128MB/20s/512000bytes. Đây là per-process limits, cần nhân theo replica và kiểm chứng bộ nhớ thật.

Admin cũng có `/admin/ai-operations/local/jobs`: lọc theo Job/request/user/resource UUID, model, Agent, workload, status; 30 receipts/trang, offset tối đa10.000. Live offset window có thể dịch khi có arrivals mới, không bảo đảm snapshot toàn bộ lịch sử. Không trả prompts/input/output private. Đổi ưu tiên0..10 chỉ cho job QUEUED còn deadline, giữ SQL control lock/version CAS và audit. UI không dùng nút Retry generic để replay nghiệp vụ từ inference receipt.
