import { MigrationInterface,QueryRunner } from 'typeorm';
/** Catalog entry only; the API exposes management only after a cooperating claim hook exists. */
export class RegisterPlanningWorker1796380800100 implements MigrationInterface{
 async up(q:QueryRunner){await q.query("IF NOT EXISTS(SELECT 1 FROM domain_queue_controls WHERE queueKey='planning') INSERT INTO domain_queue_controls(queueKey) VALUES('planning')");}
 async down(q:QueryRunner){await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Planning catalog rollback must be transactional',1;
  IF EXISTS(SELECT 1 FROM domain_workers WHERE queueKey='planning') OR EXISTS(SELECT 1 FROM domain_worker_commands WHERE queueKey='planning')
   OR EXISTS(SELECT 1 FROM domain_queue_controls WHERE queueKey='planning' AND (version<>0 OR paused<>0 OR concurrencyLimit IS NOT NULL))
   THROW 51000,'Preserve planning worker history before rollback',1;
  DELETE FROM domain_queue_controls WHERE queueKey='planning';`);}
}
