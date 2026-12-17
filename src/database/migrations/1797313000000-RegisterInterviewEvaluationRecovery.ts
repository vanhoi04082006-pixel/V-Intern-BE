import { MigrationInterface, QueryRunner } from 'typeorm';

export class RegisterInterviewEvaluationRecovery1797313000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Evaluation recovery migration must be transactional',1;
      INSERT INTO domain_queue_controls(queueKey,paused,concurrencyLimit,version) VALUES('interview_evaluation',0,NULL,0);
      CREATE INDEX IX_interview_evaluation_recovery ON interview_sessions(status,evaluationStartedAt,id) INCLUDE(updatedAt);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Evaluation recovery rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM domain_workers WITH(TABLOCKX,HOLDLOCK) WHERE queueKey='interview_evaluation')
        OR EXISTS(SELECT 1 FROM domain_worker_commands WITH(TABLOCKX,HOLDLOCK) WHERE queueKey='interview_evaluation')
        THROW 51000,'Preserve evaluation worker history before rollback',1;
      DELETE FROM domain_queue_controls WHERE queueKey='interview_evaluation';
      DROP INDEX IX_interview_evaluation_recovery ON interview_sessions;`);
  }
}
