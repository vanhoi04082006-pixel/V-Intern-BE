> Cập nhật 26/10: D01–D03/T01–T03 được tick theo implementation và receipt G6 local/SQL; không nâng thành toàn bộ live. G5 có vòng mời lại thật mới. [Bảng nguồn và việc còn mở](final-integration-execution.md) là tiến độ hiện hành; các số kiểm thử cũ bên dưới thuộc mốc ghi nhận của từng mục.

# Theo dõi triển khai — nền tảng Agent và tuyển thực tập

## Ưu tiên mới của người dùng — 15/12/2026

Tạm gác prompt hạ tầng/production qualification. Hoàn thiện chức năng hiện có trước, theo thứ tự dưới đây; bảo toàn mọi thay đổi và bằng chứng cũ. Không chạy build chỉ để mở bản test. Không đóng OpenCode, MEmu hoặc Headroom để lấy RAM.

- [ ] BROWSE-MEET — Meeting theo camera lớn + bản hội thoại; trình duyệt đọc câu hỏi AI, nhận dạng lời nói thành text, lưu bản nháp và xác nhận qua authority cũ. Điểm/chấm vẫn từ text như trước. Đã thêm browser adapter/hook/UI/persistence và14 deterministic cases PASS; React integration/typecheck/browser mới còn phải chạy, không đánh dấu hoàn tất.
- [ ] ROLE-STUDENT — Kiểm chứng hành trình ứng viên/sinh viên: CV/lịch/meeting/text fallback, task/nộp bài/chờ AI/sửa bài/kết quả/thông báo đỏ và điểm chính thức.
- [ ] ROLE-INSTRUCTOR — Kiểm chứng quản lý nhiệm vụ/rubric, xem bằng chứng và duyệt code sau gate AI; không đưa lại override đã bỏ; kết quả/thông báo đúng dữ liệu SQL.
- [ ] ROLE-ADMIN — Kiểm chứng quản trị tài khoản/quyền, CV Monitor, job operations và audit trên dữ liệu thật; không mở quyền để làm demo.
- [ ] ROLE-REGRESSION — Kiểm thử theo tính năng và vai trò, xử lý lỗi thực tế, rồi mới mở FE/BE development để test. Tách browser speech support/permission/quality thật khỏi deterministic fixtures; không giả nhận AI quality hay full acceptance.

Chi tiết hiện tại: `docs/development-qualification/MEETING_BROWSER_SPEECH.md`. Những mục của prompt cũ bên dưới được giữ lại nhưng không còn là ưu tiên hiện hành.

## Danh sách thực thi hợp nhất — 08/12/2026

Người dùng yêu cầu lập danh sách rồi thực hiện, bao gồm meeting và giám sát phỏng vấn. Các ID cũ vẫn giữ để truy vết; danh sách này quyết định thứ tự. Mỗi mục chỉ đóng khi có implementation và bằng chứng tương ứng. Không chờ reviewer hoặc phần cứng để thực hiện phần độc lập.

1. [x] CUR-01–04 — Gate AI trước duyệt code, bỏ override, thông báo đỏ, kết quả AI/giảng viên dễ đọc và xác nhận điểm trừ. Bằng chứng đã ghi ở mốc bên dưới; không chạy lại chỉ để tăng số PASS.
2. [x] CUR-05 — Auth fixture giữ ID trong bộ nhớ của suite, không tạo shared file. Original SQL20 PASS, lint/strict compiler PASS và fingerprint toàn bộ trước/sau không đổi; AST xác nhận case/assertion gốc giữ nguyên. Receipt `auth-fixture-1796722303267.receipt.json`; wrapper FAIL48 cũ vẫn giữ.
3. [x] DOM-01 — Inventory authority/recovery/gaps theo workflow đã lưu ở `docs/development-qualification/DOMAIN_LIFECYCLE_AUDIT_20261208.md`. Đây là audit đọc source, không phải acceptance toàn lifecycle. Đã chọn lỗi cụ thể DOM-EVAL-01 để sửa trước meeting.
4. [ ] DOM-02 — Đóng từng khoảng trống recovery đã chứng minh ở DOM-01: attempt/history/correlation, leases/heartbeat/backoff/cancel/shutdown, stale result và duplicate mutation. Mỗi domain là một lát riêng; proof unit/SQL restart/offline, không replay unknown external outcome.

   DOM-EVAL-01 đã đóng scope hẹp: owner refresh/explicit retry phục hồi evaluation bị bỏ dở; generation fence chặn late success/failure, không tăng interview attempt hoặc tự ra quyết định. Backend1445/206, lint0/strict/build PASS; SQL22/2 PASS gồm original recruitment18 + recovery4. Receipt `evaluation-recovery-1796722853636.receipt.json`. Dedicated attempt journal, full Admin controls và actual process-kill vẫn mở; không tick cả DOM-02.

   Cập nhật tiếp DOM-EVAL-02: journal SQL attempt/AI links và hooks trước dispatch đã triển khai; migration rollback bảo vệ lịch sử. Journal7 + recovery4 + recruitment18 + Admin HTTP5 + actual process-crash1 PASS. Crash test dừng đúng child do fixture tạo, sau đó tăng tuổi expiry trong fixture; không giả đã đo11 phút hoặc gọi model thật. Frontend1066 PASS; browser7/7 trên build `MXirOmOSQWr3iGk3uRNQH`, gồm55 attempts/trang3/refresh/Light-Dark/mobile và video. Xem `INTERVIEW_EVALUATION_JOURNAL.md`. Autonomous scanner/heartbeat, command retry/cancel của Admin và các domain khác vẫn mở.

   Ngày 15/12, đã bổ sung scanner khôi phục lượt chấm hết hạn, nối heartbeat và pause/suspend/shutdown vào DomainWorkers. SQL21/3 PASS, strict/lint/build Backend PASS. Scanner dùng cùng authority recovery, ghi system audit và chờ yêu cầu chấm lại. Admin retry/cancel và những khoảng trống domain khác vẫn mở.
5. [ ] OPS-01 — Hoàn thiện phần còn thiếu của CV Processing Monitor và domain job details/controls trên SQL: search/filter/pagination, timelines, links, retry/cancel/priority theo nghiệp vụ; kiểm quyền/audit/idempotency và refresh/restart.

   OPS-EVAL-READ đã có API Admin role/permission hiện hành, bốn stream SQL phân trang và nguồn `interview_evaluation` trong registry; UI nối dữ liệu thật, polling khi visible và Unknown cho model/timing thiếu. Read scope đã có SQL5/browser proof; chưa có command authority mới, không tick toàn OPS-01.
