// Nội quy mẫu do V-INTERN biên soạn dựa trên thực hành làm việc nhóm và bảo mật.
// https://docs.github.com/en/pull-requests/collaborating-with-pull-requests
// https://docs.github.com/en/code-security/secret-scanning/introduction/about-secret-scanning
export const orientationExample = {
  rules: [
    '1. Đọc yêu cầu, tiêu chí hoàn thành và hạn nộp trước khi bắt đầu. Hỏi giảng viên khi yêu cầu chưa rõ.',
    '2. Báo sớm khi có trở ngại hoặc nguy cơ trễ hạn. Nêu việc đã làm, phần còn thiếu và kế hoạch tiếp theo.',
    '3. Làm bài trên nhánh riêng. Khi mở Pull Request, ghi rõ nhiệm vụ, phần thay đổi và cách đã kiểm thử.',
    '4. Xử lý góp ý trên bài nộp và cập nhật cùng Pull Request theo hướng dẫn của giảng viên.',
    '5. Không đưa mật khẩu, khóa truy cập hoặc cấu hình chứa bí mật vào kho mã hay nhóm chat. Nếu lỡ lộ, báo ngay và yêu cầu thu hồi hoặc đổi khóa.',
    '6. Chỉ dùng dữ liệu thử hoặc dữ liệu đã được phép. Không chia sẻ hồ sơ cá nhân và tài liệu nội bộ ra ngoài phạm vi dự án.',
    '7. Tôn trọng đồng đội. Góp ý vào bài làm và nêu ví dụ cụ thể để người nhận có thể sửa.',
    '8. Ghi rõ nguồn thư viện, tài liệu hoặc mã tham khảo. Kiểm tra và hiểu phần được công cụ hỗ trợ trước khi nộp.',
    '9. Báo giảng viên khi phát hiện lỗi làm sai dữ liệu hoặc ảnh hưởng đến nhóm. Ghi lại cách tái hiện bằng dữ liệu thử.',
    '10. Khi kết thúc, bàn giao mã nguồn, cách chạy và các việc còn dở qua kênh của dự án.',
  ].join('\n'),
  questions: [
    { text: 'Yêu cầu của nhiệm vụ chưa rõ. Bạn làm gì trước?', options: ['Đoán rồi làm hết', 'Đọc tiêu chí và hỏi giảng viên về phần chưa rõ', 'Đợi đến hạn rồi báo'], answer: 1 },
    { text: 'Bạn nhận thấy có thể nộp trễ. Cách xử lý phù hợp là gì?', options: ['Báo sớm và nêu trở ngại cùng kế hoạch', 'Chờ đến khi quá hạn', 'Đánh dấu đã hoàn thành'], answer: 0 },
    { text: 'Một Pull Request nộp bài nên có thông tin nào?', options: ['Chỉ có tiêu đề', 'Chỉ liệt kê tên tệp', 'Nhiệm vụ, thay đổi và cách đã kiểm thử'], answer: 2 },
    { text: 'Giảng viên yêu cầu sửa bài đã nộp. Bạn làm gì?', options: ['Bỏ qua góp ý', 'Đọc góp ý, sửa và cập nhật bài theo hướng dẫn', 'Mở nhiều bài nộp giống nhau'], answer: 1 },
    { text: 'Bạn lỡ đẩy khóa truy cập lên kho mã. Việc nào cần làm ngay?', options: ['Báo sự cố và yêu cầu thu hồi hoặc đổi khóa', 'Chỉ xóa dòng đó trong lần lưu kế tiếp', 'Gửi khóa cho cả nhóm để kiểm tra'], answer: 0 },
    { text: 'Cần minh họa một lỗi liên quan đến hồ sơ người dùng. Nên dùng dữ liệu nào?', options: ['Chụp toàn bộ hồ sơ thật', 'Dùng dữ liệu thật rồi đăng công khai', 'Dùng dữ liệu thử không chứa thông tin cá nhân'], answer: 2 },
    { text: 'Bạn không đồng ý với thay đổi của đồng đội. Bạn phản hồi thế nào?', options: ['Chỉ rõ trường hợp gặp lỗi và đề xuất cách sửa', 'Chỉ trích người làm', 'Âm thầm xóa phần của bạn ấy'], answer: 0 },
    { text: 'Công cụ hỗ trợ sinh ra một đoạn mã. Trước khi nộp bạn cần làm gì?', options: ['Nộp ngay vì công cụ đã viết', 'Hiểu, kiểm thử và ghi nguồn tham khảo khi có', 'Bỏ hết kiểm thử để tiết kiệm thời gian'], answer: 1 },
    { text: 'Bạn phát hiện lỗi có thể lưu sai dữ liệu. Bạn nên báo thế nào?', options: ['Đợi người dùng báo trước', 'Sửa dữ liệu thật để minh họa', 'Báo giảng viên và ghi cách tái hiện với dữ liệu thử'], answer: 2 },
    { text: 'Khi kết thúc thực tập, nội dung bàn giao nào giúp nhóm tiếp tục được?', options: ['Mã nguồn, cách chạy và danh sách việc còn dở', 'Chỉ báo qua tin nhắn rằng đã xong', 'Chỉ gửi ảnh giao diện'], answer: 0 },
  ],
};
