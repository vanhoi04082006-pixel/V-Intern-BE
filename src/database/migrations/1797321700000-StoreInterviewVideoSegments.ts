import { MigrationInterface, QueryRunner } from 'typeorm';

export class StoreInterviewVideoSegments1797321700000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE interview_video_segments (
      sessionId uniqueidentifier NOT NULL REFERENCES interview_sessions(id),
      id uniqueidentifier NOT NULL,
      createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
      media varbinary(max) NOT NULL,
      mediaBytes AS DATALENGTH(media),
      CONSTRAINT PK_interview_video_segments PRIMARY KEY(sessionId,id),
      CONSTRAINT CK_interview_video_size CHECK(DATALENGTH(media) BETWEEN 4 AND 1048576)
    );
    CREATE INDEX IX_interview_video_retention ON interview_video_segments(createdAt,sessionId,id);
    CREATE INDEX IX_interview_video_session_order ON interview_video_segments(sessionId,createdAt,id);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF EXISTS(SELECT 1 FROM interview_video_segments WITH(TABLOCKX,HOLDLOCK))
      THROW 51000,'Preserve interview recordings before rollback',1;
      DROP TABLE interview_video_segments;`);
  }
}
