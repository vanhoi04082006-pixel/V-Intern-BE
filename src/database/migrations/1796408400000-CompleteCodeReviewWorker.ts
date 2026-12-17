import { MigrationInterface,QueryRunner } from 'typeorm';
/** Retain per-attempt payloads when an operator explicitly starts a new execution. */
export class CompleteCodeReviewWorker1796408400000 implements MigrationInterface{
 async up(q:QueryRunner){await q.query(`ALTER TABLE code_review_attempts ADD inputHash char(64) NULL,evidenceJson nvarchar(max) NULL,
  resultJson nvarchar(max) NULL,CONSTRAINT CK_review_attempt_evidence CHECK(evidenceJson IS NULL OR ISJSON(evidenceJson)=1),
  CONSTRAINT CK_review_attempt_result CHECK(resultJson IS NULL OR ISJSON(resultJson)=1);
  IF NOT EXISTS(SELECT 1 FROM domain_queue_controls WHERE queueKey='code_review') INSERT INTO domain_queue_controls(queueKey) VALUES('code_review');`);}
 async down(q:QueryRunner){await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Code review worker rollback must be transactional',1;
  IF EXISTS(SELECT 1 FROM code_review_attempts WHERE inputHash IS NOT NULL OR evidenceJson IS NOT NULL OR resultJson IS NOT NULL)
   OR EXISTS(SELECT 1 FROM domain_workers WHERE queueKey='code_review') OR EXISTS(SELECT 1 FROM domain_worker_commands WHERE queueKey='code_review')
   OR EXISTS(SELECT 1 FROM domain_queue_controls WHERE queueKey='code_review' AND (version<>0 OR paused<>0 OR concurrencyLimit IS NOT NULL))
   THROW 51000,'Preserve code review worker observations before rollback',1;
  DELETE FROM domain_queue_controls WHERE queueKey='code_review';
  ALTER TABLE code_review_attempts DROP CONSTRAINT CK_review_attempt_evidence,CK_review_attempt_result;
  ALTER TABLE code_review_attempts DROP COLUMN inputHash,evidenceJson,resultJson;`);}
}