6. [ ] OPS-02 — Worker/concurrency/pause-resume và alerts backlog/stalled/offline/escalation; metric không có nguồn là Unknown. Kiểm bằng fixture clock/worker và SQL history, không tạo dữ liệu giả trên dashboard.
7. [x] MEET-01 — Đặc tả/adapter boundaries/state/errors/consent/retention và acceptance matrix đã lưu ở `docs/development-qualification/INTERVIEW_MEETING_SPEC.md`, tái sử dụng interview authority; rubric70/30, trên70 và tối đa3 lượt. Chỉ hoàn tất đặc tả, implementation media/API/supervision vẫn NOT IMPLEMENTED; không suy ra functional acceptance từ tài liệu.
8. [ ] MEET-02A — Lưu SQL session/turn/event idempotent và ownership, khôi phục snapshot/phiên sau restart. Migrations trên isolated DB; duplicate/concurrent/stale/unauthorized tests; không để reconnect tạo lượt phỏng vấn mới.
9. [ ] MEET-02B — API phiên/turn/cancel/snapshot dùng authority hiện có, version và request IDs. API+SQL kiểm cross-user, duplicate, cancel và lỗi kỹ thuật không thành rejection; không đổi text interview đang hoạt động.

   Mốc09/12: meeting controls và transcript draft/confirm đã có SQL38/3 PASS (meeting20 + recruitment18), control unit6, strict compiler/lint PASS. Confirm dùng cùng transaction với authority answer/follow-up; duplicate/stale/rollback/role revocation đã kiểm. Chưa tick toàn MEET-02A/B: speech lease/recovery, Admin meeting history và actual process-kill vẫn mở. Xem `INTERVIEW_MEETING_IMPLEMENTATION.md`; microphone/STT/TTS/UI/giám sát chưa hoàn thành.
10. [ ] MEET-02C — Mic/camera preflight và meeting UI có captions/listening/thinking/speaking/reconnect/text fallback; đóng media tracks khi rời phiên. FE tests và actual browser permission/device/lifecycle tests, cả light/dark/mobile.

    Mốc media UI09/12, đối chiếu source11/12: giao diện meeting đã nối SQL snapshot/consent/draft/edit/confirm, AudioWorklet PCM16/16kHz tối đa180 giây, camera xem trước tùy chọn, TTS identity/version/generation và cleanup/không tự bật thiết bị sau refresh. Full FE1106/324, BE1493/214, strict/typecheck/lint0/build PASS; SQL72/6 PASS trên database cô lập. Build `jPvVI0Lzs9NKeT45GTcC5` chưa có browser acceptance: hai lần11/12 SAFE_STOP do RAM, guard giữ nguyên. Không tick cả MEET-02C; xem `INTERVIEW_MEETING_UI.md`.

    Ngày 13/12, sửa polling đến trễ có thể làm giao diện bỏ trạng thái đã tạm dừng. Kiểm thử tập trung meeting 13 PASS. Hai lần mở rộng sang bộ test giao diện tuyển dụng đều SAFE_STOP vì RAM. Chạy lại FE đầy đủ và browser trên bản build sau sửa khi đến nhóm tác vụ nặng.
11. [ ] MEET-02D — STT adapter với audio limits/timeout/cancel, transcript xác nhận gắn question/turn; lỗi nghe phải nói lại/chưa đủ dữ liệu. Local protocol fixtures; không dùng browser speech service không rõ đường truyền và không chạy model thật trên development.

   Mốc09/12 tiếp: STT upload HTTP thật/SQL lease/draft đã triển khai; final Backend1489/213, Frontend1068, strict/typecheck/lint0/build và SQL65/6 PASS. Ports/registry38 fixture tests; worker/migration14 và FE controls8 scoped PASS. Đã tái hiện/sửa lỗi khóa SQL và cancellation giữa admission/dispatch, giữ FAIL gốc. Build `IujQ3FUbhClfmPVNk6kfF` chưa có browser acceptance. Chưa tick cả nhóm: actual process-kill, media UI/browser, authorized TTS/playback, Admin speech history và giám sát còn mở. Xem `INTERVIEW_SPEECH_PROCESSING.md`.
12. [ ] MEET-02E — TTS adapter và điều phối lượt nói/ngắt lời, không chào/hỏi lặp hoặc phát audio cũ. Fixtures timeout/cancel/duplicate/out-of-order, transcript đồng bộ; provider runtime cấu hình được, không fallback Cloud/Mock trái chế độ.

    Ngày 15/12, ưu tiên luồng demo 18/12. Meeting có nút xin làm rõ, hướng dẫn dùng chat, dừng giọng đọc cũ, khôi phục bản chép lời đúng lượt và tự cập nhật khi kết nối phục hồi. Bộ kiểm thử tập trung PASS 27 ca và lint PASS 4 file TSX. Build và browser rehearsal vẫn mở. Xem `docs/development-qualification/INTERVIEW_MEETING_DEMO.md`.
13. [ ] MEET-04A — Ghi nhận visibility/focus/camera/screen-share events với thời gian server và client, reconnect/dedupe/size/rate limits. Đây là tín hiệu, không bằng chứng kết luận gian lận; kiểm spoofed/duplicate/out-of-order/offline events.
    Ngày 15/12, nối tín hiệu tab, tiêu điểm và kết nối lại qua API ứng viên có đồng ý theo phiên bản phòng. Admin có lịch sử phân trang, quyền hiện hành và audit khi xem. Policy 15 PASS, FE 21 PASS. Migration và hai ca HTTP/SQL đã viết, chờ chạy cô lập. Camera/screen-share và browser thật vẫn mở.
