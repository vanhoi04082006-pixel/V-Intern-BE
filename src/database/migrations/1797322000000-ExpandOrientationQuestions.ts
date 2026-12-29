import type { MigrationInterface, QueryRunner } from 'typeorm';
import { orientationExample } from '../../recruitment/orientation-example';

export class ExpandOrientationQuestions1797322000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      DECLARE @legacy sysname = (
        SELECT name FROM sys.check_constraints
        WHERE parent_object_id=OBJECT_ID('dbo.orientation_attempts')
          AND COL_NAME(parent_object_id,parent_column_id)='correct'
      );
      IF @legacy IS NOT NULL BEGIN
        DECLARE @drop nvarchar(300) = N'ALTER TABLE dbo.orientation_attempts DROP CONSTRAINT '+QUOTENAME(@legacy);
        EXEC sys.sp_executesql @drop;
      END;
      ALTER TABLE dbo.orientation_attempts ADD CONSTRAINT CK_orientation_attempts_correct CHECK(correct BETWEEN 0 AND 20);
    `);
    await q.query(`
      IF NOT EXISTS(SELECT 1 FROM dbo.orientation_versions WHERE authorId IS NOT NULL)
        INSERT dbo.orientation_versions(rules,questions) VALUES(@0,@1)
    `, [orientationExample.rules, JSON.stringify(orientationExample.questions)]);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      IF EXISTS(SELECT 1 FROM dbo.orientation_versions v WHERE
        (SELECT COUNT(*) FROM OPENJSON(v.questions))<>5 AND
        (v.authorId IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.recruitment_profiles p WHERE p.orientationVersion=v.version)
          OR EXISTS(SELECT 1 FROM dbo.orientation_attempts a WHERE a.version=v.version)))
        THROW 51000, 'Existing orientation versions must be preserved.', 1;
      DELETE FROM dbo.orientation_versions WHERE authorId IS NULL AND rules=@0;
      ALTER TABLE dbo.orientation_attempts DROP CONSTRAINT CK_orientation_attempts_correct;
      ALTER TABLE dbo.orientation_attempts ADD CONSTRAINT CK_orientation_attempts_legacy_correct CHECK(correct BETWEEN 0 AND 5);
    `, [orientationExample.rules]);
  }
}
