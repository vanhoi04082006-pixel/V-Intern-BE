import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive journal only: no primary session/result backfill or decision replay. */
export class TrackInterviewEvaluationAttempts1796724600000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Interview journal migration must be transactional',1;
      CREATE TABLE interview_evaluation_attempts(
        id uniqueidentifier NOT NULL PRIMARY KEY,
        sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),
        attemptNumber int NOT NULL CHECK(attemptNumber>0),generation datetime2 NOT NULL,
        status varchar(16) NOT NULL CHECK(status IN('running','completed','failed','interrupted','cancelled')),
        startedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),deadlineAt datetime2 NOT NULL,
        completedAt datetime2 NULL,errorCode varchar(64) NULL,
        CONSTRAINT UQ_interview_evaluation_generation UNIQUE(sessionId,generation),
        CONSTRAINT UQ_interview_evaluation_attempt UNIQUE(sessionId,attemptNumber),
        CONSTRAINT CK_interview_evaluation_terminal CHECK(
          (status='running' AND completedAt IS NULL) OR (status<>'running' AND completedAt IS NOT NULL)));
      CREATE INDEX IX_interview_evaluation_history ON interview_evaluation_attempts(sessionId,startedAt DESC,id);
      CREATE INDEX IX_interview_evaluation_deadline ON interview_evaluation_attempts(status,deadlineAt,id) INCLUDE(sessionId,generation);
      CREATE TABLE interview_evaluation_ai_links(
        attemptId uniqueidentifier NOT NULL REFERENCES interview_evaluation_attempts(id),
        aiRunId uniqueidentifier NOT NULL,linkedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_interview_evaluation_ai_links PRIMARY KEY(attemptId,aiRunId));
      CREATE INDEX IX_interview_evaluation_ai_run ON interview_evaluation_ai_links(aiRunId,attemptId);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Interview journal rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_evaluation_attempts WITH(TABLOCKX,HOLDLOCK))
        OR EXISTS(SELECT 1 FROM interview_evaluation_ai_links WITH(TABLOCKX,HOLDLOCK))
        THROW 51000,'Preserve interview evaluation history before rollback',1;
      DROP TABLE interview_evaluation_ai_links;DROP TABLE interview_evaluation_attempts;`);
  }
}
