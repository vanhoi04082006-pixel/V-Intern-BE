import { OrientationController } from './orientation.controller';
import { InterviewEvaluationRecoveryWorker } from './interview-evaluation-recovery.worker';
import { InterviewMeetingController } from './interview-meeting.controller';
import { InterviewMeetingService } from './interview-meeting.service';
import { InterviewVideoController } from './interview-video.controller';
import { InterviewVideoService } from './interview-video.service';
import { InterviewMeetingTurnsService } from './interview-meeting-turns.service';
import { InterviewMeetingSignalsService } from './interview-meeting-signals.service';
import { MeetingMediaRegistry } from './speech/meeting-media.registry';
import { SpeechRuntimeService } from './speech/speech-runtime.service';
import { InterviewSpeechService } from './speech/interview-speech.service';
import { InterviewSpeechController } from './speech/interview-speech.controller';
import { SpeechMediaBudgetGuard } from './speech/speech-media-budget.guard';
import { InterviewEvaluationOperations } from './interview-evaluation-operations.service';
import { InterviewEvaluationOperationsController } from './interview-evaluation-operations.controller';
import { InterviewConversationService } from './interview-conversation.service';
import { CareerRolesModule } from '../career-roles/career-roles.module';
import { InterviewFollowUpService } from './interview-follow-up.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { AiRun } from '../ai/entities/ai-run.entity';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { ActivityEvent } from '../audit/entities/activity-event.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { NotificationPreference } from '../notifications/entities/notification-preference.entity';
import { InterviewAnswer } from './entities/interview-answer.entity';
import { InterviewQuestion } from './entities/interview-question.entity';
import { InterviewSession } from './entities/interview-session.entity';
import { InterviewSessionQuestion } from './entities/interview-session-question.entity';
import { RecruitmentProfile } from './entities/recruitment-profile.entity';
import { RecruitmentResult } from './entities/recruitment-result.entity';
import { InterviewService } from './interview.service';
import { RecruitmentController } from './recruitment.controller';
import { RecruitmentEvaluationService } from './recruitment-evaluation.service';
import { RecruitmentRateLimitGuard } from './recruitment-rate-limit.guard';
import { RecruitmentService } from './recruitment.service';
import { QuestionBankController } from './question-bank.controller';
import { QuestionBankService } from './question-bank.service';
import { RbacModule } from '../rbac/rbac.module';
import { InterviewAdmissionsService } from './interview-admissions.service';
import { DomainOperationsModule } from '../operations/domain-operations.module';
import { SettingsModule } from '../settings/settings.module';

/**
 * Phase 4 — Recruitment + AI interview module (spec 3).
 * All entities written INSIDE recruitment transactions are registered so
 * the transactional EntityManager resolves them on the same connection.
 */
@Module({
  imports: [
    DomainOperationsModule,
    AiModule,
    CareerRolesModule,
    RbacModule,
    SettingsModule,
    TypeOrmModule.forFeature([
      RecruitmentProfile,
      InterviewQuestion,
      InterviewSession,
      InterviewSessionQuestion,
      InterviewAnswer,
      RecruitmentResult,
      AiRun,
      AuditLog,
      ActivityEvent,
      Notification,
      NotificationPreference,
    ]),
  ],
  controllers: [RecruitmentController, QuestionBankController, OrientationController, InterviewEvaluationOperationsController, InterviewMeetingController, InterviewSpeechController, InterviewVideoController],
  providers: [QuestionBankService, InterviewFollowUpService, InterviewConversationService, RecruitmentService, InterviewService, RecruitmentEvaluationService, RecruitmentRateLimitGuard, InterviewAdmissionsService, InterviewEvaluationOperations, InterviewEvaluationRecoveryWorker, InterviewMeetingService, InterviewMeetingTurnsService, InterviewMeetingSignalsService, MeetingMediaRegistry, SpeechRuntimeService, InterviewSpeechService, SpeechMediaBudgetGuard, InterviewVideoService],
  exports: [RecruitmentService, InterviewService],
})
export class RecruitmentModule {}
