import { TrackInterviewEvaluationAttempts1796724600000 } from './migrations/1796724600000-TrackInterviewEvaluationAttempts';
import { CreateApplications1763241600000 } from './migrations/1763241600000-CreateApplications';
import { CreateOperationalAlertHistory1796636400000 } from './migrations/1796636400000-CreateOperationalAlertHistory';
import { CreateDomainWorkerOperations1796369400000 } from './migrations/1796369400000-CreateDomainWorkerOperations';
import { AddCvProcessingPriority1796371500000 } from './migrations/1796371500000-AddCvProcessingPriority';
import { CreateRepositoryAccessAttempts1796374800000 } from './migrations/1796374800000-CreateRepositoryAccessAttempts';
import { TrackRepositoryCreationOutcome1796376000000 } from './migrations/1796376000000-TrackRepositoryCreationOutcome';
import { TrackPlanningJobLifecycle1796380800000 } from './migrations/1796380800000-TrackPlanningJobLifecycle';
import { RegisterPlanningWorker1796380800100 } from './migrations/1796380800100-RegisterPlanningWorker';
import { TrackCodeReviewLifecycle1796401200000 } from './migrations/1796401200000-TrackCodeReviewLifecycle';
import { CompleteCodeReviewWorker1796408400000 } from './migrations/1796408400000-CompleteCodeReviewWorker';
import { SnapshotAdmissionCvHash1796530800000 } from './migrations/1796530800000-SnapshotAdmissionCvHash';
import { CreateBackupHealthHistory1796575500000 } from './migrations/1796575500000-CreateBackupHealthHistory';
import { CreateLocalAiAdmission1796256000000 } from './migrations/1796256000000-CreateLocalAiAdmission';
import { IndexLocalAiAdmission1796256000100 } from './migrations/1796256000100-IndexLocalAiAdmission';
import { CreateCvProcessingMonitor1796342400000 } from './migrations/1796342400000-CreateCvProcessingMonitor';
import { IndexCvProcessingCorrelation1796342400100 } from './migrations/1796342400100-IndexCvProcessingCorrelation';
import { CreateAiExecutionLedger1795996800100 } from './migrations/1795996800100-CreateAiExecutionLedger';
import { AddMentorGenerationOrdering1795996800200 } from './migrations/1795996800200-AddMentorGenerationOrdering';
import { AddAiDataGovernance1795996800400 } from './migrations/1795996800400-AddAiDataGovernance';
import { AddSafeAgentEventOutbox1795996800300 } from './migrations/1795996800300-AddSafeAgentEventOutbox';
import { CvScreeningAndOrientation1793232100000 } from './migrations/1793232100000-CvScreeningAndOrientation';
import { TrackCvWorkerRecovery1793232200000 } from './migrations/1793232200000-TrackCvWorkerRecovery';
import { RelaxSlotPreparation1793232300000 } from './migrations/1793232300000-RelaxSlotPreparation';
import { ReturnAiRejectedSubmissions1793232400000 } from './migrations/1793232400000-ReturnAiRejectedSubmissions';
import { CreateInterviewAdmissions1763328000000 } from './migrations/1763328000000-CreateInterviewAdmissions';
import { TrackGithubInvitations1763414400000 } from './migrations/1763414400000-TrackGithubInvitations';
import { SeparateGithubInvitationRequests1763457600000 } from './migrations/1763457600000-SeparateGithubInvitationRequests';
import { CreateParticipation1763500800000 } from './migrations/1763500800000-CreateParticipation';
import { CreateReplacementWorkflow1763587200000 } from './migrations/1763587200000-CreateReplacementWorkflow';
import { TrackRepositoryGrants1763673600000 } from './migrations/1763673600000-TrackRepositoryGrants';
import { CreateCommunications1763155200000 } from './migrations/1763155200000-CreateCommunications';
import { CreateCareerRoles1762636800000 } from './migrations/1762636800000-CreateCareerRoles';
import { CreateKnowledgeLibrary1762809600000 } from './migrations/1762809600000-CreateKnowledgeLibrary';
import { AddKnowledgePermissions1762896000000 } from './migrations/1762896000000-AddKnowledgePermissions';
import { CreateAgentRuntime1762982400000 } from './migrations/1762982400000-CreateAgentRuntime';
import { CreateTemplateMaterials1763068800000 } from './migrations/1763068800000-CreateTemplateMaterials';
import { AdoptTemplateCareerRoles1762723200000 } from './migrations/1762723200000-AdoptTemplateCareerRoles';
import { AddInterviewFollowUps1761945600000 } from './migrations/1761945600000-AddInterviewFollowUps';
import { SnapshotCertificateCompletion1762377600000 } from './migrations/1762377600000-SnapshotCertificateCompletion';
import { AddGithubTokenRotation1762464000000 } from './migrations/1762464000000-AddGithubTokenRotation';
import { AddGithubRepositoryAccount1762550400000 } from './migrations/1762550400000-AddGithubRepositoryAccount';
import { BackfillQuestionMetadata1762032000000 } from './migrations/1762032000000-BackfillQuestionMetadata';
import { AddGithubWebhooks1762118400000 } from './migrations/1762118400000-AddGithubWebhooks';
import { CreateGithubDelivery1761859200000 } from './migrations/1761859200000-CreateGithubDelivery';
import { CreateInterviewConversation1761772800000 } from './migrations/1761772800000-CreateInterviewConversation';
import { CreateSessionSharing1761686400000 } from './migrations/1761686400000-CreateSessionSharing';
import { RemoveClassesAndSessionSharing1793232000000 } from './migrations/1793232000000-RemoveClassesAndSessionSharing';
import 'reflect-metadata';
import 'dotenv/config';
import { CreateClassLessons1761081600000 } from './migrations/1761081600000-CreateClassLessons';
import { CreateImportedReviews1760995200000 } from './migrations/1760995200000-CreateImportedReviews';
import { AddRoleManagement1760908800000 } from './migrations/1760908800000-AddRoleManagement';
import { DataSource } from 'typeorm';
import { CreateInterviewMeetings1796728500000 } from './migrations/1796728500000-CreateInterviewMeetings';
import { TrackInterviewMeetingTurns1796729100000 } from './migrations/1796729100000-TrackInterviewMeetingTurns';
import { TrackInterviewSpeechJobs1796777700000 } from './migrations/1796777700000-TrackInterviewSpeechJobs';
import { TrackInterviewMeetingSignals1797309900000 } from './migrations/1797309900000-TrackInterviewMeetingSignals';
import { RegisterInterviewEvaluationRecovery1797313000000 } from './migrations/1797313000000-RegisterInterviewEvaluationRecovery';
import { TrackMeetingDisplaySignals1797321600000 } from './migrations/1797321600000-TrackMeetingDisplaySignals';
import { StoreInterviewVideoSegments1797321700000 } from './migrations/1797321700000-StoreInterviewVideoSegments';
import { SnapshotKpiTargetPolicy1797321800000 } from './migrations/1797321800000-SnapshotKpiTargetPolicy';
import { RecordWorkspaceGuide1797321900000 } from './migrations/1797321900000-RecordWorkspaceGuide';
import { ExpandOrientationQuestions1797322000000 } from './migrations/1797322000000-ExpandOrientationQuestions';
import { RefreshGraduateQuestions1797322100000 } from './migrations/1797322100000-RefreshGraduateQuestions';
import { RefreshRemainingInterviewQuestions1797322200000 } from './migrations/1797322200000-RefreshRemainingInterviewQuestions';
import { SessionProductHandover1797322300000 } from './migrations/1797322300000-SessionProductHandover';
import { UpgradeLearningDeliveryGuides1797322400000 } from './migrations/1797322400000-UpgradeLearningDeliveryGuides';
import { databaseConfig } from '../config/configuration';
import { databasePool } from '../config/database-pool';
import { AddQuestionVersions1762204800000 } from './migrations/1762204800000-AddQuestionVersions';
import { CreateLearningAlertDispatches1762291200000 } from './migrations/1762291200000-CreateLearningAlertDispatches';
import { CreateReportSnapshots1761168000000 } from './migrations/1761168000000-CreateReportSnapshots';
import { CreateProjectRoleSlots1761254400000 } from './migrations/1761254400000-CreateProjectRoleSlots';
import { CreateAiGenerationBatches1761340800000 } from './migrations/1761340800000-CreateAiGenerationBatches';
import { AddAiPlanLifecycle1761600000000 } from './migrations/1761600000000-AddAiPlanLifecycle';
import { AddTemplateLibraryColumns1761427200000 } from './migrations/1761427200000-AddTemplateLibraryColumns';
import { AddTemplateRunRequest1761513600000 } from './migrations/1761513600000-AddTemplateRunRequest';
import { AddClassSchedule1760822400000 } from './migrations/1760822400000-AddClassSchedule';
import { ExpandAcademicStates1760736000000 } from './migrations/1760736000000-ExpandAcademicStates';
import { ENTITIES } from './entities';
import { CreateReferenceScreens1760649600000 } from './migrations/1760649600000-CreateReferenceScreens';
import { CreateProjectTemplates1760563200000 } from './migrations/1760563200000-CreateProjectTemplates';
import { CreateTaskSubmissions1760476800000 } from './migrations/1760476800000-CreateTaskSubmissions';
import { AddRecruitmentReviewProvenance1760390400000 } from './migrations/1760390400000-AddRecruitmentReviewProvenance';
import { InitPlatformCore1759872000000 } from './migrations/1759872000000-InitPlatformCore';
import { CreateAcademicCoreTables1759958400000 } from './migrations/1759958400000-CreateAcademicCoreTables';
import { CreateSprintTaskCoreTables1760044800000 } from './migrations/1760044800000-CreateSprintTaskCoreTables';
import { CreateRecruitmentAiCoreTables1760131200000 } from './migrations/1760131200000-CreateRecruitmentAiCoreTables';
import { CreateEvaluationKpiSalaryCertificateTables1760217600000 } from './migrations/1760217600000-CreateEvaluationKpiSalaryCertificateTables';
import { CreateAiMentorAssistanceRecommendationTables1760304000000 } from './migrations/1760304000000-CreateAiMentorAssistanceRecommendationTables';

