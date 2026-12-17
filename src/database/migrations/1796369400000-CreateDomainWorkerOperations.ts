import { MigrationInterface, QueryRunner } from 'typeorm';

/** Operational metadata only. Existing domain tables retain job/lease/outcome authority. */
export class CreateDomainWorkerOperations1796369400000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE domain_queue_controls(
      queueKey varchar(32) NOT NULL PRIMARY KEY,paused bit NOT NULL DEFAULT 0,
      concurrencyLimit int NULL CHECK(concurrencyLimit BETWEEN 1 AND 64),
      version int NOT NULL DEFAULT 0 CHECK(version>=0),updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
      CREATE TABLE domain_workers(
      id uniqueidentifier NOT NULL PRIMARY KEY,queueKey varchar(32) NOT NULL REFERENCES domain_queue_controls(queueKey),
      instanceId uniqueidentifier NOT NULL,protocolVersion int NOT NULL CHECK(protocolVersion=1),
      enabled bit NOT NULL,localLimit int NOT NULL CHECK(localLimit BETWEEN 1 AND 64),
      activeClaims int NULL CHECK(activeClaims>=0),suspended bit NOT NULL DEFAULT 0,stopping bit NOT NULL DEFAULT 0,
      version int NOT NULL DEFAULT 0 CHECK(version>=0),registeredAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
      heartbeatAt datetime2 NOT NULL,lastTickAt datetime2 NULL);
      CREATE INDEX IX_domain_workers_queue ON domain_workers(queueKey,heartbeatAt DESC,id) INCLUDE(enabled,suspended,stopping,activeClaims);
      CREATE TABLE domain_worker_commands(
      requestId uniqueidentifier NOT NULL PRIMARY KEY,actorId uniqueidentifier NOT NULL,
      queueKey varchar(32) NOT NULL REFERENCES domain_queue_controls(queueKey),workerId uniqueidentifier NULL,
      requestHash char(64) NOT NULL,action varchar(24) NOT NULL,
      resultJson nvarchar(2000) NOT NULL CHECK(ISJSON(resultJson)=1),createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
      CREATE INDEX IX_domain_worker_commands_queue ON domain_worker_commands(queueKey,createdAt DESC,requestId);`);
    // Keep migrations immutable even if future releases register additional worker types.
    for (const queue of ['cv', 'mail', 'repository_access', 'participation', 'repository_sync', 'learning_alerts', 'admission_no_show', 'knowledge_recovery', 'telemetry_export']) {
      await q.query('INSERT INTO domain_queue_controls(queueKey) VALUES(@0)', [queue]);
    }
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Run guarded operational rollback inside a transaction',1;
      IF EXISTS(SELECT 1 FROM domain_worker_commands WITH(UPDLOCK,HOLDLOCK)) OR EXISTS(SELECT 1 FROM domain_workers WITH(UPDLOCK,HOLDLOCK))
      OR EXISTS(SELECT 1 FROM domain_queue_controls WITH(UPDLOCK,HOLDLOCK) WHERE version>0)
      THROW 51000,'Preserve operational commands and worker history before rollback',1;
      DROP TABLE domain_worker_commands;DROP TABLE domain_workers;DROP TABLE domain_queue_controls;`);
  }
}
