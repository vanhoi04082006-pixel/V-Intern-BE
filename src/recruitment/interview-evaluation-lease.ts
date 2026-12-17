import type { InterviewSession } from './entities/interview-session.entity';

// AiExecutionService caps a root execution at600000ms. A further60s reserve
// allows its error/commit path to settle before an owner explicitly recovers.
// This is an abandonment boundary, not an automatic replay or hiring decision.
export const INTERVIEW_EVALUATION_STALL_MS = 660000;

export function nextEvaluationStartedAt(previous: Date | null, now = Date.now()): Date {
  // The existing durable datetime2 field is the claim generation. Strictly
  // increase it under the session lock even if the host clock moves backwards.
  const prior = previous?.getTime();
  return new Date(Math.max(now, Number.isFinite(prior) ? prior! + 1 : now));
}

export function ownsEvaluation(current: InterviewSession, claimed: InterviewSession): boolean {
  const generation = claimed.evaluationStartedAt?.getTime();
  return current.id === claimed.id && current.status === 'evaluating' &&
    Number.isFinite(generation) && current.evaluationStartedAt?.getTime() === generation;
}

export function isStalledEvaluation(session: InterviewSession, now = Date.now()): boolean {
  const started = (session.evaluationStartedAt ?? session.updatedAt)?.getTime();
  return session.status === 'evaluating' && Number.isFinite(started) &&
    now - started! >= INTERVIEW_EVALUATION_STALL_MS;
}