/**
 * Standalone DataSource for the TypeORM CLI (migrations ONLY).
 * The Nest app builds its own pool in AppModule with identical options.
 * synchronize is ALWAYS false — schema changes go exclusively through
 * versioned migrations (production-safe, reviewable, revertible).
 */
const { name, encrypt, trustServerCertificate, ...connection } = databaseConfig(process.env);

export default new DataSource({
  ...connection,
  type: 'mssql',
  database: name,
  options: { useUTC: true, encrypt, trustServerCertificate },
  ...databasePool(process.env),
  synchronize: false,
  logging: false,
  entities: ENTITIES,
  migrations: [
    InitPlatformCore1759872000000,
    CreateAcademicCoreTables1759958400000,
    CreateSprintTaskCoreTables1760044800000,
    CreateRecruitmentAiCoreTables1760131200000,
    CreateEvaluationKpiSalaryCertificateTables1760217600000,
    CreateAiMentorAssistanceRecommendationTables1760304000000,
    AddRecruitmentReviewProvenance1760390400000,
    CreateTaskSubmissions1760476800000,
    CreateProjectTemplates1760563200000,
    CreateReferenceScreens1760649600000,
    ExpandAcademicStates1760736000000,
    AddClassSchedule1760822400000,
    AddRoleManagement1760908800000,
    CreateImportedReviews1760995200000,
    CreateClassLessons1761081600000,
    CreateReportSnapshots1761168000000,
    CreateProjectRoleSlots1761254400000,
    CreateAiGenerationBatches1761340800000,
    AddTemplateLibraryColumns1761427200000,
    AddTemplateRunRequest1761513600000,
    AddAiPlanLifecycle1761600000000,
    CreateSessionSharing1761686400000,
    CreateInterviewConversation1761772800000,
    CreateGithubDelivery1761859200000,
    AddInterviewFollowUps1761945600000,
    BackfillQuestionMetadata1762032000000,
    AddGithubWebhooks1762118400000,
    AddQuestionVersions1762204800000,
    CreateLearningAlertDispatches1762291200000,
    SnapshotCertificateCompletion1762377600000,
    AddGithubTokenRotation1762464000000,
    AddGithubRepositoryAccount1762550400000,
    CreateCareerRoles1762636800000,
    AdoptTemplateCareerRoles1762723200000,
    CreateKnowledgeLibrary1762809600000,
    AddKnowledgePermissions1762896000000,
    CreateAgentRuntime1762982400000,
    CreateTemplateMaterials1763068800000,
    CreateCommunications1763155200000,
    CreateApplications1763241600000,
    CreateInterviewAdmissions1763328000000,
    TrackGithubInvitations1763414400000,
    SeparateGithubInvitationRequests1763457600000,
    CreateParticipation1763500800000,
    CreateReplacementWorkflow1763587200000,
    TrackRepositoryGrants1763673600000,
    RemoveClassesAndSessionSharing1793232000000,
    CvScreeningAndOrientation1793232100000,
    TrackCvWorkerRecovery1793232200000,
    RelaxSlotPreparation1793232300000,
    ReturnAiRejectedSubmissions1793232400000,
    CreateAiExecutionLedger1795996800100,
    AddMentorGenerationOrdering1795996800200,
    AddSafeAgentEventOutbox1795996800300,
    AddAiDataGovernance1795996800400,
    CreateLocalAiAdmission1796256000000,
    IndexLocalAiAdmission1796256000100,
    CreateCvProcessingMonitor1796342400000,
    IndexCvProcessingCorrelation1796342400100,
    CreateDomainWorkerOperations1796369400000,
    AddCvProcessingPriority1796371500000,
    CreateRepositoryAccessAttempts1796374800000,
    TrackRepositoryCreationOutcome1796376000000,
    TrackPlanningJobLifecycle1796380800000,
    RegisterPlanningWorker1796380800100,
    TrackCodeReviewLifecycle1796401200000,
    CompleteCodeReviewWorker1796408400000,
    SnapshotAdmissionCvHash1796530800000,
    CreateBackupHealthHistory1796575500000,
    CreateOperationalAlertHistory1796636400000,
    TrackInterviewEvaluationAttempts1796724600000,
    CreateInterviewMeetings1796728500000,
    TrackInterviewMeetingTurns1796729100000,
    TrackInterviewSpeechJobs1796777700000,
    TrackInterviewMeetingSignals1797309900000,
    RegisterInterviewEvaluationRecovery1797313000000,
    TrackMeetingDisplaySignals1797321600000,
    StoreInterviewVideoSegments1797321700000,
    SnapshotKpiTargetPolicy1797321800000,
    RecordWorkspaceGuide1797321900000,
    ExpandOrientationQuestions1797322000000,
    RefreshGraduateQuestions1797322100000,
    RefreshRemainingInterviewQuestions1797322200000,
    SessionProductHandover1797322300000,
    UpgradeLearningDeliveryGuides1797322400000,
  ],
});
