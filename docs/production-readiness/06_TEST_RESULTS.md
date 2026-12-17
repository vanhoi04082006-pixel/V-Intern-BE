# Kết quả qualification

Đợt triển khai bắt đầu 03/12/2026. Chỉ dùng SQL fixture/synthetic cho qualification; primary không được reset, migration hoặc chuyển provider. Timestamp UTC trong từng artifact là nguồn thời gian của lần chạy. Source dirty không phải một release đã commit/deploy.

## Kết quả cuối theo phạm vi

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

## Load measurements

| Phạm vi | Mức | Kết quả | Ý nghĩa |
|---|---|---|---|
| SQL queued metadata, batch 4 | 20 / 100 / 1.000 / 10.000 | đủ từng mức; 0,172 / 0,439 / 3,289 / **61,492 giây** | VERIFIED persistence/admission metadata; không CV/HTTP/inference |
| Mock structured provider + SQL admission | 20 / 100 | 20 completed/3,075 giây; 100 completed/14,109 giây | MOCK VERIFIED, max 2 callers/global 1; không model capacity |
| Real service-level PDF intake, 2 callers | 20 / 100 | 20 accepted/3,401 giây; 100 accepted/15,947 giây | VERIFIED parser/storage/application/outbox; chưa HTTP/verify/AI/email delivery |
| Cùng CV intake | 1.000 | **392/1.000**, dừng ở 60,289 giây; tổng 512 retained synthetic applications | SAFE_STOP_TIME_BUDGET; không PASS mức 1.000 |
| CV 10.000, interview 1.000, mixed/realtime, login/dashboard/submission 10.000 | chưa chạy đủ | NOT VERIFIED | Không suy từ queue metadata hoặc mock ra số người dùng |

Artifact: `sql-metadata-load-enqueue-optimized.json`, `mock-provider-load.json`, `cv-intake-load.json`. P50/P95/P99 ghi ở các artifact có đo. Không bịa percentile khi harness không thu thập. Các giới hạn time/RAM/disk và số callers là cấu hình kiểm thử, không phải SLO production đã chốt.

## Lỗi đã gặp và xử lý

- Các lượt E2E đầu dùng chung fixture hoặc sai migration prefix; thay bằng harness fresh database per suite, giữ DB/log thất bại. Suite migration tự quản schema, không premigrate. Bộ cuối 46+22 xanh.
- Assertion runner cũ `not_probed` không đúng contract mới; kiểm tra `not_configured` và `gradeVerified=false` khi test không có runner config. Test child loại credentials/live integrations; không probe/chấm bài thật.
- Telemetry fixture thiếu explicit endpoint/sample=1; cấu hình fake sink rõ ràng để thực sự có event, giữ assertions.
- FE feedback test cũ bị ảnh hưởng vì panel độc lập mới gọi API; mock đúng child panels, giữ feedback assertions. Bộ 942 xanh.
- Sai model quote phát hiện bằng test đỏ; binding được đóng trước log, attempt reservation và dispatch, dùng cùng model trong retry. Test freeze model tránh mutable execution metadata đổi route giữa chừng.
- Cancel sau operation hoàn tất và invalid schema không còn giữ capacity vô cớ; cancel/stale result vẫn không commit. Dispatch không rõ kết quả vẫn giữ hold.
- SQL metadata 10.000 trước tối ưu từng SAFE_STOP ở 60s, rồi 9.300/10.000 ở 180s. Tối ưu enqueue giữ serialized cap nhưng chuyển recovery UPDATE sang claim/background sweep; lần cuối 10.000 đủ ở 61,492 giây. Giữ nguyên log cũ.
- Full DBCC có lần đợi memory grant trên máy 8GB. Không sửa shared SQL memory hay cấp app sysadmin; final restore được công bố ở mức physical check.
- Video ghi Codex preview bị đứng hình: loại khỏi bằng chứng. Không coi thao tác API/CUA thành video thành công khi frame không thay đổi.