14. [ ] MEET-04B — Chia sẻ màn hình có cấp quyền, cảnh báo/tạm dừng/khôi phục theo policy; theo dõi phạm vi capture khi browser cung cấp. Không tuyên bố khóa máy/đọc mọi phần mềm/phát hiện điện thoại ngoài khung hình. Browser tests và user-visible explanation.
15. [ ] MEET-04C — Lưu bằng chứng cần thiết có consent, retention, storage budget, RBAC/audit; Admin xem timeline gắn câu hỏi. Tách điểm chuyên môn với trạng thái cần xác minh; không auto-reject/trừ điểm vì tín hiệu yếu hoặc lỗi kỹ thuật. Test quyền/xóa hết hạn và không lộ dữ liệu trong telemetry.
16. [ ] MEET-05 — Câu hỏi follow-up/bài thực hành ngắn kiểm chứng lời giải theo role, không lộ đáp án/vượt phạm vi; tác phong chỉ nhận xét hành vi giao tiếp có dẫn chứng trong rubric. Cập nhật golden transcript và deterministic fixtures, semantic labels vẫn provisional.
17. [ ] MEET-03 — E2E toàn luồng meeting/giám sát và restart/cancel/timeout/duplicate/auth; actual browser media fixtures và video đúng build. Real Vietnamese STT/TTS quality, latency, phone-detection/vision nếu chọn và concurrent voice capacity là acceptance riêng, chưa chứng minh bằng mock.
18. [ ] AI-NEXT — Hoàn thiện matrix toàn12 Agent + CV structured task; fixtures domain state/user status/recovery/auth, golden dataset/review worksheet/LangSmith tooling và Ollama protocol/security. Không gọi model trả phí, không tự gắn human-reviewed.
19. [ ] DR-NEXT — Đóng khoảng trống SQL/files/config/secrets backup, restore consistency/timing, retention/off-host/alerts và rollback. Audit tooling/evidence đã có trước, chỉ bổ sung thiếu; isolated dry-run/native tests, không upload sai tài khoản hoặc lộ recovery key.
20. [ ] DEP-NEXT — Windows preflight/package/install/update/rollback/schedule/rotation/TLS/firewall/health/runtime config; phân biệt NEXT_PUBLIC build-time. Syntax/dry-run/isolated tests; không cài service/deploy trên development.

    Ngày 13/12, preflight speech đã xác minh cấu hình bằng validator từ build và môi trường tiến trình riêng. Kiểm tra native 7 PASS và package/runtime manifest 7 PASS xác nhận template và hướng dẫn có trong gói. Xem `MEET-DEPLOY` trong traceability matrix. Các bước chạy dịch vụ và nghiệm thu gói production vẫn riêng.
21. [ ] SEC-NEXT — Advisories tương thích, lint, upload/PDF adversarial, privacy, SQL locking/pool/races/N+1, model/context/token/rate-card. Fix có regression test; chưa fix an toàn phải giữ dependency-path/mitigation/blocker.
22. [ ] LOAD-NEXT — Đủ10 HTTP workloads và profiles1–10.000 VU; stress/spike/soak/fault/recovery/DB. Phân tích CV392 trước, chạy bounded nhỏ và thu metric thật; thêm voice workload sau MEET-03, không đổi metadata receipts thành user-capacity claim.
    Ngày 15/12, tách phép đo parser con và chỉ nạp thư viện DOCX khi đọc DOCX. Bộ kiểm parser/profiler 8 PASS. Dữ liệu một lần chạy PDF không dùng để kết luận mức tải; HTTP/SQL tải thật chờ nhóm tác vụ nặng.
23. [ ] QUAL-FINAL — Khi implementation ổn định: full BE/FE/SQL/migration/security/worker/load/DR/deploy/browser đúng source cuối; sửa lỗi rồi rerun scope ảnh hưởng. Cập nhật RTM/hash/context/risk/release và archive quan trọng, giữ mọi FAIL/SAFE_STOP.
24. [ ] PROD-GATES — Trên server thật: Ollama/model/speech runtime, tiếng Việt/quality/fairness/human labels, GPU/VRAM/latency/capacity, Windows SCM/reboot/HTTPS/firewall/off-host DR. Tách hardware/manual gates; chưa đủ không tuyên bố production acceptance. Commit/push/merge/deploy vẫn cần chỉ thị riêng.

Checkpoint sau2–3 lát: focused tests/build/typecheck phù hợp và evidence theo source; giữ resource guards. Các mục DOM/OPS/AI/DR/SEC lớn là nhóm công việc: trước mỗi mutation phải chọn một khoảng trống đã audit và chia lát tối đa khoảng5 file, không viết toàn bộ một lượt.

## Mốc ưu tiên trước khi hợp nhất — giữ để truy vết

Thực hiện theo thứ tự; không xóa/tick thay các checklist lịch sử bên dưới. Xem phần ưu tiên hiện hành trong `plan.md` và `docs/development-qualification/REQUIREMENTS_TRACEABILITY_MATRIX.md`.

- [x] CUR-01 / P0: Bỏ manual override ở Backend/DTO và cả hai UI; chỉ giảng viên/Admin được đánh giá sau AI/trusted tests đạt cho đúng commit mới nhất; giữ RBAC, version, freshness và audit accepted review ID.
- [x] CUR-02 / P0: Thông báo đỏ khi AI trả bài; phân biệt lỗi kỹ thuật/chưa đủ bằng chứng; bố cục score/summary/findings/checks/next step và kết quả chính thức riêng, không giả tiến độ.
- [x] CUR-03 / P0: Sửa xác nhận điểm trừ ở UI chính; giữ draft, bắt buộc acknowledge server deduction và hủy acknowledge khi đổi rubric; không đổi công thức điểm.
- [x] CUR-04 / P0: BE1436/205, FE1059, SQL35, native37 và browser7 PASS; có video/ảnh build7SOA7amHeCAzrOASpJFJe, SQL/audit/read-refresh/re-login/mobile proof; context/matrix đã cập nhật. Không đồng nghĩa hoàn tất prompt tổng.
- [ ] CUR-05 / P0: Cô lập output `test/e2e-ids.json` gây source drift trong regression; giữ48 PASS/0 FAIL và wrapper FAIL gốc; không loại assertion hay hạ fingerprint guard. Đạt khi output có owner/path runtime rõ ràng và rerun không làm đổi source.
- [ ] DOM-NEXT / P1a: Chọn từng domain job còn thiếu và đóng lifecycle/recovery/idempotency/unknown-outcome handling. Mỗi lát phải có proof SQL và trạng thái UI trước khi chuyển domain.
- [ ] OPS-NEXT / P1b: Đóng chi tiết/controls theo domain, worker/concurrency/priority và worker/backlog/escalation alerts còn thiếu; kế thừa CV Monitor và SQL alert history đã đạt.
- [ ] MEET-01 / P1c — yêu cầu bổ sung 08/12: Đặc tả phỏng vấn dạng meeting. Phạm vi đề xuất: ứng viên nói với AI, mic/camera preview, AI có giọng nói/avatar đơn giản, captions và trạng thái kết nối; giữ text fallback và server-authoritative interview state/rubric. Tách rõ camera preview, ghi hình và avatar video; chưa coi lựa chọn nhà cung cấp/phạm vi ghi hình là đã được duyệt.
- [ ] MEET-02 / sau MEET-01: Triển khai transport/UI và adapter STT/TTS theo lát nhỏ; tái sử dụng Conversation/Evaluator Agent, turn/question IDs, authorization và SQL persistence. STT lỗi/thiếu tiếng nói phải recover/chưa đủ bằng chứng, không tự đánh trượt; không đổi trọng số70/30 hoặc ngưỡng trên70.
- [ ] MEET-03 / sau MEET-02: Fixture audio/transcript/protocol, duplicate/reconnect/restart/cancel/permissions và browser media tests; consent/retention/size limits nếu lưu media. Tiếng Việt, STT/TTS quality, end-to-end latency và concurrent voice sessions cần qualification riêng trên runtime/hardware thật. Không tải model/cài Ollama/chạy inference/paid Cloud trên development; không mặc định thêm LiveKit hoặc dịch vụ mới khi luồng đơn giản đáp ứng được.
- [ ] AI-NEXT / P2: Đóng domain E2E matrix còn thiếu cho12 Agent + CV structured task, bao gồm mode meeting sau khi triển khai. Không chờ independent label review và không tự gắn HUMAN_REVIEWED/INDEPENDENT_VERIFIED.
- [ ] DR-NEXT / P3a: Audit source/evidence hiện có trước; chỉ bổ sung phần còn thiếu của coordinated backups/restore/retention/off-host/alerts/rollback và Windows deployment tooling; không dựng lại hệ thống đã đạt.
- [ ] SEC-NEXT / P3b: Đóng security/privacy/parser/performance gaps; advisory không có fix an toàn phải giữ blocker có bằng chứng.
- [ ] LOAD-NEXT / P4: Hoàn thiện mixed AI/domain và failure/recovery/stress/spike/soak/DB workloads; chỉ chạy bounded profiles phù hợp máy, không suy ra10.000 users từ receipts.
- [ ] QUAL-FINAL / P5: Khi implementation ổn định, chạy toàn bộ gate và registry SQL còn thiếu, browser/video đúng build, source/evidence hashes, matrix/risk/release checklist. Mọi FAIL/SAFE_STOP phải giữ.
- [ ] PROD-GATES / P6: Tách Ollama/hardware, reviewed-label quality, Windows Server/SCM/reboot/real DR và quyền deploy thành gate riêng. Không bắt development chờ reviewer, không tự commit/push/merge/deploy.

