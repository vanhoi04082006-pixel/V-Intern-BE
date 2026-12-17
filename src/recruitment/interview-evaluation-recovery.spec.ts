import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { CareerRolesService } from '../career-roles/career-roles.service';
import { InterviewSession } from './entities/interview-session.entity';
import { InterviewService } from './interview.service';
import { RecruitmentService } from './recruitment.service';
import { RecruitmentEvaluationService } from './recruitment-evaluation.service';
import { INTERVIEW_EVALUATION_STALL_MS, isStalledEvaluation, nextEvaluationStartedAt, ownsEvaluation } from './interview-evaluation-lease';

function harness(ageMs = 700000) {
  let row: InterviewSession = Object.assign(new InterviewSession(), {
    id: 'session', userId: 'owner', status: 'evaluating', roleCode: 'backend',
    attemptNumber: 2, questionCount: 8, evaluationStartedAt: new Date(Date.now() - ageMs),
    updatedAt: new Date(Date.now() - ageMs), expiresAt: null,
  });
  const save = jest.fn(async (value: InterviewSession) => { row = { ...value }; return value; });
  const insert = jest.fn();
  const builder = { setLock: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), getOne: jest.fn(async () => ({ ...row })) };
  const repository = { createQueryBuilder: () => builder, findOne: jest.fn(async (): Promise<InterviewSession | null> => ({ ...row })) };
  const db = { getRepository: () => repository, transaction: async (work: (em: EntityManager) => unknown) => work({ getRepository: () => repository, save, insert, query: jest.fn(async () => []) } as unknown as EntityManager) } as unknown as DataSource;
  const interviews = new InterviewService({} as ConfigService, {} as RecruitmentService, db);
  const evaluator = new RecruitmentEvaluationService({} as AiService, {} as RecruitmentService, db, {} as CareerRolesService);
  return { interviews, evaluator, save, insert, builder, repository, row: () => row };
}

it('recovers an abandoned evaluation once on owner refresh without consuming an interview attempt or scoring', async () => {
  const h = harness();
  expect((await h.interviews.getOwn('owner', 'session')).status).toBe('evaluation_failed');
  expect((await h.interviews.getOwn('owner', 'session')).status).toBe('evaluation_failed');
  expect(h.row().attemptNumber).toBe(2);
  expect(h.save).toHaveBeenCalledTimes(1);
  expect(h.insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'evaluation.interrupted', targetId: 'session' }));
});

it('keeps a live evaluation in progress', async () => {
  const h = harness(10000);
  expect((await h.interviews.getOwn('owner', 'session')).status).toBe('evaluating');
  expect(h.save).not.toHaveBeenCalled();
});

it('does not recover or disclose another candidate session', async () => {
  const h = harness();
  await expect(h.interviews.getOwn('other', 'session')).rejects.toMatchObject({ status: 404 });
  expect(h.save).not.toHaveBeenCalled();
  expect(h.insert).not.toHaveBeenCalled();
});

it('rechecks the locked row rather than overwriting a concurrently completed evaluation', async () => {
  const h = harness();
  h.builder.getOne.mockImplementation(async () => ({ ...h.row(), status: 'completed' as const }));
  expect((await h.interviews.getOwn('owner', 'session')).status).toBe('completed');
  expect(h.save).not.toHaveBeenCalled();
});

it('does not let a stale evaluator failure reset the replacement evaluator', async () => {
  const h = harness();
  const stale = { ...h.row(), evaluationStartedAt: new Date(h.row().evaluationStartedAt!.getTime() - 1) };
  await h.evaluator['markEvaluationFailed'](stale);
  expect(h.row().status).toBe('evaluating');
  expect(h.save).not.toHaveBeenCalled();
});

it('rejects a stale successful evaluator before changing a result, profile or notification', async () => {
  const h = harness();
  const stale = { ...h.row(), evaluationStartedAt: new Date(h.row().evaluationStartedAt!.getTime() - 1) };
  h.repository.findOne.mockResolvedValueOnce(null);
  await expect(h.evaluator['persistEvaluation'](stale, {
    technicalScore: 90, softSkillScore: 80, criteria: [], strengths: [], weaknesses: [],
    feedback: 'Synthetic', recommendedRole: null,
  }, null, 'fixture', {})).rejects.toMatchObject({ response: expect.objectContaining({ code: 'AI_EVALUATION_FAILED' }) });
  expect(h.save).not.toHaveBeenCalled();
  expect(h.insert).not.toHaveBeenCalled();
});

it('uses strictly increasing persisted claims across equal or reversed host clock readings', () => {
  expect(nextEvaluationStartedAt(new Date(2000), 2000).getTime()).toBe(2001);
  expect(nextEvaluationStartedAt(new Date(2000), 1000).getTime()).toBe(2001);
  expect(nextEvaluationStartedAt(null, 1000).getTime()).toBe(1000);
});

it('never accepts a missing claim or another session as an evaluation owner', () => {
  const row = harness().row();
  expect(ownsEvaluation(row, row)).toBe(true);
  expect(ownsEvaluation(row, { ...row, evaluationStartedAt: null })).toBe(false);
  expect(ownsEvaluation(row, { ...row, id: 'another' })).toBe(false);
});

it('handles the exact abandonment boundary, legacy timestamps and non-evaluating terminal states', () => {
  const row = harness().row(), now = Date.now();
  expect(isStalledEvaluation({ ...row, evaluationStartedAt: new Date(now - INTERVIEW_EVALUATION_STALL_MS) }, now)).toBe(true);
  expect(isStalledEvaluation({ ...row, evaluationStartedAt: new Date(now - INTERVIEW_EVALUATION_STALL_MS + 1) }, now)).toBe(false);
  expect(isStalledEvaluation({ ...row, evaluationStartedAt: null, updatedAt: new Date(now - INTERVIEW_EVALUATION_STALL_MS) }, now)).toBe(true);
  expect(isStalledEvaluation({ ...row, evaluationStartedAt: new Date('invalid') }, now)).toBe(false);
  expect(isStalledEvaluation({ ...row, status: 'completed' }, now)).toBe(false);
});