## Commands và khả năng chạy lại

Các nhóm lệnh đã chạy gồm `npm test -- --json --outputFile=...`, `npm run build`, `npm run lint` ở BE; `npm test`, `npm run typecheck`, `npm run lint`, `npm run build -- --webpack` ở FE. Trước mỗi process PowerShell đã dùng `manual-runtime/Use-ProjectStorage.ps1`; FE qualification đặt `VINTERN_QUALIFICATION=1`. Test không gọi paid provider.

Harness được lưu trong `scripts/qualify-*.cjs`. Các biến `AI_QUALIFICATION_DATABASE`, `AI_QUALIFICATION_OUTPUT`, levels/time/RAM/disk controls phải chỉ tới synthetic DB và output mới. SQL/E2E harness dùng `LOCAL_AI_E2E_OPERATOR_INSTANCE`, `LOCAL_AI_E2E_OUTPUT`, `LOCAL_AI_E2E_SUITE_KIND` và optional `LOCAL_AI_E2E_FILES`; native Windows integrated operator tạo DB riêng. Đọc guards trước khi chạy; không thay prefix để chĩa vào primary. CV harness từ chối DB đã có applications: tạo fixture mới, không xóa 512 hồ sơ để rerun.

## Chưa thể nghiệm thu

Ollama inference thật, vision/OCR quality, tokens/s, GPU/VRAM limits/model concurrency là **BLOCKED BY HARDWARE**. Deploy services thực, reboot, public HTTPS, full/off-host restore, sustained mixed load và model semantic/fairness evaluation là **READY FOR PRODUCTION VALIDATION**. Video cũ đã **VERIFIED LIMITED SCOPE** qua 13 frame samples: có pause/resume và probe mock, completed count22→23; Run/Job IDs tồn tại trong SQL synthetic. Video 88,08 giây: .runtime/production-readiness-20261203/ui-proof/V-INTERN-mock-SQL-operations-real-clicks.mp4; SHA256 48f2f3687656f79be40adeada92a2e6bd511cd13a8d133c1ce88f5bf5d5e6544. Đây là UI trước chỉnh sửa cuối, không bao phủ toàn bộ terminal tests. Video UI cấu hình cuối còn **BLOCKED BY MANUAL BROWSER STEP**: cần mở lại Brave thu nhỏ; bản ghi đứng hình đã loại. Chi tiết VIDEO_EVIDENCE_REVIEW.json cùng thư mục.

Không có test failure cuối chưa xử lý trong các bộ đã nêu. Điều này không biến các mục chưa chạy thành PASS và không đồng nghĩa production-ready.

## Kiểm tra artifact và dữ liệu

Kiểm tra cuối primary:4 users,55 migrations,12 project templates,185 interview questions; MDF/LDF ở project E. Không reset hoặc migration primary. Trích dẫn source đã kiểm tra file/line bounds, code fences và liên kết tương đối; không có lỗi trong report-validation.json. Mermaid đã rà cấu trúc nhưng chưa render bằng engine. Secret scan135 file thay đổi/untracked không phát hiện key pattern chưa xử lý;3 URL có credential là fixture loopback hoặc reserved .example cố tình sai, được test từ chối. Đây là scan theo pattern, không bảo đảm toàn bộ repository không có secret. Dependencies/lockfiles/CI không bị thay đổi trong đợt local này.


Bổ sung operations cuối: filter/priority test đỏ rồi xanh (local-job-filters-red.log, local-job-priority-red.log, local-job-controls-green.log). FE test mới2cases xanh trong full944. SQL/HTTP local-jobs-http-final.json đạt6cases gồm filter model/Agent/resource, pagination bounds, admin-only mutation, audit và version conflict/terminal guard. Lượt command FE đầu bị sai working directory nên không tạo log; đã chạy lại đúng thư mục và ghi fe-local-jobs-green-v2.log. Không coi command lỗi này là PASS.