## Checklist và kết quả lịch sử — giữ nguyên bên dưới

> Cập nhật 24/10/2026 — **đã được người dùng duyệt; M00/M01 và toàn G1 đạt local + CI, đã kích hoạt runtime chính, dữ liệu giữ nguyên; tiếp theo G2**. Các task chỉ được tick khi có bằng chứng. Audit source/CI và lựa chọn nghiệp vụ đã ghi ở [kế hoạch](plan.md); không đánh đồng audit với nghiệm thu tính năng.

Khi thực hiện, mỗi task bổ sung cột/ngày ghi nhận: `commit FE/BE • test • expected/actual • PASS/FAIL/BLOCKED • evidence`. Chỉ tick khi đủ bằng chứng. Nhóm file là phạm vi dự kiến; tách nhỏ thêm nếu một task cần hơn khoảng 5 file.

## G0. CI hiện hành — M00

- [x] C01. Tái hiện lỗi bước 03 từ run 39901342649 trên database dùng riêng.
  - Đạt khi: xác định chính xác sai ở locator, dữ liệu fixture hay hành vi ứng dụng; có repro và log an toàn.
  - Kiểm: chạy riêng scenario work/submission/concurrency; đối chiếu DOM/API/SQL. File: FE `scripts/phase7-work-live.mjs`, các component liên quan chỉ khi chứng minh lỗi ứng dụng.
  - Bằng chứng 23/10: local dùng riêng tái hiện sai accessible name; regression đỏ chứng minh hai cảnh báo trùng và lịch sử chưa refresh. Xem [báo cáo M00](../docs/reports/ci-recovery-20261023.md).
- [x] C02. Sửa nguyên nhân, giữ kiểm concurrency 409/refetch/retry và persistence.
  - Đạt khi: assertion vẫn chứng minh hành vi cũ; không thay bằng timeout tùy tiện hoặc bỏ bước.
  - Kiểm: scenario đỏ trước/xanh sau; Node contract/lint, regression thích hợp. Phụ thuộc C01; file theo nguyên nhân.
  - Kết quả: FE `5fdf329`, 542 unit test đạt; GitHub SQL Server 2019 run `39911945067` qua bước 03. C03 vẫn mở vì pipeline dừng ở bước 05; chưa đạt toàn bộ M00.
- [x] C03. Chạy đủ 14 bước full-stack và chốt commit pair.
  - Đạt khi: quality/full-stack đều pass, không skip/continue-on-error/hạ audit.
  - Kiểm: GitHub checks + evidence của cùng FE/BE SHA; lỗi ở bước sau được tách thành bug có repro. Phụ thuộc C02; FE workflows/scripts khi có căn cứ.
  - PASS 23/10: FE `6b11d07`, BE `3989138`; quality `39922089336` và 14/14 SQL 2019 `39922089463` cùng revision. Local 83 file/544 test. Nguồn/giới hạn trong báo cáo M00.

## G1. Role, tri thức và nền tảng Agent — M01/M02/M04/M05

- [x] R01. Mô hình và migration role nghề nghiệp động.
  - Đạt khi: giữ mã 5 role cũ, tách RBAC, archive giữ tham chiếu; có rollback an toàn.
  - Kiểm: SQL E2E migration/reference. File: BE `career-roles` entity/migration/contracts; không reset DB.
  - PASS local 23/10: 5 SQL Server 2019 migration test; 625 unit BE, lint/build đạt. Chưa áp dụng DB demo, chưa chuyển consumer. [Bằng chứng R01](../docs/reports/career-roles-20261023.md).
- [x] R02. API quản trị và chọn role hợp lệ từ dữ liệu.
  - Đạt khi: CRUD/version/status; role inactive/draft không nhận hồ sơ mới.
  - Kiểm: validation/RBAC/conflict E2E. Phụ thuộc R01; BE `career-roles` service/controller/DTO/tests.
  - PASS local 23/10: 6 API SQL test và 33 test gồm hồi quy tuyển dụng/question bank/đăng ký; 625 unit BE, lint/build đạt. API giữ snapshot/audit, xử lý concurrent update 200/409; catalog chỉ published/đang tuyển. R03 chưa xong.
