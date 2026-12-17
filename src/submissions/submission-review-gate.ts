import { ConflictException } from '@nestjs/common';

/** No role or reviewer-supplied reason can bypass the persisted AI outcome. */
export function assertAcceptedCodeReview(headSha: string | null | undefined, review: { status: string; headSha: string } | undefined): void {
  if (!headSha || !review || review.status !== 'awaiting_instructor' || review.headSha !== headSha) {
    throw new ConflictException({ code: 'AI_REVIEW_REQUIRED', message: 'AI và kiểm thử phải đề xuất đạt cho đúng commit này trước khi giảng viên đánh giá. Không được duyệt thủ công để bỏ qua điều kiện này.' });
  }
}
