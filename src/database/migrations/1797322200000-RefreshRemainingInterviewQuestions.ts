import type { MigrationInterface, QueryRunner } from 'typeorm';
import { graduateSupplementRevision } from '../../recruitment/question-seed';
import { RECRUITMENT_ROLE_CODES } from '../../recruitment/recruitment-roles';

export class RefreshRemainingInterviewQuestions1797322200000 implements MigrationInterface {
  private async revise(query: QueryRunner, undo: boolean) {
    const orders = [9, 10, 11, 12, 13, ...Array.from({ length: 12 }, (_, index) => 100 + index)];
    for (const role of RECRUITMENT_ROLE_CODES) for (const order of orders) {
      const row = graduateSupplementRevision(role, order);
      if (!row) continue;
      const [before, after] = undo ? [
        [row.prompt, row.rubricJson, 2], [row.previous, row.previousRubric, 1],
      ] : [[row.previous, row.previousRubric, 1], [row.prompt, row.rubricJson, 2]];
      await query.query(`UPDATE dbo.interview_questions
        SET prompt=@0,rubricJson=@1,version=@2,updatedAt=SYSUTCDATETIME()
        WHERE roleCode=@3 AND sortOrder=@4 AND version=@5 AND isActive=1
          AND prompt COLLATE Latin1_General_100_BIN2=@6
          AND (@8=0 OR rubricJson COLLATE Latin1_General_100_BIN2=@7)`,
      [...after, role, order, before[2], before[0], before[1], undo ? 1 : 0]);
    }
  }

  async up(query: QueryRunner): Promise<void> { await this.revise(query, false); }
  async down(query: QueryRunner): Promise<void> { await this.revise(query, true); }
}