- [x] R03. Admin quản trị role và chuyển consumer khỏi enum cố định.
  - PASS local + CI: Admin UI/onboarding/question bank/template/bộ lọc/phân công giảng viên dùng catalog; browser ba vai trò xác nhận nghề mới qua phỏng vấn, nộp/chấm, template/slot và phân công. Chứng nhận ghi tên catalog, sửa tên không đổi PDF đã cấp. BE 629 unit; FE 550 unit; 22 CI contract; các lượt SQL 47 hồi quy, 15 KPI/chứng nhận, 5 migration riêng biệt đạt. FE `890c4b6` / BE `1bd3c70`: quality `39960526305`, full-stack `39960526289` đạt. Hai DB chính đã migrate, counts/lượt giữ nguyên, 7 tài khoản gốc/demo đăng nhập và đọc catalog đạt. [Bằng chứng và giới hạn](../docs/reports/career-roles-20261023.md). Chưa nghiệm thu CV/Agent runtime từ kết quả M01.
  - Đạt khi: thêm role thứ 6 từ UI; API/FE đọc được mà không sửa danh sách mã.
  - Kiểm: FE form/route và một contract test role mới. Phụ thuộc R02; tách từng consumer khi vượt 5 file.
- [x] K01. Phiên bản và quyền kho tri thức chung.
  - PASS local + CI: schema, metadata/source/audience/purpose, immutable revision/hash, draft/published/archive/restore, quyền hiệu lực và transaction; `99f5fae` → `b3a1ef7`. Toàn BE 669 unit, lint/build đạt; 22 SQL/HTTP K01/K02 và 47 SQL hồi quy M01 đạt riêng. CI cuối `39984751380`/`39984751342` xanh. Hai DB chính đã nhận M02, nghiệp vụ/lượt/tài khoản giữ nguyên; readiness 16:19 UTC, kho rỗng. [Nguồn và giới hạn](../docs/reports/knowledge-library-20261023.md).
  - Đạt khi: draft/published/archive, source, audience, purpose và revision được lưu; sửa không đổi snapshot cũ.
  - Kiểm: SQL E2E version/RBAC. Phụ thuộc R01; BE `knowledge` contracts/entity/migration/tests.
- [x] K02. API Q&A và workflow duyệt/publish.
  - PASS local + CI `113367e`/`1eb20fe`/`7cb3a46`/`b3a1ef7`: Q&A nhiều đáp án đúng, rubric tổng 100, nguồn, publish/retire/restore có version, list/filter/history, dry-run theo hàng không mutation. 15 unit publication và 22 SQL/HTTP tổng K01/K02; Swagger DTO có field. Đã chạy hai API chính; chưa nghiệm thu UI/retrieval từ API.
  - Đạt khi: có multiple valid answers, rubric, common mistakes, follow-up; conflict được báo rõ.
  - Kiểm: validation, publish/retire/rollback, import dry-run lỗi. Phụ thuộc K01; service/controller/DTO/tests.
- [x] K03. UI thư viện với tìm/lọc, preview và lịch sử.
  - PASS 24/10 local + CI + runtime: FE `17f4370`/`70d5e97`, BE `bf31186`; 579 FE test, 22 Node contracts, 669 BE unit, 23 SQL/HTTP, 24 browser viewport checks và native read-only smoke. 14 gate cũ + career + knowledge xanh; số liệu hai DB/lượt/tài khoản giữ nguyên. [Kết quả, CI và giới hạn](../docs/reports/knowledge-ui-20261024.md).
  - Đạt khi: quản trị viên biết mục nào Agent được dùng; trạng thái/loading/error đầy đủ.
  - Kiểm: thao tác CRUD/publish bằng browser và keyboard. Phụ thuộc K02; FE questions/knowledge API và UI.
- [x] K04. Retrieval theo scope và nguồn.
  - Đạt khi: chỉ lấy tài liệu đã publish được phép; có ID/version/source; Mentor không đọc hidden rubric.
  - Kiểm: retrieval test đúng/sai scope, injection và stale index. Phụ thuộc K02; BE retrieval/policy/tests.
- [x] A01. Spike LangChain/LangGraph/SDK tương thích BE.
  - Đạt khi: ghi ADR chọn version sau kiểm docs/advisory, chạy tool và structured output trên NestJS hiện tại.
  - Kiểm: Node/ESM/CommonJS/build/provider adapter; mọi package/cache trong project. File: BE adapter spike/tests/ADR/package lock.
- [x] A02. Registry, contracts và tool permissions.
  - Đạt khi: định nghĩa Agent rõ input/output/tools/budget, actor/resource scope do server cấp.
  - Kiểm: tool cấm/giả actor/cross-user bị chặn; allowlist được kiểm ở service. Phụ thuộc A01; BE agents contracts/runtime/tests.
- [x] A03. Durable state, leases và resume.
  - Đạt khi: restart giữa model/tool không mất run hoặc nhân đôi mutation; không dùng RAM làm persistence cuối.
  - Kiểm: process restart, concurrent workers, retry và idempotency. Phụ thuộc A02; state port/adapter/migration/tests.
- [x] A04. Timeout, step/token budget, cancellation và lỗi có nguồn.
  - Đạt khi: vòng lặp hữu hạn, provider/schema/tool errors được phân biệt; không có fake fallback.
  - Kiểm: timeout/invalid JSON/rate limit/cancel/resume. Phụ thuộc A03; runtime middleware/tests.
- [x] O01. LangSmith adapter và redaction.
  - Đạt khi: run có correlation/prompt/knowledge version; password, key, raw CV không xuất hiện trong trace.
  - Kiểm: trace payload tests; live trace nếu đã có key, thiếu key ghi BLOCKED cho live. Phụ thuộc A02; telemetry adapter/config/tests.
- [x] O02. Dataset eval tách holdout và báo cáo chất lượng.
  - Đạt khi: ít nhất 10 case/Agent, có adversarial và human rubric; không lấy cùng đáp án retrieval làm toàn bộ bài eval.
  - Kiểm: offline reproducible eval; live model report riêng. Phụ thuộc K04/A04/O01; datasets/eval runner/docs.

> G1 PASS 24/10: BE code `e87166e`, 709 unit, 32 SQL local; CI 40055214366 đạt (293 SQL/HTTP chung và 8 retrieval riêng); 11 ca Gemini/65 trace delivery, cloud read-back; hai DB migrate và 7 identity login giữ nguyên. O02 tick cho Agent G1 đang có; mỗi Agent G2 phải có dataset/eval riêng. [Bằng chứng chi tiết](../docs/reports/agent-foundation-20261024.md).

## G2. Dự án nhỏ và chuyển toàn bộ AI — M03/M06

> Code G2 đã kiểm local: BE `bb67573`, FE `958691a`. Báo cáo hiện hành: [nghiệm thu G2](../docs/reports/g2-completion-20261024.md). Cả BE release/runner và FE quality/full-stack đều completed/success; Admin có registry/version/run/model metadata. Nội dung P02 theo SPEC-mini-project-content là sáu mẫu + 18 tài liệu curated; không dùng số này để tuyên bố mốc 144 Q&A mở rộng hoặc 10 lượt model/Agent đã đạt.

