# Triển khai V-Intern

Stack chạy Next.js và NestJS sau cùng một địa chỉ HTTPS. SQL Server 2019 trở lên và máy chạy grading worker được quản lý riêng. Nginx chỉ công bố cổng 80 và 443. API nhận địa chỉ IP từ một lớp Nginx nên cấu hình này dùng `TRUST_PROXY_HOPS=1`.

Access log Nginx ghi mã yêu cầu, phương thức, mã phản hồi, thời gian và số byte. Chính sách `no-referrer` bảo vệ URL xác minh và callback khi người dùng chuyển trang. Giới hạn quyền đọc và thời gian lưu log của proxy và ứng dụng trong hệ thống thu thập log.

## Chuẩn bị bản phát hành

1. Chọn commit FE và BE đã chạy bộ kiểm thử cùng nhau. Build hai Dockerfile và lưu image bằng tag commit hoặc digest. Khi build FE, đặt `NEXT_PUBLIC_API_BASE_URL=/api/v1` và `NEXT_PUBLIC_APP_URL` theo URL HTTPS. Cấu hình API đi qua cùng origin để đăng nhập, cookie refresh và đường dẫn callback hoạt động.
2. Chuẩn bị SQL Server, database đã tạo sẵn, tài khoản ứng dụng, bản sao lưu và chứng thư TLS của SQL Server. SQL Server phải chấp nhận kết nối TLS theo tên `DB_HOST` mà container nhìn thấy. API và CLI migration cùng xác minh chứng thư SQL ở chế độ production. Cấp quyền chạy migration cho tài khoản triển khai và quyền vận hành cần thiết cho tài khoản ứng dụng.
3. Tạo `api.env` và `release.env` từ hai tệp mẫu. Điền secret trong hệ thống lưu trữ bí mật. Đặt `CORS_ORIGINS`, `FRONTEND_ORIGIN` và `PUBLIC_WEB_ORIGIN` theo cùng URL HTTPS. Gắn thư mục chứa `fullchain.pem` và `privkey.pem` của domain vào `VINTERN_TLS_DIRECTORY`. Cấu hình GitHub OAuth và webhook theo các route đã đăng ký trên GitHub.
4. Kiểm tra Compose trước khi chạy. Lệnh `config --quiet` tránh in cấu hình chứa secret.

```sh
docker compose --env-file release.env config --quiet
docker compose --env-file release.env pull
```

## Khởi tạo dữ liệu

NestJS chạy với `synchronize: false` và `migrationsRun: false`. Chạy migration từ image đã chọn trong cửa sổ triển khai. Cấp thông tin đăng nhập cho tài khoản triển khai từ secret store nếu khác tài khoản ứng dụng.

```sh
docker compose --env-file release.env run --rm --no-deps api node node_modules/typeorm/cli.js migration:show -d dist/database/data-source.js
docker compose --env-file release.env run --rm --no-deps api node node_modules/typeorm/cli.js migration:run -d dist/database/data-source.js
```

Với database mới, chạy `node dist/scripts/bootstrap-admin.js` trong container API một lần với `BOOTSTRAP_ADMIN_EMAIL` và `BOOTSTRAP_ADMIN_PASSWORD` được cấp vào tiến trình bootstrap. Lệnh giữ nguyên người dùng đã tồn tại. Sau khi điền SMTP và khóa mã hóa thư, đặt `MAIL_WORKER_ENABLED=true` và `APPLICATION_WORKER_ENABLED=true` trên instance vận hành các hàng đợi tuyển dụng.

Để khởi tạo sáu mẫu tài liệu thực tập và ngân hàng câu hỏi tuyển dụng đi kèm ứng dụng, chạy preview rồi áp dụng vào tên database đã xác nhận. Admin quản lý vòng tuyển và lịch phỏng vấn từ giao diện.

```sh
docker compose --env-file release.env run --rm --no-deps api node dist/scripts/seed-learning-library.js --expect-database=VIntern
docker compose --env-file release.env run --rm --no-deps api node dist/scripts/seed-learning-library.js --expect-database=VIntern --apply
```

Để đưa sáu mini project vào đúng database, chạy preview trước. Thay `VIntern` bằng tên database thực tế. Gói khởi tạo công khai gồm đề bài, README, dữ liệu giả và test công khai. Cờ assessment chỉ bổ sung bộ nghiệm thu cho bản gốc đủ điều kiện và giữ nguyên mẫu đã được người dùng chỉnh sửa.

```sh
docker compose --env-file release.env run --rm --no-deps api node dist/scripts/seed-mini-projects.js --expect-database=VIntern
docker compose --env-file release.env run --rm --no-deps api node dist/scripts/seed-mini-projects.js --expect-database=VIntern --apply --with-assessments
docker compose --env-file release.env up -d --wait
```

## Kiểm tra và quay lui

### GitHub và máy chấm bài

1. Điền `GITHUB_WEBHOOK_URL` theo địa chỉ HTTPS công khai của V-INTERN, kết thúc bằng `/api/v1/github/webhook`. Điền `GITHUB_WEBHOOK_SECRET` từ kho bí mật. Quản trị viên liên kết GitHub và chọn tài khoản tạo kho chung một lần. V-INTERN tự đăng ký nhận cập nhật cho kho mới. Với kho đã có, chủ kho mở phiên thực tập → GitHub và bật nhận cập nhật.
2. Chuẩn bị máy chấm theo [hướng dẫn grading worker](../grading-runner/README.md). Trên máy chấm Linux đã cài dịch vụ, chạy `sudo systemctl enable --now vintern-grader.service` để dịch vụ tự khởi động cùng máy. Trỏ `GRADING_RUNNER_URL` đến `/grade` qua HTTPS trên mạng nội bộ. Cấp cùng thông tin xác thực và cấu hình bộ kiểm thử tương ứng ở hai đầu qua kho bí mật.
3. Chạy lệnh kiểm tra cấu hình bên dưới với cấu hình phát hành. Thêm `--probe-runner` khi máy chấm đã khởi động để kiểm tra kết nối và xác thực. Cả hai chế độ chỉ in tên cài đặt cần sửa và trạng thái. Với bản phát hành Windows, dùng `node --env-file=api.env dist/scripts/check-grading-integrations.js` từ thư mục Backend đã phát hành.

```sh
docker compose --env-file release.env run --rm --no-deps api node dist/scripts/check-grading-integrations.js
```

Sau khi mở dịch vụ, kiểm tra một cập nhật GitHub đã vào đúng phiên và chấm một bài thử có kết quả xác minh. Quản trị viên xem trạng thái tại **Vận hành & Cấu hình AI → Kho mã và máy chấm**.

Kiểm tra HTTPS, `/api/v1/health`, đăng nhập và tải lại trang ở cả ba vai trò, thư viện mẫu và ZIP, rồi kiểm tra email, OAuth GitHub, webhook, AI và grader bằng một lượt trên staging. Quay lui bằng cặp image digest trước đó nếu schema vẫn tương thích. Với thay đổi schema không tương thích, phục hồi bản sao lưu đã xác minh theo quy trình SQL Server.
