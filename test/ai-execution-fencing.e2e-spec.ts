import {randomUUID}from'node:crypto';
import {ConfigService}from'@nestjs/config';
import {DataSource}from'typeorm';
import source from'../src/database/data-source';
import {AgentStateStore}from'../src/agents/runtime/agent-state.store';
import {AiExecutionService}from'../src/ai/execution/ai-execution.service';
import {SqlAiLedger}from'../src/ai/execution/sql-ai-ledger';

describe('SQL AI dispatch and completion fences',()=>{
 let db:DataSource,state:AgentStateStore,ledger:SqlAiLedger,service:AiExecutionService;
 const actor=randomUUID(),config=new ConfigService({NODE_ENV:'fencing-qualification',AI_EXECUTION_MODE:'enforce',AI_EXECUTION_CUTOVER_ACK:'true',AI_EXECUTION_RATE_CARD_JSON:JSON.stringify({version:'fixture-v1',unit:'operator_credit',rates:{'fixture:model':{inputMicrosPerMillion:'1',outputMicrosPerMillion:'1'}}})});
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_HOST!=='127.0.0.1'||source.options.type!=='mssql')throw Error('Disposable SQL only');
  db=new DataSource({...source.options,database:name,synchronize:false,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic fence',N'not-an-authentication-hash','active')",[actor,actor+'@fixture.invalid']);
  state=new AgentStateStore(db);ledger=new SqlAiLedger(db,config);service=new AiExecutionService(config,ledger);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 async function fixture(){
  const run=await state.create({actorId:actor,requestId:randomUUID(),agentId:'cv-analyst',agentVersion:'1',promptVersion:'fixture-v1',policyVersion:'fixture-v1',input:{synthetic:true}});
  const lease=await state.claim(run.id,1000);
  const root=await service.prepare({feature:'fixture',userId:actor,resourceId:run.id,resourceType:'fixture',promptVersion:'fixture-v1',request:{task:'fixture',systemPrompt:'Synthetic',input:{},schemaName:'fixture',validate:x=>x}});
  await service.bind(root,run.id,run.deadlineAt,lease.owner);
  return {run,lease,root};
 }
 const reserve=(root:Awaited<ReturnType<typeof fixture>>['root'])=>ledger.reserve(root,{provider:'fixture',model:'model',phase:'initial'},{inputTokens:1,outputTokens:1,costMicros:'1',creditUnit:'operator_credit',rateCardVersion:'fixture-v1'},randomUUID());
 it('rejects stale-owner dispatch after takeover, while allowing accounting release with proof of no dispatch',async()=>{
  const f=await fixture(),permit=await reserve(f.root);
  await db.query('UPDATE agent_runs SET leaseExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[f.run.id]);await state.claim(f.run.id,1000);
  await expect(ledger.dispatch(permit)).rejects.toMatchObject({code:'AI_RUN_INTERRUPTED'});
  await expect(ledger.reserve(f.root,{provider:'fixture',model:'model',phase:'initial'},permit.quote,randomUUID())).rejects.toMatchObject({code:'AI_RUN_INTERRUPTED'});
  await ledger.release(permit);expect((await db.query('SELECT status FROM ai_execution_attempts WHERE id=@0',[permit.attemptId]))[0].status).toBe('released');
 });
 it('prevents commit when persisted cancellation wins',async()=>{
  const f=await fixture();await ledger.cancel(actor,f.root.executionId);
  await expect(state.complete(f.lease,{answer:'late'},f.root)).rejects.toMatchObject({code:'AGENT_LEASE_LOST'});
  expect((await state.get(actor,f.run.id)).outputJson).toBeNull();
 });
 it('preserves a successful commit when cancellation arrives afterward',async()=>{
  const f=await fixture();await state.complete(f.lease,{answer:'synthetic'},f.root);await ledger.cancel(actor,f.root.executionId);await state.cancel(actor,f.run.id);
  expect((await state.get(actor,f.run.id)).status).toBe('succeeded');
  expect((await db.query('SELECT status,cancelRequestedAt FROM ai_executions WHERE id=@0',[f.root.executionId]))[0]).toMatchObject({status:'committed',cancelRequestedAt:null});
 });
 async function domainFixture(){
  const f=await fixture();f.root.agentId='cv-analyst';await state.complete(f.lease,{answer:'synthetic'},f.root);
  const runId=randomUUID();await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,resourceType,resourceId,promptVersion,startedAt,executionId) VALUES(@0,'fixture','fixture','model','running','fixture',@1,'fixture-v1',SYSUTCDATETIME(),@2)",[runId,f.run.id,f.root.executionId]);
  expect((await db.query('SELECT status FROM ai_executions WHERE id=@0',[f.root.executionId]))[0].status).toBe('validated');return {...f,runId};
 }
 it('does not persist a model-derived domain result if cancellation wins after graph validation',async()=>{
  const f=await domainFixture();await ledger.cancel(actor,f.root.executionId);
  await expect(db.transaction(async em=>{await service.guardDomainCommit(em,f.runId);await em.query("UPDATE ai_runs SET status='succeeded' WHERE id=@0",[f.runId]);})).rejects.toMatchObject({code:'AI_RUN_INTERRUPTED'});
  expect((await db.query('SELECT status FROM ai_runs WHERE id=@0',[f.runId]))[0].status).toBe('running');
 });
 it('rolls back root acceptance with a failed domain transaction, and preserves a winning commit against later cancellation',async()=>{
  const f=await domainFixture();
  await expect(db.transaction(async em=>{await service.guardDomainCommit(em,f.runId);throw Error('Synthetic domain rollback');})).rejects.toThrow('Synthetic domain rollback');
  expect((await db.query('SELECT status FROM ai_executions WHERE id=@0',[f.root.executionId]))[0].status).toBe('validated');
  await db.transaction(async em=>{await service.guardDomainCommit(em,f.runId);await em.query("UPDATE ai_runs SET status='succeeded' WHERE id=@0",[f.runId]);});await ledger.cancel(actor,f.root.executionId);
  expect((await db.query('SELECT status,cancelRequestedAt FROM ai_executions WHERE id=@0',[f.root.executionId]))[0]).toMatchObject({status:'committed',cancelRequestedAt:null});
 });
});