- [x] P01. Schema mẫu dự án nhỏ có version và phân quyền lời giải.
  - PASS 24/10: code `fdd2305`, 725 unit; 30 SQL regression và 4 migration test local riêng; CI 40061277022 đạt (304 SQL/HTTP + 8 retrieval + 4 material migration ở các step riêng). Native hai DB backfill 6/7 revision, 0 assessment, counts/digest và 7 identity login giữ nguyên. [Báo cáo/giới hạn P01](../docs/reports/small-project-foundation-20261024.md). P02–P04 và các Agent G2 còn mở.
  - Đạt khi: snapshot mẫu/role/task/test mapping được giữ; lời giải/hidden tests tách khỏi student view.
  - Kiểm: template validate/access/snapshot tests. Phụ thuộc K02/R02; BE templates schema/service/tests.
- [x] P02. Bộ mẫu nhỏ và nội dung tri thức đã duyệt.
  - Đạt khi: 6 mẫu có hướng dẫn chạy, 1–2 Sprint/3–6 task; bộ Q&A đạt số lượng/chất lượng trong plan.
  - Kiểm: seed/import dry-run không ghi đè chỉnh sửa; reviewer kiểm nội dung; chia từng mẫu/bộ role thành commit.
- [x] P03. Starter, lời giải và biến thể sai cho từng mẫu.
  - Đạt khi: lời giải pass, lỗi mẫu fail đúng test; runner chạy thật có SHA/evidence.
  - Kiểm: từng test suite và browser demo tương ứng. Phụ thuộc P01/P02; test fixtures/grading suite/template assets.
- [x] P04. UI thư viện và tạo phiên từ mẫu.
  - Đạt khi: scan nhanh mục tiêu/phạm vi/role/thời gian, preview task; tạo phiên đúng snapshot.
  - Kiểm: giảng viên tạo phiên mới, sinh viên đọc đúng đề. Phụ thuộc P03; FE template API/library/start flow.
- [x] G01. Chuyển conversation, clarification, follow-up sang Interview Agent.
  - Đạt khi: giữ giới hạn câu hỏi/quyền/timeout, không lộ đáp án; có tool/retrieval run.
  - Kiểm: conversation regression + bộ eval. Phụ thuộc K04/A04; tách từng chức năng thành lát nhỏ.
- [x] G02. Chuyển chấm phỏng vấn sang Evaluator Agent.
  - Đạt khi: rubric/snapshot có nguồn; BE vẫn tính điểm và quyết định.
  - Kiểm: 49.9/50/70/70.1, malformed output, retry không chấm trùng. Phụ thuộc G01; recruitment evaluator/agent/tests.
- [x] G03. Chuyển sinh Sprint/Task sang Planner Agent.
  - Đạt khi: draft đúng role/ngày/dependency; giảng viên duyệt mới công bố.
  - Kiểm: generation schema/repair, plan publish và mẫu nhỏ. Phụ thuộc P03/A04; ai-generation/planner/tests.
- [x] G04. Chuyển Code Review sang Reviewer Agent.
  - Đạt khi: lấy đúng SHA, gọi/đọc runner thật; không nhận chỉ thị từ comment/source để sửa kết quả.
  - Kiểm: bài sai→rework→nộp lại→đúng, SHA changed, runner unavailable. Phụ thuộc P03/A04; code-review/agent/tests.
- [x] G05. Chuyển Mentor sang Agent dùng tri thức đúng quyền.
  - Đạt khi: hội thoại và context chính chủ giữ được, không lộ private answer/test/CV.
  - Kiểm: persistence, foreign resource, adversarial retrieval, timeout. Phụ thuộc K04/A04; ai/mentor/agent/tests.
- [x] G06. Chuyển recommendations và hỗ trợ đánh giá sang Agent riêng.
  - Đạt khi: nguồn metric có version; không tự sửa KPI/điểm/finalize.
  - Kiểm: source hash, stale data, quyền giảng viên và human approval. Phụ thuộc A04/K04; chia mỗi Agent thành commit/tests riêng.
- [x] G07. Hoàn tất đối chiếu mọi feature AI với registry/eval.
  - Đạt khi: không sót feature cũ; dashboard chỉ rõ Agent/version/run, không chỉ đổi nhãn.
  - Kiểm: feature inventory→run matrix và baseline comparison. Phụ thuộc G01–G06/O02.

## G3. CV, mail và lịch — M07/M08/M09/M10

- [x] E01. Outbox, mail transport và delivery receipt.
  - Đạt khi: queue bền vững, scheduled send, retry/cooldown/dead-letter; timeout không đánh dấu sent giả.
  - Kiểm: transport fake + SMTP dev; gửi thật riêng khi cấu hình. File: BE communications contracts/entity/migration/worker/tests.
- [x] E02. Template email V-Intern và notification renderer.
  - Đạt khi: HTML/text, mobile, subject/CTA rõ, template variables được encode và link allowlist.
  - Kiểm: snapshot nội dung + preview ở desktop/mobile. Phụ thuộc E01; templates/render/tests.
- [x] E03. Admin preview, trạng thái gửi và gửi lại.
  - Đạt khi: phân quyền rõ, lỗi có thể xử lý, không lộ credential; resend không đổi mật khẩu ngầm.
  - Kiểm: UI success/error/disabled/cooldown, bấm đôi. Phụ thuộc E02; FE communication API/UI/tests.
- [x] V01. Nộp hồ sơ công khai theo đợt và xác minh email.
  - Đạt khi: chưa có tài khoản vẫn nộp được; đúng đợt, chống trùng/spam, token xác minh một lần.
  - Kiểm: invalid/duplicate email, token expiry/replay, consent. Phụ thuộc E01; chia API/schema và FE thành lát kế tiếp.
- [x] V02. Lưu và đọc CV an toàn.
  - Đạt khi: PDF/DOCX hợp lệ đọc được; quá giới hạn/MIME giả/bomb bị chặn; scan báo cần bổ sung.
  - Kiểm: parser fixture an toàn và giới hạn tài nguyên; không đưa file test độc hại thực lên DB chính. Phụ thuộc V01.
- [x] V03. Theo dõi hồ sơ/bổ sung và quyền giảng viên/Admin.
  - Đạt khi: timeline, trạng thái phân tích, xem/bổ sung có kiểm quyền; không lộ CV người khác.
  - Kiểm: cross-candidate IDOR, upload retry và empty/error. Phụ thuộc V02; FE applications/detail + BE query.
- [x] V04. CV Analyst Agent và Role Matcher Agent.
  - Đạt khi: facts kèm đoạn/trang, role đang tuyển, missing skills/confidence; thiếu thông tin không bịa.
  - Kiểm: CV phù hợp/lệch/ít thông tin/injection; role thứ 6 và archived role. Phụ thuộc K04/A04/V02/R03; chia hai Agent riêng.
