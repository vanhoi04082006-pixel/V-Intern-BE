# Quyết định, rủi ro và gate còn mở

## Quyết định đã triển khai

1. Giữ NestJS modular monolith, Next.js, SQL Server/TypeORM, LangChain/LangGraph và safe LangSmith exporter. Tái sử dụng `AiService`, Agent registry, invocation ledger và durable domain queues; không thêm Redis/Kafka/vector DB/framework mới.
2. Ollama và mock tuân thủ cùng provider contract. Mock chỉ explicit ở development/test + DB synthetic, luôn có nhãn simulation. Production không failover sang mock/cloud. Provider lỗi không làm chết các chức năng không cần AI.
3. SQL admission lưu receipt/lease/fencing và capacity toàn DB; domain queues/checkpoints giữ business input/state. Receipt không chứa đủ payload để auto replay mọi workflow. Không làm một generic Retry có thể lặp mutation tuyển dụng/điểm/email/GitHub.
4. Ưu tiên interview có aging cho workload khác. Global/model/feature limits cấu hình được; operator phải benchmark trước tăng. SQL pool, HTTP caps và CV parser/worker là per-process, khác admission global.
5. Context/tokens/attempts/estimated credits giữ chung root budget; selected model được bind trước quote. Unknown provider outcome không tự refund/release; có explicit audited operator reconciliation sau khi xác minh đã dừng.
6. Endpoint/mapping có validation, deployment allowlist, quyền admin/settings.update, version CAS và audit. Lưu policy chờ restart, không giả thay route đang chạy. Production templates enforce rate card fail-closed.
7. Windows native services là hướng ưu tiên để API/web/Ollama không phụ thuộc desktop login; WSL/Docker giữ grading isolation. Generator/script đã có, chưa cài service/reboot trên máy development.
8. Chất lượng CV, interview, code và fairness cần human-reviewed datasets. Giữ business rules và luồng tuyển dụng tự động hiện tại; không thêm human approval bắt buộc vào tuyển dụng trong đợt này. Instructors vẫn giữ bước đánh giá điểm theo domain hiện hành.

## Risk register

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

## Kế hoạch tiếp nối có gate

| Phase | Việc và rollback | Điều kiện hoàn thành |
|---|---|---|
| Development foundation | Provider, strict mock, SQL admission, CV waiting, admin config/monitoring, parser limits; rollback về provider/release cũ, giữ additive tables | Unit/build/SQL-E2E contracts xanh; no primary mutation; đã có bằng chứng trong 06 |
| Operations completion | Domain-specific retry/cancel/history, metric sources/alerts nếu nhu cầu được xác nhận; rollback UI/action flag, giữ audit | Không generic replay; authorization/idempotency tests + real measurements; PR-06/07 còn mở |
| Real server qualification | Cài runtime/renderer/Ollama/models có license; configure endpoint/map/budget; bounded workload ladder, quality/fairness | Chưa được gọi là PASS trước actual outputs/metrics; rollback config/release pair |
| Reliability and release | Services/HTTPS/private network, full backup/off-host restore, reboot, soak/mixed load, signed grader regression, video thực | Qualified pair FE/BE, measured RPO/RTO, operator incident procedure, không security blocker |

Giữ primary và system catalogs, không reset tài khoản để tạo fixture. Migrations56/57 chỉ chạy synthetic ở đợt này. Không commit/push/merge/deploy hay thay `.env` chính. Source và tài liệu còn local dirty, cần review/CI release-pair trước phát hành.

## Source và giới hạn external verification

Source pointers ở 05 và machine-readable context. Contract Ollama dựa vào adapter/tests và API references, không có Ollama installation/runtime trên máy hiện tại. Lượt mở lại tài liệu official cuối gặp network response decoding error; không dùng lỗi network làm bằng chứng API đã đổi hay runtime hỗ trợ. Dependency advisory là snapshot npm audit thực tế, không khẳng định version/package tương lai sẽ tự khắc phục.
