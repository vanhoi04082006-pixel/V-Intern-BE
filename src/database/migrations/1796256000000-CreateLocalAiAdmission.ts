import { MigrationInterface, QueryRunner } from 'typeorm';
export class CreateLocalAiAdmission1796256000000 implements MigrationInterface {
  async up(q:QueryRunner):Promise<void>{
    await q.query(`CREATE TABLE ai_local_control(id int NOT NULL PRIMARY KEY CHECK(id=1),paused bit NOT NULL DEFAULT 0,globalLimit int NOT NULL DEFAULT 1 CHECK(globalLimit BETWEEN 1 AND 64),modelLimit int NOT NULL DEFAULT 1 CHECK(modelLimit BETWEEN 1 AND 64),featureLimit int NOT NULL DEFAULT 1 CHECK(featureLimit BETWEEN 1 AND 64),queueLimit int NOT NULL DEFAULT 100 CHECK(queueLimit BETWEEN 1 AND 10000),version int NOT NULL DEFAULT 0,initialized bit NOT NULL DEFAULT 0)`);
    await q.query('INSERT INTO ai_local_control(id) VALUES(1)');
    await q.query(`CREATE TABLE ai_local_jobs(id uniqueidentifier NOT NULL PRIMARY KEY,requestId uniqueidentifier NULL,actorId uniqueidentifier NULL,feature nvarchar(128) NOT NULL,model nvarchar(128) NOT NULL,status varchar(16) NOT NULL CHECK(status IN('QUEUED','PROCESSING','COMPLETED','FAILED','CANCELLED','TIMED_OUT')),owner uniqueidentifier NOT NULL,capacityHeld bit NOT NULL DEFAULT 0,priority int NOT NULL CHECK(priority BETWEEN 0 AND 10),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),startedAt datetime2 NULL,completedAt datetime2 NULL,deadlineAt datetime2 NOT NULL,leaseUntil datetime2 NULL,errorCode varchar(64) NULL)`);
    await q.query('CREATE INDEX IX_ai_local_jobs_admission ON ai_local_jobs(status,capacityHeld,createdAt) INCLUDE(model,feature,priority,leaseUntil)');
  }
  async down(q:QueryRunner):Promise<void>{
    const [row]=await q.query('SELECT COUNT(*) active FROM ai_local_jobs WHERE capacityHeld=1 OR status=\'QUEUED\'');
    if(Number(row.active)>0)throw Error('Drain local AI admission before rollback.');
    await q.query('DROP TABLE ai_local_jobs');await q.query('DROP TABLE ai_local_control');
  }
}
