# Local Staging

Compose chạy production build Next.js và NestJS sau Nginx HTTPS. SQL Server Developer dùng network nội bộ, chứng thư riêng và volume riêng. Mailpit nhận thư kiểm thử qua STARTTLS. Cổng HTTPS và hộp thư gắn vào loopback. Hàng đợi CV nằm trong SQL Server để worker tiếp tục từ dữ liệu đã ghi khi API khởi động lại.

## Chuẩn bị

Chạy trên Linux hoặc trong distro WSL VIntern-Grader có thư mục lưu vật lý trên ổ E. Trỏ thư mục runtime tới một vị trí riêng cùng ổ. Checkout hai repo cạnh nhau hoặc cung cấp `VINTERN_STAGING_FE_CONTEXT`. Chạy từ thư mục `deploy` của BE. `prepare.sh` tạo mật khẩu ngẫu nhiên và chứng thư riêng cho từng dịch vụ. Các tệp riêng nằm ngoài repo.

```bash
runtime=/srv/vintern-local-staging/private
sudo bash staging/prepare.sh "$runtime"
stage=(sudo docker compose --env-file "$runtime/release.env" -f compose.staging.yaml)
build=("${stage[@]}" -f compose.staging-build.yaml)
fixture=("${stage[@]}" -f compose.staging-fixture.yaml)
"${build[@]}" config --quiet
"${build[@]}" build
"${fixture[@]}" up -d --wait --wait-timeout 240
"${fixture[@]}" run --rm bootstrap
"${fixture[@]}" run --rm migrate node dist/scripts/seed-learning-library.js --expect-database=VIntern_LocalStaging
"${fixture[@]}" run --rm migrate node dist/scripts/seed-learning-library.js --expect-database=VIntern_LocalStaging --apply
```

Mở `https://localhost:8443` và hộp thư tổng hợp tại `http://localhost:18025`. Đọc tài khoản staging trong `bootstrap.env` tại máy triển khai. Cho trình duyệt kiểm thử tin cậy riêng chứng thư Local Staging. Kiểm tra chuỗi chứng thư độc lập bằng lệnh sau.

Lệnh xem trước liệt kê sáu mẫu và trạng thái hiện diện trong SQL. Lệnh `--apply` nạp mẫu, phiên bản học liệu và câu hỏi tuyển dụng. Có thể chạy lại sau khi khôi phục DB. Các mẫu đã chỉnh sửa và snapshot phiên thực tập được giữ nguyên.

Để kiểm thử tải ZIP, nạp thêm danh mục sáu mini project. Danh mục này có file khởi tạo, dữ liệu mẫu và test công khai. Bộ nghiệm thu được lưu riêng với phiên bản của mẫu.

```bash
"${fixture[@]}" run --rm migrate node dist/scripts/seed-mini-projects.js --expect-database=VIntern_LocalStaging
"${fixture[@]}" run --rm migrate node dist/scripts/seed-mini-projects.js --expect-database=VIntern_LocalStaging --apply --with-assessments
```

```bash
sudo curl --fail --cacert "$runtime/certs/ca.pem" https://localhost:8443/api/v1/health
"${fixture[@]}" ps -a
"${fixture[@]}" exec -T sql bash /staging/rehearse-restore.sh
"${fixture[@]}" restart api
```

API và migrations bắt buộc mã hóa SQL, xác minh CA và kết nối theo tên `sql`. Kiểm tra health lần nữa sau restart. Kiểm tra trạng thái hồ sơ, số booking và hộp thư Mailpit. Đo tài nguyên bằng `docker stats --no-stream`. Nginx ghi access log JSON theo mã yêu cầu, mã phản hồi và thời gian. Docker giới hạn số tệp log mỗi container.

Trên Windows, dùng script khởi động grader của workspace để giữ distro WSL hoạt động. Kiểm tra ổ E trước khi nạp image vì Docker cần chỗ cho cả lớp nén và lớp đã giải nén. Sau khi nạp, xác minh health của container và kiểm tra tệp bắt buộc trong runtime. Bài kiểm thử `browser-smoke.mjs` dùng Playwright của FE, tài khoản bootstrap và vân tay khóa công khai của chứng thư staging. Trace chỉ được lưu ở bước chưa đăng nhập. Rate limit của ứng dụng vẫn chạy trong bài test. Đặt `VINTERN_STAGING_WSL_ADVANCE_SCRIPT` thành đường dẫn WSL của `advance-test-slot.sh` để thử phỏng vấn và nội quy với giờ hẹn mô phỏng. Script chỉ sửa đúng một lịch được tạo cho người dùng tổng hợp trên DB Local Staging.

Fixture là overlay riêng. Nó chặn request Gemini có khóa vô hiệu trước khi gửi ra mạng, rồi trả dữ liệu tổng hợp tại transport để giữ nguyên validator, LangChain, worker và SQL. Dùng `QA_FAIL_TIMEOUT`, `QA_FAIL_NETWORK`, `QA_FAIL_429`, `QA_FAIL_500`, `QA_FAIL_502`, `QA_FAIL_503`, `QA_FAIL_504`, `QA_FAIL_JSON`, `QA_FAIL_PARTIAL` hoặc `QA_FAIL_SCORE` tại ô ví dụ quy chuẩn khi kiểm lỗi. Chỉ bật overlay với hồ sơ tổng hợp.

## Nghiệm thu có ShopAIKey

Dùng image API chứa router đã được kiểm. Từ `deploy`, ghép `compose.staging.yaml` với `compose.staging-shopaikey.yaml`. Tệp môi trường riêng `VINTERN_SHOPAIKEY_STAGING_ENV` cấp `SHOPAIKEY_API_KEY` và có thể cấp `LANGSMITH_API_KEY`, `AGENT_LANGSMITH_ENABLED`, `LANGSMITH_PROJECT`, `SHOPAIKEY_OUTPUT_TOKEN_CAP` hoặc `SHOPAIKEY_ROUTE_OVERRIDES`. Đặt `VINTERN_SHOPAIKEY_STAGING_BUDGET` bằng số microcredit đã duyệt, `VINTERN_SHOPAIKEY_STAGING_ACTORS` bằng UUID tài khoản tổng hợp và `VINTERN_SHOPAIKEY_STAGING_ROUTES` bằng danh sách route cần thử. Gọi `docker compose config --quiet` để kiểm cấu hình mà không in env.

Worker tiếp nhận CV mặc định tắt trong overlay. Chỉ đặt `VINTERN_SHOPAIKEY_STAGING_CV_WORKER=true` khi đã kiểm hàng đợi và đợt tuyển chỉ xử lý dữ liệu tổng hợp được phép gửi. Bộ đếm `ai.shopaikey.spend` nằm ở SQL và tiếp tục qua restart. Sau nghiệm thu, có thể phục hồi overlay fixture và gỡ tệp credential tạm. Riêng LangSmith chỉ xuất metadata đã lọc từ graph.

## Chuyển lên VPS hoặc cloud

Build cùng hai Dockerfile và giữ digest. Khi có máy chủ công khai, dùng [Compose production](../compose.yaml) với URL HTTPS và chứng thư công khai, SQL Server do môi trường đó quản lý, SMTP, OAuth và secrets của môi trường. Build lại FE với URL của đích. Chạy migration trước rollout, giữ bản sao lưu và cặp image trước. Xác minh callback OAuth, webhook, SMTP giao nhận và grader trên đúng đích trước khi chốt Remote Staging.
