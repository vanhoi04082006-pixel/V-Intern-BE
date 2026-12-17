import { MigrationInterface,QueryRunner } from 'typeorm';

export class CreateRepositoryAccessAttempts1796374800000 implements MigrationInterface{
 async up(q:QueryRunner){
  await q.query(`CREATE TABLE repository_access_attempts(
   id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWID(),jobId uniqueidentifier NOT NULL REFERENCES repository_access_jobs(id),
   leaseToken uniqueidentifier NOT NULL UNIQUE,attempt int NOT NULL CHECK(attempt>0),
   status varchar(24) NOT NULL CHECK(status IN('leased','done','retry','waiting_user','failed','interrupted')),
   startedAt datetime2 NULL,completedAt datetime2 NULL,observedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   legacyObservation bit NOT NULL DEFAULT 0,errorCode varchar(96) NULL,outcomeKind varchar(64) NULL,nextAttemptAt datetime2 NULL,
   CHECK(startedAt IS NOT NULL OR legacyObservation=1),CHECK((status='leased' AND completedAt IS NULL) OR (status<>'leased' AND completedAt IS NOT NULL)));
   CREATE INDEX IX_repository_access_attempts_job ON repository_access_attempts(jobId,observedAt DESC,id DESC)
   INCLUDE(attempt,status,startedAt,completedAt,errorCode,outcomeKind,legacyObservation,nextAttemptAt);`);
 }
 async down(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Run guarded repository attempt rollback inside a transaction',1;
   IF EXISTS(SELECT 1 FROM repository_access_attempts WITH(UPDLOCK,HOLDLOCK)) THROW 51000,'Preserve repository attempt history before rollback',1;
   DROP TABLE repository_access_attempts;`);
 }
}