- [x] S01. Quản trị đợt tuyển và slot/capacity/timezone.
  - Đạt khi: mở/đóng slot hợp lệ; role sẵn sàng; không nhận lịch đã qua hoặc thiếu chuẩn bị.
  - Kiểm: date/time/capacity validation, ownership. Phụ thuộc R02; BE contracts/migration/service/tests rồi FE.
- [x] S02. Coordinator Agent đặt lịch tự động.
  - Đạt khi: chỉ dùng slot đã mở, transaction không overbook, hết slot vào waitlist.
  - Kiểm: hai ứng viên tranh chỗ cuối, retry/replay/cancel. Phụ thuộc V04/S01/A04.
- [x] S03. Tài khoản mới và credential tạm.
  - Đạt khi: email xác minh; hash password, TTL/force change; tài khoản cũ không reset ngầm.
  - Kiểm: first login/change/expiry, existing identity, credential redaction. Phụ thuộc V01; auth/users migration/service/tests chia nhỏ.
- [x] S04. Hai email theo lịch và recovery.
  - Đạt khi: lịch và quyền đăng nhập là hai mail riêng; gửi đúng mốc; sửa lịch không gửi job cũ.
  - Kiểm: fake clock, cancel/reschedule, SMTP timeout, duplicate worker; inbox thật khi cấu hình. Phụ thuộc E02/S02/S03.

## G4. Phỏng vấn theo lịch — M11

- [x] I01. Gate start theo booking và role phía BE.
  - Đạt khi: không chọn role tùy ý; trước giờ chỉ chờ; role gửi giả bị từ chối.
  - Kiểm: API auth/booking/role, direct URL bypass. Phụ thuộc G02/S04.
- [x] I02. No-show tại T+15:00 và resume session.
  - Đạt khi: T+14:59 được bắt đầu, T+15:00 không; đã bắt đầu không bị cron loại; giữ CV/lượt.
  - Kiểm: fake clock, concurrency start/no-show, restart/mất mạng và override có audit. Phụ thuộc I01.
- [x] I03. UI phòng chờ/phỏng vấn/kết quả và lịch phỏng vấn lại.
  - Đạt khi: role có sẵn; thời gian rõ; 50–70 có gợi ý có bằng chứng; không vượt 3 lượt.
  - Kiểm: browser đúng giờ/muộn/còn lượt/hết lượt, boundary scores. Phụ thuộc I02; FE onboarding/API/tests chia từng trang.

## G5. GitHub — M12

- [x] H01 local. Invitation state theo hợp đồng GitHub; live đã xác minh pending/accepted và đúng owner numeric ID.
  - Đạt khi: tách pending/accepted/expired/failed/not_connected; lưu invitation ID và timestamp; bám numeric user ID.
  - Kiểm: GitHub contract 201/204/403/404/rate limit và identity mismatch. File: BE github contracts/migration/service/tests.
- [x] H02 local. Mời lại từng người/batch có giới hạn; live sync 2 người, 0 grant trùng; nhận mới/mời lại thật chưa kiểm.
  - Đạt khi: pending không tạo trùng, accepted không spam, expired/lỗi có recovery; cooldown và audit.
  - Kiểm: double-click/concurrency/token đổi/owner đổi/invite hết hạn. Phụ thuộc H01.
- [x] H03 local. Email/in-app theo chủ đề và UI nhận/mời lại; SMTP loopback thật đã qua.
  - Đạt khi: đúng phiên/project/repo/người nhận; CTA chính xác; role sinh viên không tự mời người khác.
  - Kiểm: preview + FE/RBAC + SMTP live riêng; ghi rõ email native GitHub không tùy biến. Phụ thuộc H02/E02.
- [x] H04. Webhook live và đường đối chiếu khi mất event.
  - Trạng thái 25/10: ping GitHub HTTP 200, redelivery dedup và đúng một receipt; negative route/HMAC/repo đạt. Hook và relay QA tạm đã tắt; chưa có endpoint public lâu dài. [Báo cáo và manifest](../docs/reports/g5-completion-20261025.md).
  - Đạt khi: HTTPS giới hạn route, HMAC, dedup, repo scope; có delivery GitHub thật và sự kiện BE.
  - Kiểm: unsigned/wrong repo/replay và live ping/event; không coi E2E ký tay là live. Phụ thuộc H01; cấu hình endpoint riêng, không mở API toàn bộ.

## G6. Nộp trễ và thay thế — M13/M14

- [x] D01. Policy, incident và cách xác định nộp trễ.
  - Đạt khi: so timestamp bài nộp hợp lệ với hạn; task chưa nộp/nộp sau đó chỉ một incident; chấm muộn không phạt.
  - Kiểm: boundary dueDate, cron replay, version hạn và submission. File: BE participation schema/migration/rules/tests.
- [x] D02. Cảnh báo và điểm trừ có hoàn tác.
  - Đạt khi: ngưỡng cấu hình, penalty cap; chưa đặt mức thì không tự trừ; miễn trừ/gia hạn/reversal có audit.
  - Kiểm: lần 1/2/3, duplicate job, policy đổi không hồi tố kết quả đã chốt. Phụ thuộc D01/E01.
- [x] D03. UI chính sách và bằng chứng vi phạm.
  - Đạt khi: GV cấu hình; SV biết lý do/điểm trước sau; không lẫn tiền thật với điểm/lương ảo.
  - Kiểm: permission/validation/a11y và workflow miễn trừ. Phụ thuộc D02; FE policy/incident API/UI.
- [x] T01. Replacement Advisor Agent và danh sách ứng viên đủ điều kiện.
  - Đạt khi: bằng chứng vi phạm, role, workload và eligibility; không có người thay thì nói rõ.
  - Kiểm: ứng viên đã bận/không đạt/khác role, scope CV và injection. Phụ thuộc V04/D02/A04.
- [x] T02. Giảng viên duyệt loại/thay và phân công task.
  - Đạt khi: preview ảnh hưởng; quyết định có lý do; không xóa lịch sử; chống hai GV thay trùng.
  - Kiểm: transaction/concurrency, task đang review/đã chốt, assignment snapshots. Phụ thuộc T01; BE domain command/tests rồi FE confirm.
- [x] T03. Thu hồi/cấp quyền repo khi thay người.
  - Đạt khi: chỉ quyền hệ thống cấp, không ảnh hưởng vai trò/phiên khác; lỗi GitHub có recovery.
  - Kiểm: shared membership, remote 403/rate limit, worker retry và reconciliation. Phụ thuộc T02/H02.

