import {randomUUID}from'node:crypto';
import {Test,TestingModule}from'@nestjs/testing';
import {DataSource}from'typeorm';
import source from'../src/database/data-source';
import {AppModule}from'../src/app.module';
import {ensureRbac}from'../src/bootstrap/ensure-rbac';
import {businessAgentResources}from'./fixtures/business-agent-resources';
import {AI_PROVIDER_TOKEN,AiProvider}from'../src/ai/ai-provider.interface';
import {AiMentorService}from'../src/ai/mentor/ai-mentor.service';
import {AiMentorConversation}from'../src/ai/mentor/entities/ai-mentor-conversation.entity';
import {AiExecutionService}from'../src/ai/execution/ai-execution.service';
import {SqlAiLedger}from'../src/ai/execution/sql-ai-ledger';

describe('actual Nest mentor domain commits with enforced SQL accounting',()=>{
 let db:DataSource,module:TestingModule,actor:string,service:AiMentorService;
 const names=['AI_EXECUTION_MODE','AI_EXECUTION_CUTOVER_ACK','AI_EXECUTION_RATE_CARD_JSON','AI_EXECUTION_MAX_COST_MICROS','AI_EXECUTION_ENV_QUOTA_MICROS','AI_EXECUTION_ACTOR_QUOTA_MICROS']as const;
 const prior=new Map(names.map(k=>[k,process.env[k]]));
 const provider:AiProvider={name:'fixture',model:'fixture',async generateStructured(request){
  const decision=request.task==='business-agent-decision';
  const raw=decision?{action:(request.input.observations as unknown[]).length?'final':'tool',query:(request.input.observations as unknown[]).length?'':'synthetic verification'}:{answer:'Synthetic guidance: verify the supplied input with deterministic tests.',summary:'Synthetic context.',followUps:['Which boundary should I test?']};
  return {data:request.validate(raw),provider:'fixture',model:'fixture',inputTokens:1,outputTokens:1,latencyMs:1};
 }};
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_HOST!=='127.0.0.1'||source.options.type!=='mssql')throw Error('Disposable SQL only');
  Object.assign(process.env,{AI_EXECUTION_MODE:'enforce',AI_EXECUTION_CUTOVER_ACK:'true',AI_EXECUTION_RATE_CARD_JSON:JSON.stringify({version:'fixture-v1',unit:'operator_credit',rates:{'fixture:fixture':{inputMicrosPerMillion:'1',outputMicrosPerMillion:'1'}}}),AI_EXECUTION_MAX_COST_MICROS:'1000000',AI_EXECUTION_ENV_QUOTA_MICROS:'1000000',AI_EXECUTION_ACTOR_QUOTA_MICROS:'1000000'});
  db=new DataSource({...source.options,database:name,synchronize:false,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});await ensureRbac(db);
  const resources=await businessAgentResources(db);actor=resources.intern;
  module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(DataSource).useValue(db).overrideProvider(AI_PROVIDER_TOKEN).useValue(provider).compile();
  service=module.get(AiMentorService);
 },120000);
 afterAll(async()=>{if(module)await module.close();if(db?.isInitialized)await db.destroy();for(const k of names){const v=prior.get(k);if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const create=()=>db.getRepository(AiMentorConversation).save({id:randomUUID(),userId:actor,status:'active' as const});
 it('commits the assistant and root together after the actual model/tool/domain chain',async()=>{
  const conversation=await create(),result=await service.sendMessage(actor,conversation.id,'Review synthetic input validation.',{actorId:actor});
  const [row]=await db.query('SELECT e.status FROM ai_mentor_messages m JOIN ai_runs a ON a.id=m.aiRunId JOIN ai_executions e ON e.id=a.executionId WHERE m.id=@0',[result.assistantMessage.id]);
  expect(row.status).toBe('committed');expect(result.assistantMessage.content).toContain('Synthetic guidance');
 });
 it('keeps the saved user message but never inserts an assistant when persisted cancellation wins before domain acceptance',async()=>{
  const conversation=await create(),execution=module.get(AiExecutionService),ledger=module.get(SqlAiLedger),original=execution.guardDomainCommit.bind(execution);
  const guard=jest.spyOn(execution,'guardDomainCommit').mockImplementationOnce(async(em,id)=>{
   const [run]=await db.query('SELECT executionId FROM ai_runs WHERE id=@0',[id]);await ledger.cancel(actor,run.executionId);await original(em,id);
  });
  try{await expect(service.sendMessage(actor,conversation.id,'Another synthetic question.',{actorId:actor})).rejects.toMatchObject({response:{code:'AI_RUN_INTERRUPTED'}});}finally{guard.mockRestore();}
  const rows:Array<{role:string}>=await db.query('SELECT role FROM ai_mentor_messages WHERE conversationId=@0',[conversation.id]);expect(rows).toEqual([{role:'user'}]);
 });
});
