import { Module } from "@nestjs/common";
import { DomainOperationsModule } from '../operations/domain-operations.module';
import { CommunicationsModule } from "../communications/communications.module";
import { RbacModule } from "../rbac/rbac.module";
import { AiModule } from "../ai/ai.module";
import { RecruitmentModule } from "../recruitment/recruitment.module";
import { IntakeAgents } from "./intake-agents.service";
import { InterviewBookingsService } from "./interview-bookings.service";
import { ApplicationWorkflow } from "./application-workflow.service";
import { ApplicationCredentialRecovery } from "./application-credential-recovery.service";
import {
  ApplicationsController,
  RecruitmentRoundsController,
} from "./applications.controller";
import { ApplicationsService } from "./applications.service";
import { CvStorage } from "./cv-storage";
import { CvScreeningService } from "./cv-screening.service";
import { RecruitmentRoundsService } from "./recruitment-rounds.service";
import { CvProcessingMonitor } from './cv-processing-monitor.service';
import { CvProcessingMonitorController } from './cv-processing-monitor.controller';
@Module({
  imports: [DomainOperationsModule, CommunicationsModule, RbacModule, AiModule, RecruitmentModule],
  controllers: [ApplicationsController, RecruitmentRoundsController,CvProcessingMonitorController],
  providers: [
    ApplicationsService,
    CvStorage,
    CvScreeningService,
    RecruitmentRoundsService,
    IntakeAgents,
    InterviewBookingsService,
    ApplicationWorkflow,
    ApplicationCredentialRecovery,
    CvProcessingMonitor,
  ],
  exports: [ApplicationsService, CvStorage],
})
export class ApplicationsModule {}
