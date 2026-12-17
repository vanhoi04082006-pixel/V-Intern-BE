import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackInterviewMeetingTurns1796729100000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting turn migration must be transactional',1;
      ALTER TABLE interview_meetings ADD turnGeneration int NOT NULL CONSTRAINT DF_interview_meeting_generation DEFAULT 0;
      CREATE TABLE interview_meeting_turns(
        id uniqueidentifier NOT NULL PRIMARY KEY,sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),
        meetingId uniqueidentifier NOT NULL REFERENCES interview_meetings(id),
        questionId uniqueidentifier NOT NULL REFERENCES interview_session_questions(id),
        kind varchar(12) NOT NULL CHECK(kind IN('main','follow_up')),
        requestId uniqueidentifier NOT NULL,intentHash char(64) NOT NULL,
        roomVersion int NOT NULL CHECK(roomVersion>0),generation int NOT NULL CHECK(generation>0),promptHash char(64) NOT NULL,
        status varchar(16) NOT NULL CHECK(status IN('ready','confirmed','cancelled','failed')),
        transcript nvarchar(max) NOT NULL CHECK(LEN(transcript)>0 AND DATALENGTH(transcript)<=10000),transcriptHash char(64) NOT NULL,
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        confirmedAt datetime2 NULL,confirmationJson nvarchar(2048) NULL,errorCode varchar(64) NULL,
        CONSTRAINT UQ_interview_meeting_turn_intent UNIQUE(sessionId,requestId),
        CONSTRAINT UQ_interview_meeting_turn_generation UNIQUE(meetingId,generation),
        CONSTRAINT CK_interview_meeting_turn_confirmation CHECK(
          (status='confirmed' AND confirmedAt IS NOT NULL AND confirmationJson IS NOT NULL AND ISJSON(confirmationJson)=1)
          OR (status<>'confirmed' AND confirmedAt IS NULL AND confirmationJson IS NULL)));
      CREATE INDEX IX_interview_meeting_turn_history ON interview_meeting_turns(sessionId,createdAt DESC,id);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting turn rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_meeting_turns WITH(TABLOCKX,HOLDLOCK))
        THROW 51000,'Preserve interview meeting turn history before rollback',1;
      DROP TABLE interview_meeting_turns;
      ALTER TABLE interview_meetings DROP CONSTRAINT DF_interview_meeting_generation;
      ALTER TABLE interview_meetings DROP COLUMN turnGeneration;`);
  }
}
