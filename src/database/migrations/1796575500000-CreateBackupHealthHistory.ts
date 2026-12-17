import { MigrationInterface, QueryRunner } from 'typeorm';

/** Append-only, sanitized backup measurements. Does not mutate backup artifacts. */
export class CreateBackupHealthHistory1796575500000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Backup history migration must be transactional',1;
      CREATE TABLE backup_health_observations(
        id uniqueidentifier NOT NULL PRIMARY KEY, eventKey char(64) NOT NULL UNIQUE,
        sourceId uniqueidentifier NOT NULL, sourceLabel nvarchar(80) NOT NULL, configurationHash char(64) NOT NULL,manifestHash char(64) NOT NULL,
        observedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        health varchar(8) NOT NULL CHECK(health IN('healthy','stale','failed','unknown')),
        integrity varchar(12) NOT NULL CHECK(integrity IN('VERIFIED','FAILED','NOT VERIFIED')),
        bundleCreatedAt datetime2 NULL, ageMs bigint NULL CHECK(ageMs>=0), maxAgeMs bigint NOT NULL CHECK(maxAgeMs>0),
        verifiedBytes bigint NULL CHECK(verifiedBytes>=0),sqlArtifactIncluded bit NULL,
        alertsJson nvarchar(2000) NOT NULL CHECK(ISJSON(alertsJson)=1),
        CHECK((health IN('healthy','stale') AND integrity='VERIFIED' AND bundleCreatedAt IS NOT NULL AND ageMs IS NOT NULL AND verifiedBytes IS NOT NULL AND sqlArtifactIncluded IS NOT NULL) OR health IN('failed','unknown')));
      CREATE INDEX IX_backup_health_source ON backup_health_observations(sourceId,observedAt DESC,id) INCLUDE(health,integrity,sourceLabel);
      CREATE INDEX IX_backup_health_history ON backup_health_observations(observedAt DESC,id) INCLUDE(sourceId,health,sourceLabel);
      CREATE TABLE backup_health_acknowledgements(
        requestId uniqueidentifier NOT NULL PRIMARY KEY,actorId uniqueidentifier NOT NULL,requestHash char(64) NOT NULL,
        observationId uniqueidentifier NOT NULL REFERENCES backup_health_observations(id),
        reason varchar(16) NOT NULL CHECK(reason IN('investigating','maintenance','false_alarm')),
        createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
      CREATE INDEX IX_backup_health_ack_observation ON backup_health_acknowledgements(observationId,createdAt DESC);`);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Backup history rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM backup_health_observations WITH(TABLOCKX,HOLDLOCK)) OR EXISTS(SELECT 1 FROM backup_health_acknowledgements WITH(TABLOCKX,HOLDLOCK))
        THROW 51000,'Preserve backup history and acknowledgements before rollback',1;
      DROP TABLE backup_health_acknowledgements;DROP TABLE backup_health_observations;`);
  }
}
