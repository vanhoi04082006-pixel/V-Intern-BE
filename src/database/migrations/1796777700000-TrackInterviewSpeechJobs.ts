import { MigrationInterface, QueryRunner } from 'typeorm';

/** Metadata and validated transcript linkage only: raw audio is never persisted here. */
export class TrackInterviewSpeechJobs1796777700000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Speech job migration must be transactional',1;
      INSERT INTO domain_queue_controls(queueKey,paused,concurrencyLimit,version) VALUES('interview_speech',0,1,0);
      CREATE TABLE interview_speech_jobs(
        id uniqueidentifier NOT NULL PRIMARY KEY,requestId uniqueidentifier NOT NULL,
        sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),meetingId uniqueidentifier NOT NULL REFERENCES interview_meetings(id),
        questionId uniqueidentifier NOT NULL REFERENCES interview_session_questions(id),
        questionKind varchar(12) NOT NULL CHECK(questionKind IN('main','follow_up')),
        operation varchar(12) NOT NULL CHECK(operation IN('stt','tts')),
        status varchar(16) NOT NULL CHECK(status IN('running','completed','failed','cancelled','interrupted')),
        requestHash char(64) NOT NULL,inputHash char(64) NOT NULL,promptHash char(64) NOT NULL,
        roomVersion int NOT NULL CHECK(roomVersion>0),generation int NOT NULL CHECK(generation>=0),
        workerId uniqueidentifier NOT NULL REFERENCES domain_workers(id),leaseId uniqueidentifier NOT NULL,
        leaseUntil datetime2 NOT NULL,heartbeatAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),startedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),completedAt datetime2 NULL,
        provider varchar(32) NOT NULL,configuredModel varchar(128) NULL,observedModel varchar(128) NULL,
        audioDurationMs float NULL CHECK(audioDurationMs BETWEEN 0 AND 180000),executionMs float NULL CHECK(executionMs>=0),
        turnId uniqueidentifier NULL REFERENCES interview_meeting_turns(id),resultJson nvarchar(2048) NULL,errorCode varchar(64) NULL,
        CONSTRAINT UQ_interview_speech_intent UNIQUE(sessionId,requestId),
        CONSTRAINT CK_interview_speech_terminal CHECK((status='running' AND completedAt IS NULL) OR (status<>'running' AND completedAt IS NOT NULL)),
        CONSTRAINT CK_interview_speech_result CHECK((status='completed' AND resultJson IS NOT NULL AND ISJSON(resultJson)=1) OR (status<>'completed' AND resultJson IS NULL)));
      CREATE INDEX IX_interview_speech_history ON interview_speech_jobs(sessionId,createdAt DESC,id);
      CREATE INDEX IX_interview_speech_admission ON interview_speech_jobs(status,leaseUntil,id) INCLUDE(workerId,meetingId,leaseId);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Speech job rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_speech_jobs WITH(TABLOCKX,HOLDLOCK))
        OR EXISTS(SELECT 1 FROM domain_workers WITH(UPDLOCK,HOLDLOCK) WHERE queueKey='interview_speech')
        OR EXISTS(SELECT 1 FROM domain_worker_commands WITH(UPDLOCK,HOLDLOCK) WHERE queueKey='interview_speech')
        THROW 51000,'Preserve interview speech processing history before rollback',1;
      DROP TABLE interview_speech_jobs;DELETE FROM domain_queue_controls WHERE queueKey='interview_speech';`);
  }
}
