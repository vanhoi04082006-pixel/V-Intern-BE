# Thu thập bằng chứng và phạm vi chấm task

## Tệp trong repo và tệp đã được đọc

Snapshot GitHub được gắn với head/base SHA đã xác thực. Danh sách `evidence.files` chỉ chứa nội dung đã đọc qua giới hạn loại tệp, credential filter, UTF-8 và byte budget. File bị lọc, chưa đọc được hoặc bị cắt bớt không đồng nghĩa không tồn tại trong repository.

Collector nhận log văn bản `.log` trong cây `evidence/`, ngoài các định dạng source/tài liệu đã hỗ trợ. Chỉ các thành phần đường dẫn đơn giản được nhận; không mở rộng mọi log ứng dụng. Các giới hạn 30.000 byte/file, 150.000 byte tổng, 20 file, kiểm tra secret và SHA/freshness vẫn áp dụng. `.txt` là định dạng evidence văn bản được hỗ trợ từ trước.

Logs, manifests và `commands.json` có thể cung cấp đầy đủ stdout/stderr cho việc review tài liệu nhưng vẫn là dữ liệu do người nộp cung cấp. Không xem đó là bằng chứng execution đã xác thực, không thực thi code trong LLM hoặc trên host backend.

## Chỉ chấm yêu cầu của nhiệm vụ hiện tại

Prompt `code-review-v5` yêu cầu mỗi finding là một thiếu sót thực tế của task hiện tại. Với task đọc hợp đồng/chạy starter, TODO và public test đỏ có thể là trạng thái được đề yêu cầu ghi nhận. Không nâng chúng thành lỗi critical chỉ vì một task triển khai sau này sẽ yêu cầu code hoàn chỉnh. Không viết finding có điều kiện kiểu “nếu nhiệm vụ yêu cầu implement”.

Thông tin collector không đọc được file phải được ghi là giới hạn kiểm tra, không được tự khẳng định file không tồn tại. Thiếu cấu hình protected runner không tự nó là lỗi code của sinh viên.

## Ranh giới execution giữ nguyên

Backend vẫn chỉ coi kết quả signed protected runner có binding đúng repository, task, spec hash, suite digest và commit là kiểm thử tin cậy. Không đổi `not_configured` thành `completed`, không tăng điểm hoặc xóa findings/limitations sau khi model trả về nhằm đạt kết quả mong muốn.

Thiếu runner/suite: một bài không có lỗi thực tế vẫn `inconclusive`, chưa được đề xuất đạt. Nếu có lỗi thực tế được chứng minh trong phạm vi task, bài vẫn có thể `needs_changes` dù execution chưa khả dụng. Các test của reviewDecision tiếp tục kiểm tra cả hai trường hợp.

Runner hiện có cần suite được người vận hành duyệt và seal riêng cho **task cụ thể**. Suite task Notes hoặc suite kiểm implementation toàn bộ dự án không được gán cho task chỉ đọc starter của MINI-BLOG-V1. Tạo chữ ký trong repo sinh viên hoặc dùng kết quả unit test host thay cho runner đều không đáp ứng hợp đồng này.

Review cũ được giữ làm lịch sử. Sửa collector/prompt không tự sửa điểm, không tự nộp lại hoặc chấm lại bài thật. Người học nộp bản cập nhật trên PR; nếu muốn verified execution cho task này, vận hành phải chuẩn bị đúng suite và worker cách ly trước khi đánh giá lại.
