import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive observations only. Historical review timing, actor and dispatch intent remain unknown. */
export class TrackCodeReviewLifecycle1796401200000 implements MigrationInterface {
 async up(q:QueryRunner){
  await q.query(`DECLARE @statusCheck sysname;
   SELECT @statusCheck=name FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'submission_code_reviews')
    AND (parent_column_id=COLUMNPROPERTY(OBJECT_ID(N'submission_code_reviews'),N'status','ColumnId') OR name=N'CK_code_reviews_original_status');
   IF @statusCheck IS NULL THROW 51000,'Expected original code review status constraint',1;
   DECLARE @dropStatus nvarchar(400)=N'ALTER TABLE submission_code_reviews DROP CONSTRAINT '+QUOTENAME(@statusCheck);
   EXEC sys.sp_executesql @dropStatus;
   ALTER TABLE submission_code_reviews ADD CONSTRAINT CK_code_reviews_lifecycle_status
    CHECK(status IN('queued','waiting_ai','running','awaiting_instructor','needs_changes','inconclusive','failed','cancelled'));
   DROP INDEX UX_code_reviews_running ON submission_code_reviews;
   CREATE UNIQUE INDEX UX_code_reviews_active ON submission_code_reviews(submissionId) WHERE status IN('queued','waiting_ai','running');
   ALTER TABLE submission_code_reviews ADD
    requestedById uniqueidentifier NULL,jobPhase varchar(24) NULL CONSTRAINT CK_review_job_phase
     CHECK(jobPhase IN('queued','claimed','collecting','grading','waiting_ai','running','completed','failed','cancelled','review_required')),
    jobAttempts int NULL CONSTRAINT CK_review_job_attempts CHECK(jobAttempts BETWEEN 0 AND 3),
    availabilityChecks int NULL CONSTRAINT CK_review_job_checks CHECK(availabilityChecks BETWEEN 0 AND 10000),
    taskVersion int NULL,contextHash char(64) NULL,leaseUntil datetime2 NULL,heartbeatAt datetime2 NULL,
    startedAt datetime2 NULL,deadlineAt datetime2 NULL,nextAttemptAt datetime2 NULL,
    controlVersion int NULL CONSTRAINT CK_review_job_version CHECK(controlVersion>=0);
   CREATE INDEX IX_review_jobs_ready ON submission_code_reviews(status,jobPhase,nextAttemptAt,createdAt,id)
    INCLUDE(submissionId,requestedById,leaseUntil,deadlineAt,jobAttempts);
   CREATE TABLE code_review_attempts(
    id uniqueidentifier NOT NULL PRIMARY KEY,reviewId uniqueidentifier NOT NULL REFERENCES submission_code_reviews(id),
    attemptNumber int NOT NULL CHECK(attemptNumber BETWEEN 1 AND 3),leaseToken uniqueidentifier NOT NULL,actorId uniqueidentifier NOT NULL,
    status varchar(24) NOT NULL CHECK(status IN('running','completed','failed','interrupted','cancelled')),
    startedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),completedAt datetime2 NULL,errorCode varchar(64) NULL,
    CONSTRAINT UQ_code_review_attempt_number UNIQUE(reviewId,attemptNumber));
   CREATE INDEX IX_code_review_attempt_history ON code_review_attempts(reviewId,startedAt DESC,id);
   CREATE TABLE code_review_ai_runs(
    aiRunId uniqueidentifier NOT NULL PRIMARY KEY,reviewId uniqueidentifier NOT NULL REFERENCES submission_code_reviews(id),
    attemptId uniqueidentifier NOT NULL REFERENCES code_review_attempts(id),linkedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_code_review_ai_history ON code_review_ai_runs(reviewId,linkedAt DESC,aiRunId);
   CREATE TABLE code_review_events(
    id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWID(),reviewId uniqueidentifier NOT NULL REFERENCES submission_code_reviews(id),
    attemptId uniqueidentifier NULL REFERENCES code_review_attempts(id),actorId uniqueidentifier NULL,eventType varchar(48) NOT NULL,
    errorCode varchar(64) NULL,createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_code_review_event_history ON code_review_events(reviewId,createdAt DESC,id);
   CREATE TABLE code_review_commands(
    requestId uniqueidentifier NOT NULL PRIMARY KEY,reviewId uniqueidentifier NOT NULL REFERENCES submission_code_reviews(id),
    actorId uniqueidentifier NOT NULL,action varchar(24) NOT NULL CHECK(action IN('retry','cancel')),
    requestHash char(64) NOT NULL,resultJson nvarchar(2000) NOT NULL CHECK(ISJSON(resultJson)=1),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
   CREATE INDEX IX_code_review_command_history ON code_review_commands(reviewId,createdAt DESC,requestId);`);
 }
 async down(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Code review lifecycle rollback must be transactional',1;
   IF EXISTS(SELECT 1 FROM code_review_attempts) OR EXISTS(SELECT 1 FROM code_review_events) OR EXISTS(SELECT 1 FROM code_review_ai_runs)
    OR EXISTS(SELECT 1 FROM code_review_commands) OR EXISTS(SELECT 1 FROM submission_code_reviews
      WHERE status IN('queued','waiting_ai','cancelled') OR requestedById IS NOT NULL OR jobPhase IS NOT NULL OR jobAttempts IS NOT NULL
       OR availabilityChecks IS NOT NULL OR taskVersion IS NOT NULL OR contextHash IS NOT NULL OR leaseUntil IS NOT NULL
       OR heartbeatAt IS NOT NULL OR startedAt IS NOT NULL OR deadlineAt IS NOT NULL OR nextAttemptAt IS NOT NULL OR controlVersion IS NOT NULL)
    THROW 51000,'Preserve code review lifecycle observations before rollback',1;
   DROP TABLE code_review_commands;DROP TABLE code_review_events;DROP TABLE code_review_ai_runs;DROP TABLE code_review_attempts;
   DROP INDEX IX_review_jobs_ready ON submission_code_reviews;DROP INDEX UX_code_reviews_active ON submission_code_reviews;
   ALTER TABLE submission_code_reviews DROP CONSTRAINT CK_review_job_phase,CK_review_job_attempts,CK_review_job_checks,CK_review_job_version;
   ALTER TABLE submission_code_reviews DROP COLUMN requestedById,jobPhase,jobAttempts,availabilityChecks,taskVersion,contextHash,leaseUntil,
    heartbeatAt,startedAt,deadlineAt,nextAttemptAt,controlVersion;
   ALTER TABLE submission_code_reviews DROP CONSTRAINT CK_code_reviews_lifecycle_status;
   ALTER TABLE submission_code_reviews ADD CONSTRAINT CK_code_reviews_original_status
    CHECK(status IN('running','awaiting_instructor','needs_changes','inconclusive','failed'));
   CREATE UNIQUE INDEX UX_code_reviews_running ON submission_code_reviews(submissionId) WHERE status='running';`);
 }
}
