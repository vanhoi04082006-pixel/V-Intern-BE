# Cấp tài khoản qua tuyển dụng

Ứng viên nộp hồ sơ tại cổng ứng tuyển và xác minh email. Với đợt đã công bố quy chuẩn CV, ứng viên cần đạt ngưỡng sàng lọc trước khi giữ chỗ. Khi lịch phỏng vấn xác nhận thành công, backend cấp tài khoản mới và xếp email đăng nhập để gửi ngay. Tài khoản sinh viên đã tồn tại dùng lại thông tin đăng nhập của mình.

Admin có thể cấp tài khoản bằng API quản lý người dùng theo quyền `users.create`. Đường dẫn `/register` và endpoint `POST /api/v1/auth/register` đã được gỡ.