## G7. Nghiệm thu và bàn giao — M15
- [x] Q05. Phục hồi quyền truy cập tạm khi no-show rồi dự tuyển đợt mới.
  - Đạt khi: tài khoản dùng mật khẩu tạm đã hết hạn có thao tác cấp lại riêng, kiểm quyền/lý do/xác minh gần đây; mail bảo vệ, authVersion/refresh được thu hồi và giữ số lượt.
  - Kiểm: không reset tài khoản có mật khẩu chính thức hoặc các tài khoản trắng, chống bấm đôi, đúng booking, TTL và SMTP local. Hẹn lại mặc định vẫn không đổi mật khẩu. Phát hiện khi rà G4; phải chốt trước nghiệm thu tổng hợp G7.

- [ ] Q01. Đóng vai ứng viên mới và giảng viên đi hết hành trình.
  - Đạt khi: CV→email→lịch→phỏng vấn→phân công→repo→PR→chấm/sửa→kết quả; có case chưa đạt, muộn, mời lại, thay người.
  - Kiểm: browser/API/SQL/runner/mail/GitHub evidence đúng loại; dùng QA, không tiêu hao tài khoản trắng.
- [ ] Q02. Chạy regression và UI đa kích thước.
  - Đạt khi: FE lint/typecheck/unit/build/audit, BE unit/SQL E2E, full-stack CI pass; keyboard/mobile không mất luồng.
  - Kiểm: một commit pair có đủ nguồn số liệu; không làm nhẹ gate. Phụ thuộc mọi task tính năng.
- [ ] Q03. Viết lại tài liệu bàn giao cho người dùng và kỹ thuật.
  - Đạt khi: README có đường đọc, sơ đồ, ví dụ, cấu hình, xử lý lỗi, demo; giải thích Agent/tri thức/lịch/trễ/GitHub từng phần.
  - Kiểm: link checker, đọc thử theo persona mới, đối chiếu code/config/runtime; không có secret. Cập nhật theo từng mốc, không đợi cuối mới viết.
- [ ] Q04. Publish và chốt ma trận nghiệm thu.
  - Đạt khi: remote HEAD khớp local, PR/docs/evidence có link; commit pair xanh; giới hạn và phần blocked được nêu rõ.
  - Kiểm: `git status`, remote refs, GitHub checks và ma trận expected/actual. Không merge khi chưa đạt gate.

## Checkpoint bắt buộc

- [x] G0: CI FE cùng SHA xanh đầy đủ. Cặp G2 `958691a` / `bb67573` giữ toàn bộ gate và đạt lại.
- [x] G1: role động + retrieval scope + Agent tool/state/trace được chứng minh. Code `e87166e`; [ma trận nghiệm thu, số liệu và giới hạn](../docs/reports/agent-foundation-20261024.md).
- [x] G2: nội dung/mẫu nhỏ được kiểm; toàn bộ AI cũ đã map và regression. BE `bb67573` / FE `958691a`; [báo cáo và giới hạn](../docs/reports/g2-completion-20261024.md).
- [x] G3 local: CV→role→slot→hai email, đúng identity và không trùng tác dụng phụ. [Kết quả và giới hạn](../docs/reports/g3-completion-20261024.md); provider ngoài/mail ngoài chưa nghiệm thu.
- [x] G4: lịch, mốc 15 phút, 3 lượt và ranh giới 50/70 đạt. [Báo cáo và nguồn kiểm chứng](../docs/reports/g4-completion-20261025.md); CI BE #7 và FE #17 (quality + SQL2019) xanh, chưa merge.
- [x] G5: mời/nhận/mời lại GitHub, branded mail và webhook live có bằng chứng. [Checkpoint 26/10](../docs/ACCEPTANCE-CHECKPOINT-20261026.md): hai lần resend click UI, pending bị hủy được khôi phục; accepted readback. Webhook HTTPS tạm đã inactive sau nghiệm thu.
- [x] G6 local: policy, phê duyệt, ledger, worker quyền GitHub và hai DB native đạt; quyền accepted chưa rõ nguồn được giữ để Admin đối chiếu.
- [ ] G7: tài liệu có nguồn, demo hai vai, code/doc đã push, CI/evidence cùng commit pair.


## Production operations continuation — December 2026

Existing unchecked tasks above are preserved. Refer to plan.md section 12 and the development traceability matrix; no implicit publish/deploy authorization follows from older checklist items.

- [x] OPSW-01: Additive operational schema and strict controls; isolated transactional round-trip and history-preserving rollback guard PASS.
- [x] OPSW-02: CV worker control/heartbeat/drain; pause/restart/two-process concurrency/post-claim drain and unchanged business authority PASS.
- [x] OPSW-03: Admin API; real SQL paging beyond 50, RBAC, CAS, concurrent UUID replay and atomic audit PASS.
- [x] OPSW-04: Ops UI; polling/Unknown/confirmations and actual final-build browser/API/SQL with video PASS.
- [x] Checkpoint: CV worker slice end-to-end; BE 1258/FE 957 unit tests, builds/typecheck/zero-warning lint PASS; focused SQL/browser 69 PASS. See DOMAIN_WORKER_OPERATIONS.md. This is not all-domain completion.
- [x] OPSW-05: Revision-fenced CV queue priority with safe claim ordering; no score/hiring changes. SQL scenarios and current-build actual priority/audit PASS.
- [x] OPSW-06: Mail integration; real SMTP DATA uncertainty and pre-connection recovery, safe controls/drain. Original FAIL preserved; current-build UI pause/resume PASS.
- [x] OPSW-07: Repository access integration; numeric identity, lease/attempt fencing, scoped 56-job/56-attempt paging and shared typed owner/staff/Admin timeline. Final affected SQL116/browser4 and BE1264/FE969 full checks PASS. Broader final qualification remains open.
- [x] OPSW-08: Participation/no-show scans with lock-order, dedupe, pause and graceful-stop coverage; affected SQL41/current-build Admin controls PASS.
- [x] OPSW-09: Repository-sync/learning-alert controls; durable repository creation dispatch/unknown-outcome and explicit Admin resolution added after real reproducer. SQL and current-build actual UI PASS.
- [x] OPSW-10: Knowledge claim/recovery and telemetry outbox controls integrated; SQL pause/restart/process-crash and lease/retry exhaustion tests PASS. Current typed Admin waiting/cancel UI and nine-queue controls PASS. This does not close the broader all-domain detail/scenario matrix.
- [ ] Final checkpoint: rerun qualification on final source and update evidence/matrix/risk/release gates; independent AI acceptance stays pending real review/model evidence.
