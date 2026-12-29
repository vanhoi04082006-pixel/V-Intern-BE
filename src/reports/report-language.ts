export const REPORT_LABELS = {
  progress: 'Tiến độ', performance: 'Hiệu suất', evaluation: 'Đánh giá',
  review: 'Đánh giá bài nộp', risk: 'Cảnh báo',
};

const statusLabels: Record<string,string> = {
  todo: 'Cần làm', doing: 'Đang làm', review: 'Chờ giảng viên duyệt', done: 'Đã hoàn thành',
  submitted: 'Đã nộp', pending: 'Đang chờ', queued: 'Đang chờ chấm', running: 'Đang chấm',
  passed: 'Đạt', failed: 'Gặp sự cố', completed: 'Đã hoàn tất', needs_changes: 'Cần sửa',
  approved: 'Đã duyệt', rejected: 'Chưa duyệt', rework: 'Cần làm lại', cancelled: 'Đã hủy',
  low: 'Thấp', medium: 'Trung bình', high: 'Cao',
  active: 'Đang diễn ra', planned: 'Đã lên kế hoạch', acceptance_ready: 'Đủ điều kiện duyệt',
  pending_instructor: 'Chờ giảng viên duyệt', ai_reviewed: 'Đã chấm sơ bộ',
};

export const reportStatus = (status: string | null | undefined, fallback = 'Chưa có thông tin') =>
  status ? statusLabels[status] ?? 'Chưa phân loại' : fallback;
