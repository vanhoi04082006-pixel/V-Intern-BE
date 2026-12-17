import { SubmissionsService } from './submissions.service';
import type { ReviewSubmissionDto } from './submission.dto';

function fixture(status: string | null, options: { headSha?: string; reviewSha?: string; reviewerScore?: number; admin?: boolean } = {}) {
  const headSha = options.headSha ?? 'a'.repeat(40);
  const submission = { id: 'submission', taskId: 'task', internId: 'student', status: 'submitted', headSha };
  const task = { id: 'task', projectId: 'project', sprintId: null, assigneeId: 'student', status: 'review', version: 2 };
  const writes = jest.fn();
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM projects')) return [{ mentorId: 'mentor' }];
    if (sql.includes('FROM task_submissions')) return [{ ...submission }];
    if (sql.includes('FROM submission_code_reviews')) {
      if (sql.includes("status IN('queued'")) return status && ['queued', 'waiting_ai', 'running'].includes(status) ? [{ id: 'review' }] : [];
      return status ? [{ id: 'review', status, headSha: options.reviewSha ?? headSha }] : [];
    }
    if (sql.startsWith('UPDATE task_submissions')) {
      writes(sql); submission.status = String(params[1]);
    }
    return [];
  });
  const em = { query, getRepository: () => ({ findOne: async () => task, find: async () => [] }), save: writes, insert: writes, create: (_entity: unknown, value: unknown) => value };
  const github = { assertFresh: jest.fn(async () => undefined) };
  const participation = { lockScope: jest.fn(), synchronize: jest.fn(async () => null) };
  const deps = [{ query, transaction: async (work: (manager: typeof em) => Promise<unknown>) => work(em) }, { getOneDetailed: async () => task }, { hasRole: async () => options.admin ?? false }, github, participation] as unknown as ConstructorParameters<typeof SubmissionsService>;
  const service = new SubmissionsService(...deps);
  const score = options.reviewerScore ?? 90;
  // Simulates a stale client sending the retired override field directly.
  const dto = { rubric: { functional: score, quality: score, testing: score, errors: score, security: score, dod: score }, feedback: 'Nhận xét rõ ràng có bằng chứng.', taskVersion: 2, overrideReason: 'Không được dùng lý do này để bỏ qua kết quả AI.' } as ReviewSubmissionDto;
  return { run: () => service.review(submission.id, dto, { actorId: options.admin ? 'admin' : 'mentor' }), writes, participation, github };
}

it.each([null, 'failed', 'cancelled', 'inconclusive', 'needs_changes'])('rejects manual override before AI acceptance (%s) without domain mutations', async status => {
  const f = fixture(status);
  await expect(f.run()).rejects.toMatchObject({ status: 409, response: { code: 'AI_REVIEW_REQUIRED' } });
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.participation.synchronize).not.toHaveBeenCalled();
});
it.each(['queued', 'waiting_ai', 'running'])('blocks confirmation during %s even with override text', async status => {
  const f = fixture(status);
  await expect(f.run()).rejects.toMatchObject({ status: 409 });
  expect(f.writes).not.toHaveBeenCalled();
});
it('does not let Admin bypass the AI gate', async () => {
  const f = fixture('failed', { admin: true });
  await expect(f.run()).rejects.toMatchObject({ status: 409, response: { code: 'AI_REVIEW_REQUIRED' } });
  expect(f.writes).not.toHaveBeenCalled();
});
it('requires AI acceptance before a human can return a pending submission too', async () => {
  const f = fixture('inconclusive', { reviewerScore: 30 });
  await expect(f.run()).rejects.toMatchObject({ status: 409, response: { code: 'AI_REVIEW_REQUIRED' } });
  expect(f.writes).not.toHaveBeenCalled();
});
it.each([{ headSha: '' }, { reviewSha: 'b'.repeat(40) }])('rejects missing or stale commit evidence: %j', async options => {
  const f = fixture('awaiting_instructor', options);
  await expect(f.run()).rejects.toMatchObject({ status: 409, response: { code: 'AI_REVIEW_REQUIRED' } });
  expect(f.writes).not.toHaveBeenCalled();
});
it.each([90, 30])('permits an authorized instructor decision after AI accepted the same commit (%i)', async reviewerScore => {
  const f = fixture('awaiting_instructor', { reviewerScore });
  await expect(f.run()).resolves.toMatchObject({ status: reviewerScore >= 70 ? 'approved' : 'rework' });
  expect(f.github.assertFresh).toHaveBeenCalledTimes(1);
});
