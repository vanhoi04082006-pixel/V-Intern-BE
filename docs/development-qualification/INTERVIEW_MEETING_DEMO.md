# Diễn tập tính năng phỏng vấn ngày 18/12/2026

Chuẩn bị một ứng viên tổng hợp và một phiên đang hoạt động trong môi trường cô lập. Dùng câu hỏi đã lưu để có thể mở meeting ngay cả khi dịch vụ sinh câu hỏi tạm dừng. Khi giới thiệu luồng giọng nói, kiểm tra riêng **Nghe câu hỏi** và **Thu âm câu trả lời**. Mỗi nút phụ thuộc một dịch vụ khác nhau.

| Bước trình bày | Kết quả cần quan sát |
|---|---|
| Mở phỏng vấn và chọn **Chuyển sang meeting** | Phiên giữ số lượt và đồng hồ đang chạy. Camera và microphone chỉ bật sau thao tác của người dùng. |
| Chấp thuận chính sách và chọn **Tham gia meeting** | Meeting chuyển sang hoạt động. Câu hỏi có bản chữ ngay trong khung meeting. |
| Chọn **Nghe câu hỏi** và **Bật camera xem trước** | Giọng đọc phát khi TTS khả dụng. Nếu trình duyệt yêu cầu xác nhận, dùng **Phát giọng đọc đã tải**. Camera hiện hình xem trước trên máy. |
| Chọn **Xin làm rõ câu hỏi** | Yêu cầu đi qua luồng làm rõ của phỏng vấn. Khi có phản hồi, nội dung nằm cạnh câu hỏi. |
| Thu âm một câu, chọn **Dừng và chép lời** | Bản chép lời xuất hiện trong ô trả lời. Có thể sửa một từ để thấy rõ bước kiểm tra của ứng viên. |
| Tải lại trang, sau đó chọn **Xác nhận và gửi câu trả lời** | Bản nháp khôi phục từ SQL. Thiết bị vẫn chờ người dùng bật lại. Chỉ khi bấm xác nhận, câu trả lời mới đi vào hội thoại. |
| Tạm dừng rồi tiếp tục | Meeting hiển thị đúng trạng thái sau khi tải lại. Đồng hồ phỏng vấn vẫn chạy trong lúc tạm dừng. |

Nếu một dịch vụ giọng nói đang offline, dùng phần còn khả dụng và nhập câu trả lời bằng chữ. Nếu meeting tắt trong cấu hình, dùng **Chuyển về chat** để trình bày luồng phỏng vấn hiện có. Tách riêng phần trình bày bằng văn bản với phần đã diễn tập thành công bằng giọng nói.

Fixture browser tại `test/support/meeting-browser-fixture.ts` dùng thiết bị Chromium giả lập, sóng âm tổng hợp và bản chép lời định sẵn trên SQL cô lập. Gọi đây là **demo kỹ thuật STT/TTS bằng fixture** nếu dùng kết quả đó để trình bày. Để trình bày nhận dạng và đọc tiếng Việt thật, cần diễn tập với speech runtime nội bộ và model đã được phê duyệt. Tham chiếu cấu hình trong `deploy/windows/INTERVIEW-SPEECH.md`.

Trước khi demo trên browser, đối chiếu `BUILD_ID` của Frontend với bản vừa diễn tập. Xác nhận câu hỏi có tiếng phát, nhập và gửi được cả khi thiếu STT, refresh giữ đúng bản nháp và thao tác xác nhận chỉ lưu một lần. Video phải quay từ build đã diễn tập. Các lần `SAFE_STOP` và video của build trước dùng để tra cứu lịch sử.
