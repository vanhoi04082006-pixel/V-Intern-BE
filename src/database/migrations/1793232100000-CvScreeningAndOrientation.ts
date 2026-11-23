import { MigrationInterface, QueryRunner } from 'typeorm';

export class CvScreeningAndOrientation1793232100000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE recruitment_profiles ADD orientationPending bit NOT NULL CONSTRAINT DF_recruitment_orientation DEFAULT 0, orientationVersion int NULL;
      ALTER TABLE cv_applications DROP CONSTRAINT CK_cv_status;
      ALTER TABLE cv_applications ADD CONSTRAINT CK_cv_status CHECK(status IN('unverified','queued','analyzing','needs_information','waitlisted','booked','cancelled','deferred','failed','cv_rejected'));
      ALTER TABLE interview_admissions ADD cvRevision int NULL, cvFileId uniqueidentifier NULL, cvFileFormat varchar(4) NULL, cvFactsJson nvarchar(max) NULL;
      CREATE TABLE orientation_versions(
        version int IDENTITY(1,1) PRIMARY KEY, rules nvarchar(4000) NOT NULL, questions nvarchar(max) NOT NULL,
        authorId uniqueidentifier NULL, createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE TABLE orientation_attempts(
        id uniqueidentifier PRIMARY KEY DEFAULT NEWID(), profileId uniqueidentifier NOT NULL REFERENCES recruitment_profiles(id),
        version int NOT NULL REFERENCES orientation_versions(version), correct int NOT NULL CHECK(correct BETWEEN 0 AND 5),
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE TABLE cv_screening_rubrics(
        version int IDENTITY(1,1) PRIMARY KEY, roundId uniqueidentifier NOT NULL REFERENCES recruitment_rounds(id),
        authorId uniqueidentifier NOT NULL, rubric nvarchar(max) NOT NULL, createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_cv_rubrics_round ON cv_screening_rubrics(roundId,version DESC);
      CREATE TABLE cv_screening_reports(
        applicationId uniqueidentifier NOT NULL REFERENCES cv_applications(id), revision int NOT NULL, rubricVersion int NOT NULL REFERENCES cv_screening_rubrics(version),
        aiRunId uniqueidentifier NOT NULL, score int NULL CHECK(score BETWEEN 0 AND 100), report nvarchar(max) NOT NULL,
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_cv_screening_reports PRIMARY KEY(applicationId,revision,rubricVersion)
      );
    `);
    await q.query('INSERT INTO orientation_versions(rules,questions) VALUES(@0,@1)', [
      'Bảo mật: chỉ chia sẻ tài liệu công việc với người được phép.\nSự cố: báo ngay cho người hướng dẫn.\nVắng mặt: báo trước cho người hướng dẫn nếu có thể.\nTiến độ: cập nhật công việc đã làm và vướng mắc.\nBàn giao: lưu tài liệu ở nơi nhóm quy định.',
      JSON.stringify([
        { text: 'Ai được nhận tài liệu nội bộ?', options: ['Người được phép', 'Bạn bè', 'Bất cứ ai'], answer: 0 },
        { text: 'Khi phát hiện sự cố, bạn làm gì?', options: ['Bỏ qua', 'Báo người hướng dẫn', 'Chờ đến cuối đợt'], answer: 1 },
        { text: 'Khi biết mình cần nghỉ, bạn làm gì?', options: ['Báo trước nếu có thể', 'Tự nghỉ', 'Nhờ người khác đăng nhập hộ'], answer: 0 },
        { text: 'Báo cáo tiến độ cần nêu gì?', options: ['Tên dự án', 'Tên người hướng dẫn', 'Việc đã làm và vướng mắc'], answer: 2 },
        { text: 'Tài liệu bàn giao nên lưu ở đâu?', options: ['Nơi nhóm quy định', 'Trang công khai', 'Tài khoản cá nhân của người khác'], answer: 0 },
      ]),
    ]);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      IF EXISTS(SELECT 1 FROM cv_screening_reports UNION ALL SELECT 1 FROM orientation_attempts UNION ALL SELECT 1 FROM cv_screening_rubrics UNION ALL SELECT 1 FROM orientation_versions WHERE authorId IS NOT NULL)
        THROW 51000, 'CV screening or orientation data must be preserved.', 1;
      DROP TABLE cv_screening_reports, cv_screening_rubrics, orientation_attempts, orientation_versions;
      ALTER TABLE interview_admissions DROP COLUMN cvRevision,cvFileId,cvFileFormat,cvFactsJson;
      ALTER TABLE cv_applications DROP CONSTRAINT CK_cv_status;
      ALTER TABLE cv_applications ADD CONSTRAINT CK_cv_status CHECK(status IN('unverified','queued','analyzing','needs_information','waitlisted','booked','cancelled','deferred','failed'));
      ALTER TABLE recruitment_profiles DROP CONSTRAINT DF_recruitment_orientation;
      ALTER TABLE recruitment_profiles DROP COLUMN orientationPending,orientationVersion;
    `);
  }
}
