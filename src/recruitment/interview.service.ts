import { assertCurrentQuestion } from './conversation-policy';
import { isStalledEvaluation } from './interview-evaluation-lease';
import { finishEvaluationAttempt } from './interview-evaluation-journal';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';
import { isDeadlockViolation } from '../common/utils/db-errors';
import { AuditLog } from '../audit/entities/audit-log.entity';
import {
  INTERVIEW_ANSWER_MAX_LENGTH,
  INTERVIEW_ANSWER_MIN_LENGTH,
  INTERVIEW_QUESTION_TOTAL,
  RECRUITMENT_INTERVIEW_DURATION_MINUTES_DEFAULT,
} from './recruitment.constants';
import { InterviewAnswer } from './entities/interview-answer.entity';
import { InterviewSession } from './entities/interview-session.entity';
import { InterviewSessionQuestion } from './entities/interview-session-question.entity';
import { RecruitmentProfile } from './entities/recruitment-profile.entity';
import { InterviewQuestion } from './entities/interview-question.entity';
import {
  InterviewSessionStatus,
  canTransitionInterviewSession,
} from './interview-status.machine';
import {
  QuestionPoolInsufficientError,
  selectSessionQuestions,
} from './question-selection';
import { RecruitmentService, RecruitmentResultResponse, toResultResponse } from './recruitment.service';
import { RecruitmentResult } from './entities/recruitment-result.entity';
import {
  RecruitmentProfileStatus,
  canTransitionRecruitmentProfile,
} from './recruitment-status.machine';

/** Sanitized question delivery (spec 42) — rubric NEVER included. */
export interface SanitizedSessionQuestion {
  id: string;
  position: number;
  category: 'technical' | 'soft';
  difficulty: string;
  prompt: string;
  answered: boolean;
  answeredAt: Date | null;
  answerText: string | null;
}

export interface SanitizedSessionView {
  id: string;
  roleCode: string;
  status: InterviewSessionStatus;
  startedAt: Date | null;
  expiresAt: Date | null;
  submittedAt: Date | null;
  attemptNumber: number;
  questionCount: number;
  serverNow: string;
  secondsRemaining: number | null;
}
type StartInterviewResponse = { session: SanitizedSessionView; questions: SanitizedSessionQuestion[] };

export type EvaluationFn = (
  sessionId: string,
  ctx: { actorId?: string | null; ip?: string | null; userAgent?: string | null },
) => Promise<{ status: InterviewSessionStatus; result: RecruitmentResultResponse | null; errorCode?: string }>;

