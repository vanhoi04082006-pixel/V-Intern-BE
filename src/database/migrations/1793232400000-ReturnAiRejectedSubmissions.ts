import type { MigrationInterface, QueryRunner } from 'typeorm';

/** An AI return is not a human rework decision and must never forge a grade. */
export class ReturnAiRejectedSubmissions1793232400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE task_submissions DROP CONSTRAINT CK_task_submissions_status, CK_task_submissions_review;
      ALTER TABLE task_submissions WITH CHECK ADD CONSTRAINT CK_task_submissions_status
        CHECK(status IN ('submitted','approved','rework','withdrawn','ai_rework'));
      ALTER TABLE task_submissions WITH CHECK ADD CONSTRAINT CK_task_submissions_review CHECK (
        (status IN ('submitted','withdrawn') AND reviewerId IS NULL AND score IS NULL AND reviewedAt IS NULL)
        OR (status='ai_rework' AND reviewerId IS NULL AND score IS NULL AND reviewedAt IS NULL
            AND feedback IS NOT NULL AND LEN(feedback)>=10)
        OR (status IN ('approved','rework') AND reviewerId IS NOT NULL AND score IS NOT NULL AND reviewedAt IS NOT NULL)
      );
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      IF EXISTS (SELECT 1 FROM task_submissions WITH(TABLOCKX,HOLDLOCK) WHERE status='ai_rework')
        THROW 51032, 'Cannot remove AI return state while returned submissions exist. Roll back application only; keep this migration applied.', 1;
      ALTER TABLE task_submissions DROP CONSTRAINT CK_task_submissions_status, CK_task_submissions_review;
      ALTER TABLE task_submissions WITH CHECK ADD CONSTRAINT CK_task_submissions_status
        CHECK(status IN ('submitted','approved','rework','withdrawn'));
      ALTER TABLE task_submissions WITH CHECK ADD CONSTRAINT CK_task_submissions_review CHECK (
        (status IN ('submitted','withdrawn') AND reviewerId IS NULL AND score IS NULL AND reviewedAt IS NULL)
        OR (status IN ('approved','rework') AND reviewerId IS NOT NULL AND score IS NOT NULL AND reviewedAt IS NOT NULL)
      );
    `);
  }
}
