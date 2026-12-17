import { MigrationInterface,QueryRunner } from 'typeorm';

/** Additive history; no triggers, so existing OUTPUT INSERTED domain contracts remain valid. */
export class CreateCvProcessingMonitor1796342400000 implements MigrationInterface{
 async up(q:QueryRunner){
  await q.query('ALTER TABLE cv_applications ADD processingStartedAt datetime2 NULL,processingCompletedAt datetime2 NULL,processingStage varchar(40) NULL,monitorVersion rowversion');
  await q.query(`CREATE TABLE cv_processing_history(
   sequence bigint IDENTITY NOT NULL PRIMARY KEY,applicationId uniqueidentifier NOT NULL REFERENCES cv_applications(id),
   revision int NOT NULL,processingAttempt int NOT NULL,workerAttempts int NOT NULL,status varchar(24) NOT NULL,
   stage varchar(40) NULL,errorCode varchar(64) NULL,kind varchar(40) NOT NULL,actorId uniqueidentifier NULL,
   occurredAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME())`);
  await q.query('CREATE INDEX IX_cv_processing_history_application ON cv_processing_history(applicationId,sequence DESC)');
  await q.query(`CREATE TABLE cv_monitor_commands(
   requestId uniqueidentifier NOT NULL PRIMARY KEY,actorId uniqueidentifier NOT NULL,applicationId uniqueidentifier NOT NULL REFERENCES cv_applications(id),
   action varchar(12) NOT NULL CHECK(action IN('retry','cancel')),requestHash char(64) NOT NULL,resultJson nvarchar(1000) NOT NULL CHECK(ISJSON(resultJson)=1),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME())`);
  await q.query('CREATE INDEX IX_cv_monitor_commands_application ON cv_monitor_commands(applicationId,createdAt)');
  await q.query('CREATE INDEX IX_cv_monitor_list ON cv_applications(createdAt DESC,id DESC) INCLUDE(status,roundId,lastCode,workerAttempts,processingStartedAt,processingCompletedAt)');
  // Existing records get an honest observation, never invented historical processing timestamps.
  await q.query("INSERT INTO cv_processing_history(applicationId,revision,processingAttempt,workerAttempts,status,stage,errorCode,kind) SELECT id,revision,processingAttempt,workerAttempts,status,processingStage,lastCode,'initial_snapshot' FROM cv_applications");
 }
 async down(q:QueryRunner){
  await q.query("IF EXISTS(SELECT 1 FROM cv_monitor_commands) OR EXISTS(SELECT 1 FROM cv_processing_history WHERE kind<>'initial_snapshot') THROW 51000,'Preserve CV monitor commands/history before rollback',1");
  await q.query('DROP TABLE cv_monitor_commands;DROP TABLE cv_processing_history;DROP INDEX IX_cv_monitor_list ON cv_applications;ALTER TABLE cv_applications DROP COLUMN monitorVersion,processingStage,processingCompletedAt,processingStartedAt');
 }
}
