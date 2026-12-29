import type { MigrationInterface, QueryRunner } from 'typeorm';
import { graduateRevision } from '../../recruitment/question-seed';
import { graduateQuestions } from '../../recruitment/graduate-questions';

export class RefreshGraduateQuestions1797322100000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    for (const [role, rows] of Object.entries(graduateQuestions)) {
      for (let index = 0; index < rows.length; index++) {
        const revision = graduateRevision(role, index + 1);
        if (!revision) continue;
        await q.query(`
          UPDATE dbo.interview_questions
          SET prompt=@0,rubricJson=@1,version=version+1,updatedAt=SYSUTCDATETIME()
          WHERE roleCode=@2 AND sortOrder=@3 AND version=1 AND isActive=1 AND prompt=@4
        `, [revision.prompt, revision.rubricJson, role, index + 1, revision.previous]);
      }
    }
  }

  async down(q: QueryRunner): Promise<void> {
    for (const [role, rows] of Object.entries(graduateQuestions)) {
      for (let index = 0; index < rows.length; index++) {
        const revision = graduateRevision(role, index + 1);
        if (!revision) continue;
        await q.query(`
          UPDATE dbo.interview_questions
          SET prompt=@0,rubricJson=@1,version=1,updatedAt=SYSUTCDATETIME()
          WHERE roleCode=@2 AND sortOrder=@3 AND version=2 AND prompt=@4 AND rubricJson=@5
        `, [revision.previous, revision.previousRubric, role, index + 1, revision.prompt, revision.rubricJson]);
      }
    }
  }
}
