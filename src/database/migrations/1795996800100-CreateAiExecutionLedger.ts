import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive, opt-in ledger. No primary data seed/reset or retention deletion. */
export class CreateAiExecutionLedger1795996800100 implements MigrationInterface {
  name = 'CreateAiExecutionLedger1795996800100';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE ai_executions (
      id uniqueidentifier NOT NULL CONSTRAINT PK_ai_executions PRIMARY KEY,
      actorId uniqueidentifier NULL,featureId nvarchar(64) NOT NULL,resourceType nvarchar(64) NOT NULL,resourceId nvarchar(64) NOT NULL,
      contextHash varchar(64) NOT NULL,contextGeneration int NOT NULL DEFAULT 0,promptVersion nvarchar(128) NOT NULL,policyVersion nvarchar(128) NOT NULL,
      metadataJson nvarchar(max) NOT NULL,deadlineAt datetime2 NOT NULL,cancelRequestedAt datetime2 NULL,
      generation int NOT NULL DEFAULT 1,status nvarchar(24) NOT NULL DEFAULT 'active',attemptsUsed int NOT NULL DEFAULT 0,stepsUsed int NOT NULL DEFAULT 0,toolsUsed int NOT NULL DEFAULT 0,
      heldTokens bigint NOT NULL DEFAULT 0,actualTokens bigint NOT NULL DEFAULT 0,heldMicros bigint NOT NULL DEFAULT 0,actualMicros bigint NOT NULL DEFAULT 0,
      createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),rv rowversion,
      CONSTRAINT CK_ai_execution_metadata CHECK(ISJSON(metadataJson)=1 AND DATALENGTH(metadataJson)<=16384),
      CONSTRAINT CK_ai_execution_counts CHECK(attemptsUsed>=0 AND stepsUsed>=0 AND toolsUsed>=0 AND heldTokens>=0 AND actualTokens>=0 AND heldMicros>=0 AND actualMicros>=0),
      CONSTRAINT CK_ai_execution_status CHECK(status IN('active','validated','committed','failed','cancelled'))
    )`);
    await q.query('CREATE INDEX IX_ai_executions_active ON ai_executions(status,deadlineAt) INCLUDE(actorId,featureId)');
    await q.query(`CREATE TABLE ai_budget_accounts (
      id varchar(64) NOT NULL CONSTRAINT PK_ai_budget_accounts PRIMARY KEY,scope nvarchar(16) NOT NULL,unit nvarchar(32) NOT NULL,
      limitMicros bigint NOT NULL,heldMicros bigint NOT NULL DEFAULT 0,spentMicros bigint NOT NULL DEFAULT 0,legacyHoldMicros bigint NOT NULL DEFAULT 0,
      windowStart datetime2 NOT NULL,createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),rv rowversion,
      CONSTRAINT CK_ai_account_counts CHECK(limitMicros>=0 AND heldMicros>=0 AND spentMicros>=0 AND legacyHoldMicros>=0)
    )`);
    await q.query(`CREATE TABLE ai_execution_attempts (
      id uniqueidentifier NOT NULL CONSTRAINT PK_ai_execution_attempts PRIMARY KEY,reservationId uniqueidentifier NOT NULL CONSTRAINT UQ_ai_reservation_id UNIQUE,
      executionId uniqueidentifier NOT NULL,operationKey uniqueidentifier NOT NULL,ordinal int NOT NULL,generation int NOT NULL,
      provider nvarchar(32) NOT NULL,requestedModel nvarchar(128) NOT NULL,actualModel nvarchar(128) NULL,phase nvarchar(24) NOT NULL,
      quoteInput bigint NOT NULL,quoteOutput bigint NOT NULL,quoteMicros bigint NOT NULL,unit nvarchar(32) NOT NULL,rateCardVersion nvarchar(64) NOT NULL,
      actualInput bigint NULL,actualOutput bigint NULL,actualMicros bigint NULL,receiptHash varchar(64) NULL,
      status nvarchar(24) NOT NULL DEFAULT 'reserved',safeCode nvarchar(64) NULL,dispatchedAt datetime2 NULL,settledAt datetime2 NULL,
      createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),updatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_ai_attempt_execution FOREIGN KEY(executionId) REFERENCES ai_executions(id),
      CONSTRAINT UQ_ai_attempt_operation UNIQUE(executionId,operationKey),CONSTRAINT UQ_ai_attempt_ordinal UNIQUE(executionId,ordinal),
      CONSTRAINT CK_ai_attempt_status CHECK(status IN('reserved','dispatched','settled','unknown','released','conflict')),
      CONSTRAINT CK_ai_attempt_counts CHECK(quoteInput>=0 AND quoteOutput>=0 AND quoteMicros>=0 AND (actualMicros IS NULL OR actualMicros>=0))
    )`);
    await q.query('CREATE INDEX IX_ai_attempt_unknown ON ai_execution_attempts(status,createdAt) INCLUDE(executionId,quoteMicros)');
    await q.query(`CREATE TABLE ai_budget_allocations (
      attemptId uniqueidentifier NOT NULL,accountId varchar(64) NOT NULL,CONSTRAINT PK_ai_budget_allocations PRIMARY KEY(attemptId,accountId),
      CONSTRAINT FK_ai_allocation_attempt FOREIGN KEY(attemptId) REFERENCES ai_execution_attempts(id),
      CONSTRAINT FK_ai_allocation_account FOREIGN KEY(accountId) REFERENCES ai_budget_accounts(id)
    )`);
    await q.query(`CREATE TABLE ai_budget_settlements (
      id uniqueidentifier NOT NULL CONSTRAINT PK_ai_settlements PRIMARY KEY,attemptId uniqueidentifier NOT NULL,version int NOT NULL,
      receiptHash varchar(64) NOT NULL,kind nvarchar(32) NOT NULL,deltaMicros bigint NOT NULL,reasonCode nvarchar(64) NULL,
      evidenceHash varchar(64) NULL,actorId uniqueidentifier NULL,createdAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_ai_settlement_attempt FOREIGN KEY(attemptId) REFERENCES ai_execution_attempts(id),CONSTRAINT UQ_ai_settlement_version UNIQUE(attemptId,version)
    )`);
    await q.query('ALTER TABLE agent_runs ADD executionId uniqueidentifier NULL');
    await q.query('ALTER TABLE ai_runs ADD executionId uniqueidentifier NULL');
    await q.query('CREATE INDEX IX_ai_runs_execution ON ai_runs(executionId) WHERE executionId IS NOT NULL');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("IF EXISTS(SELECT 1 FROM ai_executions) THROW 51000,N'AI ledger rollback requires reviewed accounting preservation; refusing destructive rollback',1");
    await q.query('DROP INDEX IX_ai_runs_execution ON ai_runs; ALTER TABLE ai_runs DROP COLUMN executionId; ALTER TABLE agent_runs DROP COLUMN executionId');
    await q.query('DROP TABLE ai_budget_settlements; DROP TABLE ai_budget_allocations; DROP TABLE ai_execution_attempts; DROP TABLE ai_budget_accounts; DROP TABLE ai_executions');
  }
}
