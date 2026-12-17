import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive metadata on the existing draft job; never migrates primary outcomes or publishes plans. */
export class TrackPlanningJobLifecycle1796380800000 implements MigrationInterface {
 async up(q:QueryRunner){
  await q.query(`ALTER TABLE ai_generation_batches DROP CONSTRAINT CK_ai_generation_batches_status;
   ALTER TABLE ai_generation_batches ADD CONSTRAINT CK_ai_generation_batches_status CHECK(status IN('generating','ready','failed','confirmed','cancelled'));
   ALTER TABLE ai_generation_batches ADD
   generationIntentJson nvarchar(2000) NULL CONSTRAINT CK_planning_intent_json CHECK(generationIntentJson IS NULL OR ISJSON(generationIntentJson)=1),
   generationIntentHash char(64) NULL,generationContextHash char(64) NULL,
   generationPhase varchar(24) NULL CONSTRAINT CK_planning_phase CHECK(generationPhase IN('queued','claimed','waiting_ai','running','ready','failed','cancelled','review_required')),
   generationAttempts int NULL CONSTRAINT CK_planning_attempts CHECK(generationAttempts BETWEEN 0 AND 3),
   generationAvailabilityChecks int NULL CONSTRAINT CK_planning_checks CHECK(generationAvailabilityChecks BETWEEN 0 AND 10000),
   generationLeaseId uniqueidentifier NULL,generationLeaseUntil datetime2 NULL,generationHeartbeatAt datetime2 NULL,
   generationStartedAt datetime2 NULL,generationCompletedAt datetime2 NULL,generationDeadlineAt datetime2 NULL,generationNextAt datetime2 NULL,
   generationAiRunId uniqueidentifier NULL,generationControlVersion int NULL CONSTRAINT CK_planning_control_version CHECK(generationControlVersion>=0),generationVersion rowversion;
   CREATE INDEX IX_planning_jobs_ready ON ai_generation_batches(status,generationPhase,generationNextAt,createdAt,id)
    INCLUDE(sessionId,createdById,generationLeaseUntil,generationAttempts,generationDeadlineAt);
   CREATE TABLE planning_job_attempts(
    id uniqueidentifier NOT NULL PRIMARY KEY,planId uniqueidentifier NOT NULL REFERENCES ai_generation_batches(id),
    attemptNumber int NOT NULL CHECK(attemptNumber BETWEEN 1 AND 3),leaseToken uniqueidentifier NOT NULL,actorId uniqueidentifier NOT NULL,
    status varchar(24) NOT NULL CHECK(status IN('running','ready','failed','interrupted','cancelled')),
    startedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),completedAt datetime2 NULL,aiRunId uniqueidentifier NULL,errorCode varchar(64) NULL,
    CONSTRAINT UQ_planning_attempt_number UNIQUE(planId,attemptNumber));
   CREATE INDEX IX_planning_attempt_history ON planning_job_attempts(planId,startedAt DESC,id);
   CREATE TABLE planning_job_ai_runs(
    aiRunId uniqueidentifier NOT NULL PRIMARY KEY,planId uniqueidentifier NOT NULL REFERENCES ai_generation_batches(id),
    attemptId uniqueidentifier NOT NULL REFERENCES planning_job_attempts(id),linkedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_planning_ai_correlation ON planning_job_ai_runs(planId,attemptId,linkedAt DESC,aiRunId);
   CREATE TABLE planning_job_events(
    id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWID(),planId uniqueidentifier NOT NULL REFERENCES ai_generation_batches(id),
    attemptId uniqueidentifier NULL REFERENCES planning_job_attempts(id),eventType varchar(48) NOT NULL,errorCode varchar(64) NULL,
    actorId uniqueidentifier NULL,relatedPlanId uniqueidentifier NULL,createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_planning_job_history ON planning_job_events(planId,createdAt DESC,id);
   CREATE TABLE planning_job_commands(
    requestId uniqueidentifier NOT NULL PRIMARY KEY,actorId uniqueidentifier NOT NULL,planId uniqueidentifier NOT NULL REFERENCES ai_generation_batches(id),
    action varchar(24) NOT NULL CHECK(action IN('retry','cancel')),requestHash char(64) NOT NULL,
    resultJson nvarchar(2000) NOT NULL CHECK(ISJSON(resultJson)=1),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_planning_commands_history ON planning_job_commands(planId,createdAt DESC,requestId);`);
 }
 async down(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Planning metadata rollback must be transactional',1;
   IF EXISTS(SELECT 1 FROM planning_job_attempts) OR EXISTS(SELECT 1 FROM planning_job_events) OR EXISTS(SELECT 1 FROM planning_job_commands) OR EXISTS(SELECT 1 FROM planning_job_ai_runs)
    OR EXISTS(SELECT 1 FROM ai_generation_batches WHERE status='cancelled' OR generationPhase IS NOT NULL OR generationIntentJson IS NOT NULL OR generationIntentHash IS NOT NULL
     OR generationContextHash IS NOT NULL OR generationAttempts IS NOT NULL OR generationAvailabilityChecks IS NOT NULL
     OR generationLeaseId IS NOT NULL OR generationLeaseUntil IS NOT NULL OR generationHeartbeatAt IS NOT NULL OR generationStartedAt IS NOT NULL
     OR generationCompletedAt IS NOT NULL OR generationDeadlineAt IS NOT NULL OR generationNextAt IS NOT NULL OR generationAiRunId IS NOT NULL OR generationControlVersion IS NOT NULL)
    THROW 51000,'Preserve planning job lifecycle history before rollback',1;
   DROP TABLE planning_job_commands;DROP TABLE planning_job_events;DROP TABLE planning_job_ai_runs;DROP TABLE planning_job_attempts;
   DROP INDEX IX_planning_jobs_ready ON ai_generation_batches;
   ALTER TABLE ai_generation_batches DROP CONSTRAINT CK_planning_intent_json,CK_planning_phase,CK_planning_attempts,CK_planning_checks,CK_planning_control_version;
   ALTER TABLE ai_generation_batches DROP COLUMN generationIntentJson,generationIntentHash,generationContextHash,generationPhase,generationAttempts,
    generationAvailabilityChecks,generationLeaseId,generationLeaseUntil,generationHeartbeatAt,generationStartedAt,generationCompletedAt,generationDeadlineAt,
    generationNextAt,generationAiRunId,generationControlVersion,generationVersion;
   ALTER TABLE ai_generation_batches DROP CONSTRAINT CK_ai_generation_batches_status;
   ALTER TABLE ai_generation_batches ADD CONSTRAINT CK_ai_generation_batches_status CHECK(status IN('generating','ready','failed','confirmed'));`);
 }
}
