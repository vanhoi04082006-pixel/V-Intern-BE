import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { lockActiveAdmin } from '../rbac/active-admin';

export const EVALUATION_STREAMS = ['attempts', 'agents', 'aiRuns', 'inferenceReceipts'] as const;
export function evaluationPage(raw: unknown) {
  const invalid = (): never => { throw new BadRequestException('INTERVIEW_EVALUATION_PAGE_INVALID'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const query = raw as Record<string, unknown>, stream = query.stream ?? 'attempts', page = query.page ?? '1', size = query.pageSize ?? '25';
  if (Object.keys(query).some(key => !['stream', 'page', 'pageSize'].includes(key)) ||
    typeof stream !== 'string' || !(EVALUATION_STREAMS as readonly string[]).includes(stream) ||
    typeof page !== 'string' || !/^[1-9]\d{0,6}$/.test(page) || typeof size !== 'string' || !['10', '25', '50', '100'].includes(size)) invalid();
  return { stream: stream as typeof EVALUATION_STREAMS[number], page: Number(page), pageSize: Number(size) };
}

@Injectable()
export class InterviewEvaluationOperations {
  constructor(private readonly db: DataSource) {}
  async detail(actor: string, id: string, raw: unknown) {
    const filter = evaluationPage(raw);
    return this.db.transaction('SERIALIZABLE', async em => {
      await lockActiveAdmin(em, actor, 'settings.read');
      const [row] = await em.query(`SELECT s.id,s.userId,s.roleCode,s.status,s.attemptNumber interviewAttemptNumber,
        s.createdAt,s.submittedAt,s.evaluationStartedAt startedAt,s.evaluatedAt completedAt,
        latest.errorCode,lastRun.id lastAiRunId,lastRun.provider,lastRun.model,
        CAST(CASE WHEN s.evaluationStartedAt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM interview_evaluation_attempts a WHERE a.sessionId=s.id) THEN 1 ELSE 0 END AS bit) legacyHistory
        FROM interview_sessions s
        OUTER APPLY(SELECT TOP(1) errorCode FROM interview_evaluation_attempts a WHERE a.sessionId=s.id ORDER BY a.attemptNumber DESC) latest
        OUTER APPLY(SELECT TOP(1) r.id,r.provider,r.model FROM interview_evaluation_attempts a
          JOIN interview_evaluation_ai_links l ON l.attemptId=a.id JOIN ai_runs r ON r.id=l.aiRunId
          WHERE a.sessionId=s.id ORDER BY r.startedAt DESC,r.id DESC) lastRun
        WHERE s.id=@0`, [id]);
      if (!row) throw new NotFoundException('Interview evaluation job not found.');
      row.errorCode = typeof row.errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(row.errorCode) ? row.errorCode : null;
      const runs = 'SELECT l.aiRunId FROM interview_evaluation_ai_links l JOIN interview_evaluation_attempts a ON a.id=l.attemptId WHERE a.sessionId=@0';
      const definitions = {
        attempts: { from: 'interview_evaluation_attempts', where: 'sessionId=@0', columns: 'id,attemptNumber,status,generation,startedAt,deadlineAt,completedAt,errorCode', order: 'attemptNumber DESC,id DESC' },
        agents: { from: 'agent_runs', where: "TRY_CONVERT(uniqueidentifier,JSON_VALUE(inputJson,'$.businessJobId'))=@0", columns: 'id,agentId,status,attempts,errorCode,createdAt,updatedAt,deadlineAt,executionId', order: 'createdAt DESC,id DESC' },
        aiRuns: { from: 'ai_runs', where: `id IN(${runs})`, columns: 'id,feature,provider,model,status,errorCode,startedAt,completedAt,executionId', order: 'startedAt DESC,id DESC' },
        inferenceReceipts: { from: 'ai_local_jobs', where: `aiRunId IN(${runs})`, columns: 'id,aiRunId,requestId,feature,agentId,model,status,errorCode,createdAt,startedAt,completedAt', order: 'createdAt DESC,id DESC' },
      };
      const totals: Record<string, number> = {};
      for (const [name, definition] of Object.entries(definitions)) {
        const [count] = await em.query(`SELECT COUNT_BIG(*) total FROM ${definition.from} WHERE ${definition.where}`, [id]);
        totals[name] = Number(count.total);
      }
      const selected = definitions[filter.stream];
      const items = await em.query(`SELECT ${selected.columns} FROM ${selected.from} WHERE ${selected.where}
        ORDER BY ${selected.order} OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`, [id, (filter.page - 1) * filter.pageSize, filter.pageSize]);
      return { job: row, history: { items, total: totals[filter.stream], totals, ...filter },
        scope: 'Persisted observed evaluation attempts and correlations. Missing legacy history is not reconstructed. Technical evaluation attempts are distinct from interview attempts. Latest observed model does not prove current inference availability.' };
    });
  }
}
