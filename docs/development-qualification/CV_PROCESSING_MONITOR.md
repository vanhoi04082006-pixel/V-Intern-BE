# CV Processing Monitor

Priority continuation: Admin priority commands are being qualified as a revision-fenced scheduling control. A verified queued CV in an open round without a confirmed booking may receive priority -10..10. A current revision and rowversion plus command UUID are required; exact replay returns its original result and all accepted commands are audited. Priority does not alter CV scores, thresholds, bookings or already leased work. The existing selector preserves AI readiness groups, adds one aging point per five minutes of wait, then breaks ties by FIFO/ID. Replacing a CV through the domain service resets priority to zero; timeline priority is observed metadata and older entries remain unknown. SQL migration/claim/API/replay/cancel-race/replacement tests passed five cases; current-build browser qualification is recorded separately before this addition is marked verified.

Monitor được gắn vào Admin → AI/Cấu hình (`/admin/ai`), dùng SQL Server. Business job là chính `cv_applications`; không tạo queue CV thứ hai. Inference receipts có vòng đời riêng và không được dùng thay cho kết quả CV.

## Contract và quyền

- `GET /api/v1/admin/cv-processing`: `search` (CV UUID/tên/email literal), `status`, `roundId`, `from`/`to` (ISO timestamp có timezone), `page`, `pageSize` (10/25/50/100). `total` là số khớp bộ lọc, `summary` là toàn hệ thống. Tất cả bản ghi đều có thể phân trang; không cắt tại 50.
- `GET /api/v1/admin/cv-processing/:id?page=1`: metadata CV, business job reference và 5 luồng được đếm/phân trang riêng (timeline, domain events, Agent Runs, AI Runs, inference receipts), 25 dòng/luồng/trang.
- `POST .../:id/retry` và `POST .../:id/cancel`: `{requestId: UUID, version: hex rowversion}`. Client giữ cùng request ID khi gửi lại một lệnh chưa rõ kết quả. SQL giữ command/result, khóa range + row, CAS, domain mutation, history và audit trong cùng transaction. Cùng ID khác intent trả 409. Stale version trả 409, refresh trước lệnh mới.
- Mọi route yêu cầu JWT, permission `applications.manage` và role `admin` tại service. Instructor có permission quản lý hồ sơ của mình vẫn không được đọc monitor toàn hệ thống. Responses dùng `Cache-Control: no-store`.

Retry chỉ cho CV đã xác minh, `failed` hoặc `waitlisted`, đợt tuyển chưa đóng và không có booking confirmed. Checkpoint hợp lệ được tái sử dụng. Không replay email, repository, điểm hoặc quyết định tuyển dụng. Cancel chỉ áp dụng các trạng thái trước booking; booking đã xác nhận phải đi qua nghiệp vụ quản lý lịch. Hủy xử lý CV vô hiệu lease: kết quả worker cũ không được commit vào domain. Hủy business job không phải bằng chứng inference engine đã dừng; reservation inference vẫn do admission quản lý.

## Ý nghĩa dữ liệu

`booked` và `cv_rejected` là xử lý CV đã có kết quả; không phải kết luận ứng viên được tuyển. `needs_information`, `waitlisted`, `deferred`, `unverified` được thống kê riêng trong nhóm khác. Waiting for AI và retry backoff có bộ lọc riêng. Retry count đếm sự kiện retry thực sự được ghi từ khi bật monitor; worker attempts hiện tại và tổng processing attempts cũng được hiển thị.

Worker ghi claim/reclaim, bước screening/analysis/role matching/coordination/booking, backoff và lỗi terminal trong transaction, có fencing. Bổ sung CV hoặc retry mở chu kỳ thời gian mới; timeline giữ các chu kỳ cũ. Bổ sung slot và no-show cũng ghi transition. Graceful shutdown ngừng nhận job mới và drain tối đa 25 giây, giữ heartbeat cho job đang chạy; lease SQL xử lý recovery nếu process bị dừng.

Không suy diễn timestamp lịch sử. Migration chỉ tạo `initial_snapshot` cho CV cũ và để thời điểm xử lý chưa quan sát là null. UI ghi “Chưa có dữ liệu”, không hiển thị phần trăm tiến độ. Polling mỗi 10 giây khi trang visible; detail/command refresh đọc lại SQL. Agent/model là metadata lần gọi gần nhất; bước hiện tại do worker ghi, không suy diễn từ model name.

Monitor không select nội dung CV, prompt/output, token, capability/verification hashes hoặc credential. Lỗi provider hiển thị bằng mã chuẩn, không raw response body. Candidate identity chỉ gửi cho Admin có quyền. Agent resource correlation có computed columns/index và AI resource/time index; một request detail chạy tuần tự để giới hạn pool demand. Chưa có benchmark chứng minh capacity 10.000 users.

## Migrations và qualification

`1796342400000-CreateCvProcessingMonitor` thêm timestamps, rowversion, history, command ledger và list index. `1796342400100-IndexCvProcessingCorrelation` thêm persisted resource correlation/index. Không có trigger làm hỏng `OUTPUT INSERTED` của domain. Down migration từ chối xóa lịch sử/command đã sử dụng. Chưa áp dụng hai migration này vào primary trong qualification.

Automated cases: `test/cv-processing-monitor.sql-spec.ts`, `src/applications/cv-*.spec.ts`, `src/applications/application-workflow.service.spec.ts`, FE `src/components/admin/__tests__/cv-processing-monitor.test.tsx`. Browser test: `test/cv-monitor-browser.sql-spec.ts` dùng production FE build, actual interactions, isolated SQL và video mới. Kết quả thực tế và rerun được giữ trong `.runtime/cv-monitor-20261204`; đọc context/matrix để biết lần chạy cuối, không lấy việc có script làm bằng chứng PASS.

## Giới hạn còn cần qualification

Chi tiết CV có cảnh báo read-only cho điểm nằm trong 10 điểm quanh ngưỡng đã công bố, assessment chưa tính được điểm, confidence dưới 0,6 hoặc rubric đã thay phiên bản. Tín hiệu lấy từ report đúng revision và các checkpoint SQL; không có report thì điểm/ngưỡng là Unknown. Cảnh báo không đổi điểm, quyết định hoặc ngưỡng, không thay một lỗi kỹ thuật bằng kết quả loại và không xác nhận human review. Confidence do AI trả về không được trình bày như xác suất đã hiệu chuẩn. Người có quyền đối chiếu hồ sơ trong nghiệp vụ vòng tuyển dụng; công cụ review dataset có provenance riêng.

Regression đã phát hiện index monitor theo thời gian có thể tạo cycle RangeS-U/PK khi admission đồng thời với no-show. Truy vấn admission có khóa hiện dùng index theo ứng viên sẵn có, giữ thứ tự CV → profile → booking. Lỗi SQL 1205 đã rollback được trả 409 riêng, không tự replay start và không che các lỗi database khác. Đồ thị deadlock và các lần FAIL được giữ cùng đợt PASS của bảy ca concurrency có cùng invariant admission/attempt.

- Bounded workload có metric HTTP/SQL/queue; HTTP response không đồng nghĩa job completion. Những workload thiếu fixture không được tính đã qualified.
- Không kiểm chứng semantic quality, fairness hoặc OCR của model bằng Mock/protocol fixtures.
- Test HTTP protocol không thay thế TLS/private DNS/firewall/authentication và hardware verification trên Production Server.
- Traceability của toàn bộ production program vẫn bao gồm các khoảng trống ngoài CV Monitor; không suy rộng acceptance của module thành acceptance toàn dự án.
