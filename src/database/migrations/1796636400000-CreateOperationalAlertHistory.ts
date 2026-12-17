import { MigrationInterface,QueryRunner } from 'typeorm';
export class CreateOperationalAlertHistory1796636400000 implements MigrationInterface {
 async up(runner:QueryRunner):Promise<void>{await runner.query(`
 CREATE TABLE operational_alert_sources(
  sourceId varchar(64) NOT NULL PRIMARY KEY,ownerId uniqueidentifier NOT NULL,fencingToken bigint NOT NULL,leaseUntil datetime2(3) NOT NULL,
  lastSampleAt datetime2(3) NULL,lastErrorCode varchar(64) NULL,updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_operational_alert_fence CHECK(fencingToken>=1));
 CREATE TABLE operational_alert_events(
  id uniqueidentifier NOT NULL PRIMARY KEY,sourceId varchar(64) NOT NULL REFERENCES operational_alert_sources(sourceId),
  policyVersion varchar(64) NOT NULL,code varchar(64) NOT NULL,state varchar(24) NOT NULL,severity varchar(16) NOT NULL,
  observedValue float NULL,threshold float NULL,unit varchar(24) NOT NULL,windowCode varchar(32) NOT NULL,observedAt datetime2(3) NOT NULL,
  CONSTRAINT CK_operational_alert_state CHECK(state IN('firing','clear','unknown','not_applicable')),
  CONSTRAINT CK_operational_alert_severity CHECK(severity IN('warning','critical')));
 CREATE INDEX IX_operational_alert_history ON operational_alert_events(observedAt DESC,id) INCLUDE(sourceId,code,state,severity);
 CREATE INDEX IX_operational_alert_source ON operational_alert_events(sourceId,code,observedAt DESC,id) INCLUDE(state);
 CREATE TABLE operational_alert_current(
  sourceId varchar(64) NOT NULL REFERENCES operational_alert_sources(sourceId),code varchar(64) NOT NULL,
  eventId uniqueidentifier NOT NULL REFERENCES operational_alert_events(id),policyVersion varchar(64) NOT NULL,state varchar(24) NOT NULL,
  severity varchar(16) NOT NULL,observedValue float NULL,threshold float NULL,unit varchar(24) NOT NULL,windowCode varchar(32) NOT NULL,
  observedAt datetime2(3) NOT NULL,CONSTRAINT PK_operational_alert_current PRIMARY KEY(sourceId,code));
 CREATE TABLE operational_alert_acknowledgements(
  requestId uniqueidentifier NOT NULL PRIMARY KEY,eventId uniqueidentifier NOT NULL REFERENCES operational_alert_events(id),
  actorId uniqueidentifier NOT NULL REFERENCES users(id),requestHash char(64) NOT NULL,reason varchar(24) NOT NULL,
  createdAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CONSTRAINT CK_operational_alert_reason CHECK(reason IN('investigating','maintenance','false_alarm')));
 CREATE INDEX IX_operational_alert_ack ON operational_alert_acknowledgements(eventId,createdAt DESC);`);}
 async down(runner:QueryRunner):Promise<void>{await runner.query(`
 IF EXISTS(SELECT 1 FROM operational_alert_sources WITH(TABLOCKX,HOLDLOCK)) OR EXISTS(SELECT 1 FROM operational_alert_events WITH(TABLOCKX,HOLDLOCK))
  OR EXISTS(SELECT 1 FROM operational_alert_current WITH(TABLOCKX,HOLDLOCK)) OR EXISTS(SELECT 1 FROM operational_alert_acknowledgements WITH(TABLOCKX,HOLDLOCK))
  THROW 51000,'Operational alert history must be preserved; populated rollback is forbidden',1;
 DROP TABLE operational_alert_acknowledgements;DROP TABLE operational_alert_current;DROP TABLE operational_alert_events;DROP TABLE operational_alert_sources;`);}
}
