import { MigrationInterface,QueryRunner } from 'typeorm';
/** Avoid scanning every queued receipt on each deadline sweep. */
export class IndexLocalAiAdmission1796256000100 implements MigrationInterface {
 async up(q:QueryRunner):Promise<void>{
  await q.query('CREATE INDEX IX_ai_local_jobs_deadline ON ai_local_jobs(status,deadlineAt) INCLUDE(leaseUntil)');
  await q.query('ALTER TABLE ai_local_jobs ADD resourceType nvarchar(64) NULL,resourceId nvarchar(128) NULL,agentId nvarchar(128) NULL,aiRunId uniqueidentifier NULL,dispatched bit NOT NULL CONSTRAINT DF_ai_local_jobs_dispatched DEFAULT 0');
  await q.query('CREATE INDEX IX_ai_local_jobs_request ON ai_local_jobs(requestId,createdAt) INCLUDE(feature,model,status)');
  await q.query('CREATE INDEX IX_ai_local_jobs_recovery ON ai_local_jobs(capacityHeld,status,errorCode) INCLUDE(aiRunId) WHERE aiRunId IS NOT NULL');
 }
 async down(q:QueryRunner):Promise<void>{
  await q.query("IF EXISTS(SELECT 1 FROM ai_local_jobs WHERE resourceType IS NOT NULL OR resourceId IS NOT NULL OR agentId IS NOT NULL OR aiRunId IS NOT NULL OR dispatched=1) THROW 51000,'Preserve resource correlation before rollback',1");
  await q.query('DROP INDEX IX_ai_local_jobs_recovery ON ai_local_jobs;DROP INDEX IX_ai_local_jobs_request ON ai_local_jobs;DROP INDEX IX_ai_local_jobs_deadline ON ai_local_jobs;ALTER TABLE ai_local_jobs DROP CONSTRAINT DF_ai_local_jobs_dispatched;ALTER TABLE ai_local_jobs DROP COLUMN resourceType,resourceId,agentId,aiRunId,dispatched');
 }
}
