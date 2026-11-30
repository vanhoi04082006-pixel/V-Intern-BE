# Email trường trong hồ sơ CV mới

`POST /applications` nhận full email dạng `<mã-số>@lachong.edu.vn`. Local part là 1–64 chữ số ASCII, giữ số 0 đầu; không tự suy mã sinh viên có tồn tại. DTO và service đều kiểm tra trước SQL/file/mail, chặn domain giả, subdomain, plus-address, chữ cái và Unicode digits. API shape `email` không đổi, domain được normalize lowercase.

FE chỉ cho nhập phần mã, hiển thị suffix cố định và hướng dẫn mở Outlook bằng email trường. SMTP sender vẫn là cấu hình hiện hữu; người nhận dùng Outlook không cần thay transport/OAuth.

Giới hạn chỉ áp dụng nộp CV mới. Hồ sơ cũ vẫn verify, request-access, bổ sung CV, nhận lịch và phục hồi chứng danh theo email đã lưu. Không migration/backfill, không đổi login hoặc tài khoản admin/giảng viên. Quyền sở hữu mailbox vẫn được xác minh bằng token email; format đúng chưa chứng minh mailbox tồn tại.

Regression gồm DTO/service, dẫn xuất địa chỉ FE, primary/classic submit và SQL fixtures; test sử dụng local mail/disabled workers, không gửi tới mailbox trường thật.
