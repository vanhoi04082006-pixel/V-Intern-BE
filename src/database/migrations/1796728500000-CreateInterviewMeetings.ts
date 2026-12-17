import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive media lifecycle; no interview, timer, score or existing answer is rewritten. */
export class CreateInterviewMeetings1796728500000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting migration must be transactional',1;
      CREATE TABLE interview_meetings(
        id uniqueidentifier NOT NULL PRIMARY KEY,
        sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),
        status varchar(12) NOT NULL CHECK(status IN('active','paused','left')),
        version int NOT NULL CHECK(version>0),
        policyVersion varchar(64) NOT NULL,consentVersion varchar(64) NOT NULL,
        consentedAt datetime2 NOT NULL,createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),leftAt datetime2 NULL,
        CONSTRAINT UQ_interview_meetings_session UNIQUE(sessionId),
        CONSTRAINT CK_interview_meetings_left CHECK(
          (status='left' AND leftAt IS NOT NULL) OR (status<>'left' AND leftAt IS NULL)));
      CREATE TABLE interview_meeting_commands(
        sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),
        requestId uniqueidentifier NOT NULL,actorId uniqueidentifier NOT NULL,
        action varchar(12) NOT NULL CHECK(action IN('join','pause','resume','leave')),
        requestHash char(64) NOT NULL,responseJson nvarchar(2048) NOT NULL CHECK(ISJSON(responseJson)=1),
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_interview_meeting_commands PRIMARY KEY(sessionId,requestId));
      CREATE INDEX IX_interview_meeting_history ON interview_meeting_commands(sessionId,createdAt DESC,requestId);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_meetings WITH(TABLOCKX,HOLDLOCK))
        OR EXISTS(SELECT 1 FROM interview_meeting_commands WITH(TABLOCKX,HOLDLOCK))
        THROW 51000,'Preserve interview meeting history before rollback',1;
      DROP TABLE interview_meeting_commands;DROP TABLE interview_meetings;`);
  }
}
