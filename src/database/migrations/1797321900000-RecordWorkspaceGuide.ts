import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordWorkspaceGuide1797321900000 implements MigrationInterface {
  name = 'RecordWorkspaceGuide1797321900000';

  async up(query: QueryRunner) {
    await query.query(`CREATE TABLE workspace_guide_completions (
      userId uniqueidentifier NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      completedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME())`);
  }

  async down(query: QueryRunner) {
    await query.query(`IF EXISTS (SELECT 1 FROM workspace_guide_completions)
      THROW 51000, 'Workspace guide preferences must be preserved.', 1;
      DROP TABLE workspace_guide_completions;`);
  }
}
