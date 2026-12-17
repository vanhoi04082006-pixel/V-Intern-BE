import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

const states = ['queued','waiting_ai','running', 'awaiting_instructor', 'needs_changes', 'inconclusive', 'failed','cancelled'] as const;
export function reviewHistoryPage(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Invalid code review history filters.');
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !['page', 'pageSize', 'status'].includes(key)) ||
      Object.values(input).some(value => value !== undefined && typeof value !== 'string')) throw new BadRequestException('Invalid code review history filters.');
  const page = input.page ?? '1', pageSize = input.pageSize ?? '25', status = input.status ?? null;
  if (!/^[1-9]\d{0,6}$/.test(String(page)) || !['10', '25', '50', '100'].includes(String(pageSize)) ||
      status !== null && !(states as readonly unknown[]).includes(status)) throw new BadRequestException('Use a bounded page and known review status.');
  return { page: Number(page), pageSize: Number(pageSize), status: status as typeof states[number] | null };
}

/** The caller must authorize the submission through the existing task/reviewer domain authority first. */
export async function codeReviewHistory(db: Pick<DataSource, 'query'>, submissionId: string, raw: unknown) {
  const { page, pageSize, status } = reviewHistoryPage(raw);
  const filter = 'r.submissionId=@0 AND (@1 IS NULL OR r.status=@1)';
  const [count] = await db.query(`SELECT COUNT_BIG(*) total FROM submission_code_reviews r WHERE ${filter}`, [submissionId, status]);
  const total = Number(count?.total);
  if (!Number.isSafeInteger(total) || total < 0) throw Error('CODE_REVIEW_HISTORY_TOTAL_UNAVAILABLE');
  const items = await db.query(`SELECT r.id,r.submissionId,r.headSha,r.status,r.errorCode,r.aiRunId,r.rubricVersion,r.promptVersion,
    r.createdAt,r.completedAt,a.model,a.provider
    FROM submission_code_reviews r LEFT JOIN ai_runs a ON a.id=r.aiRunId WHERE ${filter}
    ORDER BY r.createdAt DESC,r.id DESC OFFSET @2 ROWS FETCH NEXT @3 ROWS ONLY`, [submissionId, status, (page - 1) * pageSize, pageSize]);
  return { submissionId, items, total, page, pageSize,
    scope: 'All persisted code-review records for the authorized submission, paged from SQL. Creation is the recorded reservation time; absent stage/heartbeat/attempt history remains unknown. Results do not constitute a confirmed instructor grade.' };
}