const conflict = (
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ConflictException =>
  new ConflictException({ statusCode: 409, code, message, ...(details ? { details } : {}) });

@Injectable()
export class InterviewService {
  constructor(
    private readonly config: ConfigService,
    private readonly recruitmentService: RecruitmentService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** The principal is the only scope; neither prompts nor private rubrics leave this API. */
  async history(userId: string, query: { page: number; pageSize: number }) {
    const [sessions, total] = await this.dataSource.getRepository(InterviewSession).findAndCount({
      where: { userId },
      order: { attemptNumber: 'DESC', id: 'ASC' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    const results = sessions.length ? await this.dataSource.getRepository(RecruitmentResult).find({
      where: { sessionId: In(sessions.map(s => s.id)) },
    }) : [];
    const resultBySession = new Map(results.map(r => [r.sessionId.toLowerCase(), r]));
    const cancelledIds = sessions.filter(s => s.status === 'cancelled').map(s => s.id);
    const fullscreenEnds = cancelledIds.length ? await this.dataSource.getRepository(AuditLog).find({
      select: { targetId: true },
      where: { actorId: userId, targetType: 'interview_session', targetId: In(cancelledIds), action: 'interview.fullscreen.limit_exceeded' },
    }) : [];
    const fullscreenCancelled = new Set(fullscreenEnds.map(event => event.targetId?.toLowerCase()));
    return {
      items: sessions.map(s => {
        const result = resultBySession.get(s.id.toLowerCase());
        return {
          id: s.id, roleCode: s.roleCode, status: s.status, attemptNumber: s.attemptNumber,
          startedAt: s.startedAt, submittedAt: s.submittedAt, evaluatedAt: s.evaluatedAt,
          questionCount: s.questionCount, result: result ? toResultResponse(result) : null,
          ...(fullscreenCancelled.has(s.id.toLowerCase()) ? { endReason: 'FULLSCREEN_DEPARTURE_LIMIT' } : {}),
        };
      }),
      total,
    };
  }

  /**
   * POST /recruitment/me/interviews — start (create + activate) a session.
   * ONE transaction: profile row lock → policy gate → pool check → session
   * + 8 immutable snapshots → attempt counter + audit (spec 15/19/57).
   */
  async start(
    userId: string,
    ctx: { actorId?: string | null; ip?: string | null; userAgent?: string | null },
  ): Promise<{ session: SanitizedSessionView; questions: SanitizedSessionQuestion[] }> {
    const durationMinutes = this.durationMinutes();
    const outcome = await this.dataSource.transaction<StartInterviewResponse | { blocked: { code: string; message: string } }>(async (em) => {
      const admission = await this.recruitmentService.admissions.entry(em,userId,true);
      // CV, when present, is locked first; then the profile serializes concurrent starts.
      const profile = await em
        .getRepository(RecruitmentProfile)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .where('p.userId = :userId', { userId })
        .getOne();
      if (!profile) {
        throw conflict('RECRUITMENT_ROLE_REQUIRED', 'Select a recruitment role before starting an interview.');
      }
      if (profile.status === 'passed') {
        throw conflict('RECRUITMENT_ALREADY_PASSED', 'Recruitment already passed.');
      }
      if (profile.status === 'evaluation_pending') {
        throw conflict(
          'INTERVIEW_ALREADY_IN_PROGRESS',
          'An evaluation is pending — the interview cannot be restarted.',
        );
      }
      if (!profile.selectedRole) {
        throw conflict('RECRUITMENT_ROLE_REQUIRED', 'Select a recruitment role before starting an interview.');
      }

      // (2) An ACTIVE session blocks a new one; a dead one (expired/
      // cancelled) allows a fresh attempt under the same policy.
      if (profile.currentInterviewSessionId) {
        const current = await em.getRepository(InterviewSession).findOne({
          where: { id: profile.currentInterviewSessionId },
        });
        if (current && (current.status === 'created' || current.status === 'in_progress')) {
          throw conflict('INTERVIEW_ALREADY_IN_PROGRESS', 'An interview session is already active.', {
            sessionId: current.id,
          });
        }
        if (current && current.status === 'submitted') {
          // Session awaiting evaluation (stuck state from a crash): the
          // controlled retry endpoint owns recovery — never a new attempt.
          throw conflict(
            'INTERVIEW_ALREADY_IN_PROGRESS',
            'The previous submission is still awaiting evaluation.',
            { sessionId: current.id },
          );
        }
      }

      const admissionNow = this.recruitmentService.admissions.now();
      if (admission) {
        const phase = this.recruitmentService.admissions.phase(admission,admissionNow);
        if (phase === 'no_show') {
          await this.recruitmentService.admissions.noShow(em,admission,admissionNow);
          // Commit attendance before returning the HTTP conflict; throwing here would undo no-show.
          return { blocked: { code: 'INTERVIEW_NO_SHOW', message: 'Bạn chưa bắt đầu trong 15 phút từ giờ hẹn. Hồ sơ chờ đợt tiếp theo; số lượt và lịch sử được giữ.' } };
        }
        if (phase === 'waiting') throw conflict('INTERVIEW_NOT_STARTED_YET','Chưa đến giờ phỏng vấn. Hãy đợi tại phòng chờ.',{startsAt:admission.booking?.startsAt,serverNow:admissionNow.toISOString()});
        if (phase === 'started') throw conflict('INTERVIEW_SCHEDULE_USED','Lịch này đã được dùng. Lần phỏng vấn tiếp theo cần lịch hẹn mới.');
        if (phase !== 'ready' || !admission.booking) throw conflict('INTERVIEW_SCHEDULE_REQUIRED','Chưa có lịch phỏng vấn đang hiệu lực. Liên hệ giảng viên.');
        if (profile.selectedRole !== admission.booking.roleCode) throw conflict('RECRUITMENT_SCHEDULE_ROLE_LOCKED','Nghề trong hồ sơ khác lịch đã xếp. Cần giảng viên kiểm tra trước khi bắt đầu.');
      }

      // (3) Attempt + cooldown policy (spec 19) — under the profile lock.
      const attemptConfig = this.recruitmentService.attemptConfig();
      const lastFailedAt = await this.recruitmentService.latestFailedResultAt(profile.id);
      // attemptCount is consumed at START; the gate checks the count BEFORE
      // incrementing (attemptNumber = attemptCount + 1).
      if (profile.attemptCount >= attemptConfig.maxAttempts) {
        throw conflict('INTERVIEW_ATTEMPT_LIMIT', 'No interview attempts remaining.', {
          attemptsRemaining: 0,
          nextEligibleAt: null,
        });
      }
      if (lastFailedAt && attemptConfig.retakeCooldownHours > 0) {
        const nextEligibleAt = new Date(
          lastFailedAt.getTime() + attemptConfig.retakeCooldownHours * 3_600_000,
        );
        if (nextEligibleAt.getTime() > Date.now()) {
          throw conflict('INTERVIEW_RETAKE_COOLDOWN', 'Retake cooldown is still active.', {
            attemptsRemaining: attemptConfig.maxAttempts - profile.attemptCount,
            nextEligibleAt,
          });
        }
      }

      // New attempts require a recruiting career; already-started sessions stay readable.
      await this.recruitmentService.requireRecruitingRole(em, profile.selectedRole);
      // (4) Server-side question selection from ACTIVE bank rows (spec 15).
      const pool = await em.getRepository(InterviewQuestion).find({
        where: { roleCode: profile.selectedRole, isActive: true },
      });
      let selected;
      try {
        selected = selectSessionQuestions(profile.selectedRole, pool);
      } catch (err) {
        if (err instanceof QuestionPoolInsufficientError) {
          throw new ServiceUnavailableException({
            statusCode: 503,
            code: err.code,
            message: 'The question pool for this role is misconfigured. Contact an administrator.',
          });
        }
        throw err;
      }

      // (5) Create + activate the session (created → in_progress machine step).
      const now = admissionNow;
      const expiresAt = new Date(now.getTime() + durationMinutes * 60_000);
      const session = await em.save(
        em.create(InterviewSession, {
          userId,
          profileId: profile.id,
          roleCode: profile.selectedRole,
          status: 'in_progress',
          startedAt: now,
          expiresAt,
          attemptNumber: profile.attemptCount + 1,
          questionCount: INTERVIEW_QUESTION_TOTAL,
        }),
      );

      // (6) Immutable snapshots (spec 13/15).
      for (const q of selected) {
        await em.insert(InterviewSessionQuestion, {
          sessionId: session.id,
          questionId: q.questionId,
          position: q.position,
          category: q.category,
          promptSnapshot: q.prompt,
          difficultySnapshot: q.difficulty,
          rubricSnapshot: q.rubricJson,
        });
      }

      // (7) Profile pointer + attempt counter + status transition.
      const targetProfileStatus: RecruitmentProfileStatus = 'interview_in_progress';
      if (
        profile.status !== targetProfileStatus &&
        !canTransitionRecruitmentProfile(profile.status, targetProfileStatus)
      ) {
        throw conflict(
          'INVALID_RECRUITMENT_TRANSITION',
          `Recruitment profile cannot move from '${profile.status}' to '${targetProfileStatus}'.`,
        );
      }
      profile.status = targetProfileStatus;
      profile.currentInterviewSessionId = session.id;
      profile.attemptCount += 1;
      await em.save(profile);
      await this.recruitmentService.admissions.admit(em,admission,session.id,now);

      // (8) Audit (spec 75).
      await em.insert(AuditLog, {
        actorId: ctx.actorId ?? userId,
        action: 'interview.started',
        targetType: 'interview_session',
        targetId: session.id,
        detail: JSON.stringify({
          roleCode: session.roleCode,
          attemptNumber: session.attemptNumber,
          expiresAt: expiresAt.toISOString(),
        }),
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      });

      const questions = await this.loadSanitizedQuestions(em, session, userId);
      return { session: this.toSessionView(session), questions: this.publicQuestions(questions, session) };
    }).catch((error:unknown)=>{
      // SQL Server 1205 guarantees this transaction was rolled back. Never replay start automatically.
      if(isDeadlockViolation(error))throw conflict('INTERVIEW_ADMISSION_CONFLICT','Lịch phỏng vấn vừa được xử lý đồng thời. Hãy cập nhật trạng thái trước khi thử lại.');
      throw error;
    });
    if ('blocked' in outcome) throw conflict(outcome.blocked.code,outcome.blocked.message);
    return outcome;
  }

  /** GET /recruitment/me/interviews/:id — own session only (404-safe). */
  async getOwn(userId: string, sessionId: string): Promise<SanitizedSessionView> {
    const session = await this.ownSession(userId, sessionId);
    return this.toSessionView(session);
  }

  /**
   * GET /recruitment/me/interviews/:id/questions — sanitized delivery
   * (spec 42). Also lazily expires overdue sessions (spec 17).
   */
  async getQuestions(
    userId: string,
    sessionId: string,
    internalSnapshots = false,
  ): Promise<{ session: SanitizedSessionView; questions: SanitizedSessionQuestion[] }> {
    await this.expireIfOverdue(sessionId);
    const session = await this.ownSession(userId, sessionId);
    return this.dataSource.transaction(async (em) => ({
      session: this.toSessionView(session),
      questions: this.publicQuestions(await this.loadSanitizedQuestions(em, session, userId), session, internalSnapshots),
    }));
  }

  /**
   * PUT /recruitment/me/interviews/:id/answers/:questionId (spec 16/17/43).
   * Identity from principal; questionId MUST belong to the session.
   */
  async saveAnswer(
    userId: string,
    sessionId: string,
    sessionQuestionId: string,
    answerText: string,
  ): Promise<{ id: string; sessionQuestionId: string; answeredAt: Date }> {
    await this.expireIfOverdue(sessionId);
    return this.dataSource.transaction(em => this.saveAnswerInTransaction(em, userId, sessionId, sessionQuestionId, answerText));
  }

  /** Internal composition point: meeting confirmation and the answer share ONE transaction. */
  async saveAnswerInTransaction(
    em: EntityManager,
    userId: string,
    sessionId: string,
    sessionQuestionId: string,
    answerText: string,
  ): Promise<{ id: string; sessionQuestionId: string; answeredAt: Date }> {
    const trimmed = answerText.trim();
    if (trimmed.length < INTERVIEW_ANSWER_MIN_LENGTH || trimmed.length > INTERVIEW_ANSWER_MAX_LENGTH) {
      throw conflict(
        'INTERVIEW_ANSWER_INVALID',
        `answerText must be between ${INTERVIEW_ANSWER_MIN_LENGTH} and ${INTERVIEW_ANSWER_MAX_LENGTH} characters.`,
      );
    }
      // Lock the session row — serializes answer writes + submit (spec 57).
      const session = await this.lockOwnSession(em, userId, sessionId);
      if (session.status === 'expired') {
        throw conflict('INTERVIEW_EXPIRED', 'The interview window has expired.');
      }
      if (session.status !== 'in_progress') {
        throw conflict('INTERVIEW_NOT_ACTIVE', `Interview is not active (status '${session.status}').`);
      }
      if (session.expiresAt && session.expiresAt.getTime() <= Date.now()) {
        await this.transitionSession(em, session, 'expired');
        throw conflict('INTERVIEW_EXPIRED', 'The interview window has expired.');
      }
      const question = await em.getRepository(InterviewSessionQuestion).findOne({
        where: { id: sessionQuestionId, sessionId: session.id },
      });
      if (!question) {
        throw new NotFoundException({
          statusCode: 404,
          code: 'QUESTION_NOT_IN_SESSION',
          message: 'Question is not part of this interview session.',
        });
      }
      const existing = await em.getRepository(InterviewAnswer).findOne({
        where: { sessionQuestionId: question.id },
      });
      if (session.questionCount === 10) {
        if (existing?.answerText === trimmed) return { id: existing.id, sessionQuestionId: question.id, answeredAt: existing.answeredAt };
        await this.assertNoPendingFollowUp(em, session.id);
        const questions = await em.getRepository(InterviewSessionQuestion).find({ where: { sessionId: session.id } });
        const answered = await em.getRepository(InterviewAnswer).find({ where: { sessionId: session.id, userId } });
        assertCurrentQuestion(questions, new Set(answered.map(a => a.sessionQuestionId.toLowerCase())), question.id);
        const delivered = await em.query("SELECT questionId FROM interview_conversation_turns WHERE questionId=@0 AND status='ready'", [question.id]);
        if (!delivered.length) throw conflict('INTERVIEW_QUESTION_NOT_DELIVERED', 'Chờ AI gửi câu hỏi trước khi trả lời.');
      }
      if (existing) {
        existing.answerText = trimmed;
        existing.answeredAt = new Date();
        await em.save(existing);
        return { id: existing.id, sessionQuestionId: question.id, answeredAt: existing.answeredAt };
      }
      const created = await em.save(
        em.create(InterviewAnswer, {
          sessionQuestionId: question.id,
          sessionId: session.id,
          userId,
          answerText: trimmed,
          answeredAt: new Date(),
        }),
      );
      return { id: created.id, sessionQuestionId: question.id, answeredAt: created.answeredAt };
  }

  /**
   * POST /recruitment/me/interviews/:id/submit (spec 20) — idempotent.
   * Phase A (transactional): ownership/status/expiry/completeness checks,
   * in_progress → submitted + profile evaluation_pending.
   * Phase B: evaluation via RecruitmentEvaluationService (awaited in-request
   * but strictly bounded by the AI timeout — spec 27).
   */
  async submit(
    userId: string,
    sessionId: string,
    ctx: { actorId?: string | null; ip?: string | null; userAgent?: string | null },
    evaluate: EvaluationFn,
  ): Promise<{ session: SanitizedSessionView; result: RecruitmentResultResponse | null; errorCode?: string }> {
    await this.expireIfOverdue(sessionId);

    // ── Phase A: submission bookkeeping (idempotent) ─────────────────────
    await this.dataSource.transaction(async (em) => {
      const session = await this.lockOwnSession(em, userId, sessionId);
      if (session.status === 'in_progress') {
        if (session.expiresAt && session.expiresAt.getTime() <= Date.now()) {
          await this.transitionSession(em, session, 'expired');
          throw conflict('INTERVIEW_EXPIRED', 'The interview window has expired.');
        }
        // Completeness: EVERY session question answered (spec 20 step 5).
        const questions = await em.getRepository(InterviewSessionQuestion).find({
          where: { sessionId: session.id },
        });
        const answers = await em.getRepository(InterviewAnswer).find({
          where: { sessionId: session.id },
        });
        const answeredIds = new Set(answers.map((a) => a.sessionQuestionId));
        const missing = questions.filter((q) => !answeredIds.has(q.id)).length;
        if (missing > 0) {
          throw conflict('INTERVIEW_INCOMPLETE', 'All questions must be answered before submission.', {
            missingAnswers: missing,
          });
        }
        if (session.questionCount === 10) await this.assertNoPendingFollowUp(em, session.id);
        await this.transitionSession(em, session, 'submitted', new Date());
        const profile = await em.getRepository(RecruitmentProfile).findOne({
          where: { id: session.profileId },
        });
        if (profile) {
          profile.status = 'evaluation_pending';
          await em.save(profile);
        }
        await em.insert(AuditLog, {
          actorId: ctx.actorId ?? userId,
          action: 'interview.submitted',
          targetType: 'interview_session',
          targetId: session.id,
          detail: JSON.stringify({ attemptNumber: session.attemptNumber }),
          ip: ctx.ip ?? null,
          userAgent: ctx.userAgent ?? null,
        });
        return { submittedNow: true as const, session };
      }
      // Idempotent re-submit: created/… not allowed, but an already
      // submitted/evaluating/completed session returns its current state
      // (double click MUST NOT create two evaluations — spec 20/68).
      if (
        session.status === 'submitted' ||
        session.status === 'evaluating' ||
        session.status === 'completed' ||
        session.status === 'evaluation_failed'
      ) {
        return { submittedNow: false as const, session };
      }
      if (session.status === 'expired') {
        throw conflict('INTERVIEW_EXPIRED', 'The interview window has expired.');
      }
      throw conflict(
        'INTERVIEW_NOT_ACTIVE',
        `Interview cannot be submitted from status '${session.status}'.`,
      );
    });

    // ── Phase B: evaluation (own idempotency + unique result) ────────────
    const evaluation = await evaluate(sessionId, ctx);

    const session = await this.ownSession(userId, sessionId);
    return {
      session: this.toSessionView(session),
      result: evaluation.result,
      ...(evaluation.errorCode ? { errorCode: evaluation.errorCode } : {}),
    };
  }

  private async assertNoPendingFollowUp(em: EntityManager, sessionId: string) {
    const pending: unknown[] = await em.query("SELECT questionId FROM interview_conversation_turns WHERE sessionId=@0 AND followUpStatus IN ('generating','ready','failed')", [sessionId]);
    if (pending.length) throw conflict('INTERVIEW_FOLLOW_UP_PENDING', 'Hãy hoàn thành câu hỏi phụ trước khi tiếp tục.');
  }

  /**
   * POST /recruitment/me/interviews/:id/retry-evaluation (spec 39/40) —
   * allowed only from evaluation_failed; same snapshots, same answers,
   * no duplicate result (unique index + evaluating guard).
   */
  async retryEvaluation(
    userId: string,
    sessionId: string,
    ctx: { actorId?: string | null; ip?: string | null; userAgent?: string | null },
    evaluate: EvaluationFn,
  ): Promise<{ session: SanitizedSessionView; result: RecruitmentResultResponse | null; errorCode?: string }> {
    await this.dataSource.transaction(async (em) => {
      const session = await this.lockOwnSession(em, userId, sessionId);
      await this.recoverInterruptedEvaluation(em, session);
      if (session.status !== 'evaluation_failed') {
        throw conflict(
          'INTERVIEW_NOT_RETRYABLE',
          `Evaluation retry requires status 'evaluation_failed' (got '${session.status}').`,
        );
      }
      await em.insert(AuditLog, {
        actorId: ctx.actorId ?? userId,
        action: 'evaluation.retry',
        targetType: 'interview_session',
        targetId: session.id,
        detail: null,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      });
    });
    const evaluation = await evaluate(sessionId, ctx);
    const session = await this.ownSession(userId, sessionId);
    return {
      session: this.toSessionView(session),
      result: evaluation.result,
      ...(evaluation.errorCode ? { errorCode: evaluation.errorCode } : {}),
    };
  }

  // ────────────────────────── shared internals ─────────────────────────────

  /** Pessimistic OWN-session lock; 404-safe for foreign sessions. */
  private async lockOwnSession(
    em: EntityManager,
    userId: string,
    sessionId: string,
  ) {
    const session = await em
      .getRepository(InterviewSession)
      .createQueryBuilder('s')
      .setLock('pessimistic_write')
      .where('s.id = :id AND s.userId = :userId', { id: sessionId, userId })
      .getOne();
    if (!session) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'INTERVIEW_NOT_FOUND',
        message: 'Interview session not found.',
      });
    }
    return session;
  }

  private async ownSession(userId: string, sessionId: string): Promise<InterviewSession> {
    const session = await this.dataSource
      .getRepository(InterviewSession)
      .findOne({ where: { id: sessionId } });
    if (!session || session.userId.toLowerCase() !== userId.toLowerCase()) {
      // 404 for BOTH unknown and foreign sessions — never leak existence.
      throw new NotFoundException({
        statusCode: 404,
        code: 'INTERVIEW_NOT_FOUND',
        message: 'Interview session not found.',
      });
    }
    if (isStalledEvaluation(session)) {
      return this.dataSource.transaction(async em => {
        const locked = await this.lockOwnSession(em, userId, sessionId);
        await this.recoverInterruptedEvaluation(em, locked);
        return locked;
      });
    }
    return session;
  }

  /** Caller must hold the session row lock. Recovery never dispatches inference. */
  async recoverInterruptedEvaluation(em: EntityManager, session: InterviewSession, source: 'owner' | 'worker' = 'owner'): Promise<boolean> {
    if (!isStalledEvaluation(session)) return false;
    await finishEvaluationAttempt(em, session, 'interrupted', 'INTERVIEW_EVALUATION_INTERRUPTED');
    session.status = 'evaluation_failed';
    await em.save(session);
    await em.insert(AuditLog, {
      actorId: source === 'owner' ? session.userId : null,
      action: 'evaluation.interrupted',
      targetType: 'interview_session',
      targetId: session.id,
      detail: JSON.stringify({ code: 'INTERVIEW_EVALUATION_INTERRUPTED', recovery: 'explicit_retry_required', source }),
      ip: null,
      userAgent: null,
    });
    return true;
  }

  /** Machine-checked transition with timestamp side effects. */
  private async transitionSession(
    em: EntityManager,
    session: InterviewSession,
    to: InterviewSessionStatus,
    submittedAt?: Date,
  ): Promise<void> {
    if (!canTransitionInterviewSession(session.status, to)) {
      throw conflict(
        'INVALID_INTERVIEW_TRANSITION',
        `Interview cannot move from '${session.status}' to '${to}'.`,
      );
    }
    session.status = to;
    if (submittedAt) session.submittedAt = submittedAt;
    await em.save(session);
  }

  /** Lazy expiry: in_progress + past expiresAt → expired (spec 17). */
  private async expireIfOverdue(sessionId: string): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const session = await em
        .getRepository(InterviewSession)
        .createQueryBuilder('s')
        .setLock('pessimistic_write')
        .where('s.id = :id', { id: sessionId })
        .getOne();
      if (
        session &&
        session.status === 'in_progress' &&
        session.expiresAt &&
        session.expiresAt.getTime() <= Date.now()
      ) {
        session.status = 'expired';
        await em.save(session);
      }
    });
  }

  /** Sanitized question delivery (spec 42) — no rubric, ever. */
  private async loadSanitizedQuestions(
    em: EntityManager,
    session: InterviewSession,
    userId: string,
  ): Promise<SanitizedSessionQuestion[]> {
    const questions = await em.getRepository(InterviewSessionQuestion).find({
      where: { sessionId: session.id },
      order: { position: 'ASC' },
    });
    const answers = await em.getRepository(InterviewAnswer).find({
      where: { sessionId: session.id, userId },
    });
    const answeredByQuestion = new Map(answers.map((a) => [a.sessionQuestionId, a]));
    return questions.map((q) => {
      const answer = answeredByQuestion.get(q.id);
      return {
        id: q.id,
        position: q.position,
        category: q.category,
        difficulty: q.difficultySnapshot,
        prompt: q.promptSnapshot,
        answered: Boolean(answer),
        answeredAt: answer?.answeredAt ?? null,
        answerText: answer?.answerText ?? null,
      };
    });
  }

  private publicQuestions(questions: SanitizedSessionQuestion[], session: InterviewSession, internal = false): SanitizedSessionQuestion[] {
    if (internal || session.questionCount !== 10) return questions;
    return questions.filter(q => q.answered);
  }

  private toSessionView(session: InterviewSession): SanitizedSessionView {
    const now = Date.now();
    return {
      id: session.id,
      roleCode: session.roleCode,
      status: session.status,
      startedAt: session.startedAt,
      expiresAt: session.expiresAt,
      submittedAt: session.submittedAt,
      attemptNumber: session.attemptNumber,
      questionCount: session.questionCount,
      serverNow: new Date(now).toISOString(),
      secondsRemaining:
        session.expiresAt && session.status === 'in_progress'
          ? Math.max(0, Math.floor((session.expiresAt.getTime() - now) / 1000))
          : null,
    };
  }

  private durationMinutes(): number {
    const raw = Number(
      this.config.get<number>(
        'recruitment.interviewDurationMinutes',
        RECRUITMENT_INTERVIEW_DURATION_MINUTES_DEFAULT,
      ),
    );
    return raw > 0 ? raw : RECRUITMENT_INTERVIEW_DURATION_MINUTES_DEFAULT;
  }
}
