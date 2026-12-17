import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackInterviewMeetingSignals1797309900000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting signal migration must be transactional',1;
      CREATE TABLE interview_meeting_signal_consents (
        meetingId uniqueidentifier NOT NULL PRIMARY KEY REFERENCES interview_meetings(id),
        roomVersion int NOT NULL CHECK(roomVersion>0),
        version int NOT NULL CHECK(version>0),
        policyVersion varchar(32) NOT NULL,
        granted bit NOT NULL,
        updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE TABLE interview_meeting_signals (
        meetingId uniqueidentifier NOT NULL REFERENCES interview_meetings(id),
        id uniqueidentifier NOT NULL,
        roomVersion int NOT NULL CHECK(roomVersion>0),
        consentVersion int NOT NULL CHECK(consentVersion>0),
        turnGeneration int NOT NULL CHECK(turnGeneration>=0),
        type varchar(24) NOT NULL CHECK(type IN('tab_hidden','tab_visible','window_blurred','window_focused','reconnected')),
        observedAt datetime2 NOT NULL,
        receivedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_interview_meeting_signals PRIMARY KEY(meetingId,id)
      );
      CREATE INDEX IX_interview_meeting_signal_retention ON interview_meeting_signals(receivedAt,meetingId,id);
      CREATE INDEX IX_interview_meeting_signal_timeline ON interview_meeting_signals(meetingId,receivedAt,id);`);
  }

  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Meeting signal rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_meeting_signals WITH(TABLOCKX,HOLDLOCK))
         OR EXISTS(SELECT 1 FROM interview_meeting_signal_consents WITH(TABLOCKX,HOLDLOCK))
        THROW 51000,'Preserve meeting signal and consent history before rollback',1;
      DROP TABLE interview_meeting_signals;
      DROP TABLE interview_meeting_signal_consents;`);
  }
}
