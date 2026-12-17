import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type { InterviewSession } from './entities/interview-session.entity';
import { INTERVIEW_EVALUATION_STALL_MS } from './interview-evaluation-lease';

export interface EvaluationAttempt { id: string; sessionId: string; generation: Date }
const lost = () => new ConflictException({ code: 'INTERVIEW_EVALUATION_LEASE_LOST', message: 'Evaluation ownership changed.' });

/** Caller owns the existing session row lock and has just persisted its claim. */
export async function beginEvaluationAttempt(em: EntityManager, session: InterviewSession): Promise<EvaluationAttempt> {
  if (session.status !== 'evaluating' || !session.evaluationStartedAt) throw lost();
  const [row]: Array<{ id: string; status: string }> = await em.query(`
    IF NOT EXISTS(SELECT 1 FROM interview_evaluation_attempts WHERE sessionId=@0 AND generation=CONVERT(datetime2,@1,127))
      INSERT INTO interview_evaluation_attempts(id,sessionId,attemptNumber,generation,status,deadlineAt)
        SELECT @2,@0,COALESCE(MAX(attemptNumber),0)+1,CONVERT(datetime2,@1,127),'running',DATEADD(millisecond,@3,CONVERT(datetime2,@1,127))
        FROM interview_evaluation_attempts WHERE sessionId=@0;
    SELECT id,status FROM interview_evaluation_attempts WHERE sessionId=@0 AND generation=CONVERT(datetime2,@1,127)`,
  [session.id, session.evaluationStartedAt.toISOString(), randomUUID(), INTERVIEW_EVALUATION_STALL_MS]);
  if (!row || row.status !== 'running') throw lost();
  return { id: row.id, sessionId: session.id, generation: session.evaluationStartedAt };
}

/** All journal transitions share the locked domain transaction. Legacy claims have no invented attempt. */
export async function finishEvaluationAttempt(em: EntityManager, session: InterviewSession,
  status: 'completed' | 'failed' | 'interrupted' | 'cancelled', errorCode: string | null = null, required = false) {
  const code = errorCode && /^[A-Z][A-Z0-9_]{0,63}$/.test(errorCode) ? errorCode : errorCode ? 'AI_EVALUATION_FAILED' : null;
  const rows: Array<{ id: string }> = await em.query(`UPDATE interview_evaluation_attempts
    SET status=@2,completedAt=SYSUTCDATETIME(),errorCode=@3 OUTPUT inserted.id
    WHERE sessionId=@0 AND generation=CONVERT(datetime2,@1,127) AND status='running'`, [session.id, session.evaluationStartedAt?.toISOString() ?? null, status, code]);
  if (required && rows.length !== 1) throw lost();
}

export async function assertEvaluationAttempt(em: EntityManager, attempt: EvaluationAttempt) {
  // Session lock first, matching claim/completion/recovery lock order.
  const rows: unknown[] = await em.query(`SELECT s.id FROM interview_sessions s WITH(UPDLOCK,HOLDLOCK)
    JOIN interview_evaluation_attempts a ON a.sessionId=s.id AND a.generation=s.evaluationStartedAt
    WHERE s.id=@0 AND s.status='evaluating' AND s.evaluationStartedAt=CONVERT(datetime2,@1,127) AND a.id=@2
      AND a.status='running' AND a.deadlineAt>SYSUTCDATETIME()`, [attempt.sessionId, attempt.generation.toISOString(), attempt.id]);
  if (rows.length !== 1) throw lost();
}

/** Awaited before dispatch; all decision/final runs link without copying private prompts. */
export async function linkEvaluationRun(db: DataSource, attempt: EvaluationAttempt, aiRunId: string) {
  await db.transaction(async em => {
    await assertEvaluationAttempt(em, attempt);
    await em.query(`IF NOT EXISTS(SELECT 1 FROM interview_evaluation_ai_links WITH(UPDLOCK,HOLDLOCK) WHERE attemptId=@0 AND aiRunId=@1)
      INSERT INTO interview_evaluation_ai_links(attemptId,aiRunId) VALUES(@0,@1)`, [attempt.id, aiRunId]);
  });
}
