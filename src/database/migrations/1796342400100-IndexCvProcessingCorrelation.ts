import { MigrationInterface,QueryRunner } from 'typeorm';

/** Avoid reparsing every Agent JSON input for every CV row during monitor polling. */
export class IndexCvProcessingCorrelation1796342400100 implements MigrationInterface {
 async up(q:QueryRunner){
  await q.query(`ALTER TABLE agent_runs ADD businessResourceType AS CONVERT(nvarchar(64),JSON_VALUE(inputJson,'$.resourceType')) PERSISTED,
   businessResourceId AS TRY_CONVERT(uniqueidentifier,JSON_VALUE(inputJson,'$.resourceId')) PERSISTED`);
  await q.query('CREATE INDEX IX_agent_runs_business_resource ON agent_runs(businessResourceType,businessResourceId,createdAt DESC,id DESC) INCLUDE(agentId,status)');
  await q.query('CREATE INDEX IX_ai_runs_resource_time ON ai_runs(resourceType,resourceId,createdAt DESC,id DESC) INCLUDE(feature,model,provider,status)');
 }
 async down(q:QueryRunner){
  await q.query('DROP INDEX IX_ai_runs_resource_time ON ai_runs; DROP INDEX IX_agent_runs_business_resource ON agent_runs; ALTER TABLE agent_runs DROP COLUMN businessResourceType,businessResourceId');
 }
}
