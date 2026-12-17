import { MigrationInterface,QueryRunner } from 'typeorm';
export class TrackRepositoryCreationOutcome1796376000000 implements MigrationInterface{
 async up(q:QueryRunner){
  await q.query(`ALTER TABLE session_repositories ADD creationState varchar(24) NOT NULL CONSTRAINT DF_repo_creation_state DEFAULT 'legacy_unknown'
   CONSTRAINT CK_repo_creation_state CHECK(creationState IN('legacy_unknown','unattempted','dispatching','uncertain','confirmed','definite_failed','exhausted')),
   creationAttemptId uniqueidentifier NULL,creationRetryCount int NOT NULL CONSTRAINT DF_repo_creation_retries DEFAULT 0 CONSTRAINT CK_repo_creation_retries CHECK(creationRetryCount BETWEEN 0 AND 3),
   nextCreationAttemptAt datetime2 NULL,creationVersion rowversion;
   CREATE TABLE repository_creation_attempts(
   id uniqueidentifier NOT NULL PRIMARY KEY,sessionId uniqueidentifier NOT NULL REFERENCES session_repositories(sessionId),actorId uniqueidentifier NOT NULL,
   status varchar(16) NOT NULL CHECK(status IN('dispatching','uncertain','confirmed','rejected')),
   dispatchedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),completedAt datetime2 NULL,errorCode varchar(64) NULL,remoteRepoId bigint NULL);
   CREATE INDEX IX_repository_creation_attempts_session ON repository_creation_attempts(sessionId,dispatchedAt DESC,id DESC);
   CREATE TABLE repository_creation_commands(requestId uniqueidentifier NOT NULL PRIMARY KEY,actorId uniqueidentifier NOT NULL,sessionId uniqueidentifier NOT NULL REFERENCES session_repositories(sessionId),
   requestHash char(64) NOT NULL,resultJson nvarchar(2000) NOT NULL CHECK(ISJSON(resultJson)=1),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());`);
 }
 async down(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Run guarded repository creation rollback inside a transaction',1;
   IF EXISTS(SELECT 1 FROM repository_creation_attempts WITH(UPDLOCK,HOLDLOCK)) OR EXISTS(SELECT 1 FROM repository_creation_commands WITH(UPDLOCK,HOLDLOCK))
    OR EXISTS(SELECT 1 FROM session_repositories WITH(UPDLOCK,HOLDLOCK) WHERE creationState<>'legacy_unknown')
    THROW 51000,'Preserve repository creation history before rollback',1;
   DROP TABLE repository_creation_commands;DROP TABLE repository_creation_attempts;
   ALTER TABLE session_repositories DROP CONSTRAINT DF_repo_creation_state,CK_repo_creation_state,DF_repo_creation_retries,CK_repo_creation_retries;
   ALTER TABLE session_repositories DROP COLUMN creationVersion,nextCreationAttemptAt,creationRetryCount,creationAttemptId,creationState;`);
 }
}
