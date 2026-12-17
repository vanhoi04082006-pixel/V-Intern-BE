import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { AiGenerationService } from '../src/ai-generation/ai-generation.service';
import { DomainWorkerOperations } from '../src/operations/domain-worker-operations.service';
import { claimPlanningJob,startPlanningAttempt,finishPlanningAttempt } from '../src/ai-generation/planning-job-state';
import { AI_PROVIDER_TOKEN,AiProvider,AiStructuredRequest } from '../src/ai/ai-provider.interface';
import { scriptedBusinessDecision } from './fixtures/business-agent-provider';
import { AiService } from '../src/ai/ai.service';
import { PlanningJobOperations } from '../src/ai-generation/planning-job-operations.service';

describe('Planning Admin commands and real paged metadata on native isolated SQL',()=>{
 let app:INestApplication,db:DataSource,generation:AiGenerationService,admin:string,intern:string,actor:string,creator:string,project:string,session:string,student:string;
 let modelCalls=0;
 const provider:AiProvider={name:'fixture',model:'planning-scripted',generateStructured:async<T>(req:AiStructuredRequest<T>)=>{
  modelCalls++;const control=scriptedBusinessDecision(req,'fixture','planning-scripted');if(control)return control;
  const context=req.input.session as {startDate:string|Date};const start=new Date(context.startDate),end=new Date(start.getTime()+7*86400000);
  const raw={sprints:[{name:'Triển khai kiểm thử API',goal:'Hoàn thiện hợp đồng kiểm thử',startDate:start.toISOString(),endDate:end.toISOString(),tasks:[{key:'test-api',title:'Kiểm thử API theo đặc tả',description:'Viết kiểm thử xác định cho API nhiệm vụ.',priority:'high',storyPoints:2,dueDate:end.toISOString(),suggestedRole:'backend',assigneeId:student,acceptanceCriteria:['Kiểm tra input hợp lệ và không hợp lệ.']}]}]};
  return {data:req.validate(raw),provider:'fixture',model:'planning-scripted',latencyMs:1,inputTokens:20,outputTokens:20};
 }};
 async function boot(){const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(AI_PROVIDER_TOKEN).useValue(provider).compile();app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();db=app.get(DataSource);generation=app.get(AiGenerationService);}
 beforeAll(async()=>{
  if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME??''))throw Error('Owned isolated SQL required');
  await boot();await ensureRbac(db);
  const ids:string[]=[],tokens:string[]=[];
  for(const role of ['admin','instructor','intern']){const id=randomUUID();ids.push(id);await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Planning operations fixture','not-a-login','active')",[id,id+'@fixture.invalid']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);tokens.push(app.get(JwtService).sign({sub:id,av:0}));}
  [actor,creator,student]=ids;admin=tokens[0];intern=tokens[2];project=randomUUID();session=randomUUID();
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Planning API',N'PRIVATE_PROJECT_CANARY',@1,'active','beginner')",[project,creator]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Planning API','active',@1,SYSUTCDATETIME(),DATEADD(day,30,SYSUTCDATETIME()))",[session,creator]);
  await db.query("INSERT INTO assignments(id,internId,projectId,sessionId,status,assignedById,assignedAt) VALUES(NEWID(),@0,@1,@2,'active',@3,SYSUTCDATETIME())",[ids[2],project,session,creator]);
  await db.query("INSERT INTO project_members(projectId,userId,roleInProject) VALUES(@0,@1,'backend')",[project,ids[2]]);
  await app.get(DomainWorkerOperations).command(actor,{action:'pause',queue:'planning',version:0,requestId:randomUUID()});
 },120000);
 afterAll(async()=>{await app?.close();});
 const path=(id:string)=>'/api/v1/admin/planning-jobs/'+id;
 const get=(id:string,query:object={})=>request(app.getHttpServer()).get(path(id)).auth(admin,{type:'bearer'}).query(query);
 const command=(id:string,body:object)=>request(app.getHttpServer()).post(path(id)+'/control').auth(admin,{type:'bearer'}).send(body);
 async function queued(){const result=await generation.generatePlan({projectId:project,sessionId:session,requestId:randomUUID(),regenerate:true},{actorId:creator});return result.planId;}
 async function fail(id:string){const hash=await generation.planningRetryContext(id),lease=(await db.transaction(em=>claimPlanningJob(em,id,hash)))!;await db.transaction(em=>startPlanningAttempt(em,lease));await db.transaction(em=>finishPlanningAttempt(em,lease,'failed',null,'AI_PROVIDER_TIMEOUT'));return lease;}
 it('enforces current Admin role/permissions and strict input without exposing source/private lease metadata',async()=>{
  const id=await queued();await request(app.getHttpServer()).get(path(id)).expect(401);await request(app.getHttpServer()).get(path(id)).auth(intern,{type:'bearer'}).expect(403);
  await command(id,{action:'cancel',requestId:randomUUID(),version:1,reason:'Cancel fixture.',provider:'cloud'}).expect(400);
  const detail=await get(id).expect(200);expect(detail.headers['cache-control']).toBe('no-store');expect(detail.body.job).toMatchObject({status:'generating',phase:'queued',attempts:0,version:1,canCancel:true});
  const ownerToken=app.get(JwtService).sign({sub:creator,av:0});
  const userView=await request(app.getHttpServer()).get('/api/v1/ai-generations/plans/'+id).auth(ownerToken,{type:'bearer'}).expect(200);
  expect(userView.body.processing).toMatchObject({phase:'queued',attempts:0,queuePaused:true,startedAt:null});
  expect(JSON.stringify(userView.body.processing)).not.toMatch(/lease|intent|contextHash/i);
  expect(JSON.stringify(detail.body)).not.toMatch(/PRIVATE_PROJECT_CANARY|generationIntentJson|leaseToken|generationLeaseId|passwordHash|draftJson/);
  await command(id,{action:'cancel',requestId:randomUUID(),version:1,reason:'Cancel this isolated first fixture.'}).expect(201);
 });
 it('commits one cancellation/audit for concurrent exact replay and fences late completion',async()=>{
  const id=await queued(),hash=await generation.planningRetryContext(id),lease=(await db.transaction(em=>claimPlanningJob(em,id,hash)))!;await db.transaction(em=>startPlanningAttempt(em,lease));
  const detail=await get(id).expect(200),body={action:'cancel',requestId:randomUUID(),version:detail.body.job.version,reason:'Cancel an obsolete active draft fixture.'};
  const results=await Promise.all([command(id,body),command(id,body)]);expect(results.map(result=>result.status)).toEqual([201,201]);expect(results[0].body).toEqual(results[1].body);
  expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='ai.planning.command' AND targetId=@0",[id]))[0].n).toBe(1);
  await expect(db.transaction(em=>finishPlanningAttempt(em,lease,'ready',null))).rejects.toThrow('GENERATION_LEASE_LOST');
  await command(id,{...body,reason:'Changed command must conflict.'}).expect(409);
  expect((await get(id).expect(200)).body.job).toMatchObject({status:'cancelled',canRetry:false,canCancel:false});
 });
 it('retries only by explicit acknowledgement with fresh context, remaining budget and exactly-once audit',async()=>{
  const id=await queued();await fail(id);const detail=await get(id).expect(200),body={action:'retry',requestId:randomUUID(),version:detail.body.job.version,reason:'Review completed; explicitly generate a fresh draft.',acknowledgeNewInference:true};
  await command(id,{...body,acknowledgeNewInference:false}).expect(400);
  const replies=await Promise.all([command(id,body),command(id,body)]);expect(replies.map(reply=>reply.status)).toEqual([201,201]);expect(replies[0].body).toEqual(replies[1].body);
  expect((await get(id).expect(200)).body.job).toMatchObject({status:'generating',phase:'queued',attempts:1});
  expect((await db.query('SELECT COUNT(*) n FROM sprints WHERE sessionId=@0',[session]))[0].n).toBe(0);
  expect((await db.query('SELECT COUNT(*) n FROM planning_job_commands WHERE requestId=@0',[body.requestId]))[0].n).toBe(1);
  await fail(id);await db.query("UPDATE users SET status='locked' WHERE id=@0",[creator]);
  try{await command(id,{...body,requestId:randomUUID(),version:(await get(id)).body.job.version}).expect(403);}finally{await db.query("UPDATE users SET status='active' WHERE id=@0",[creator]);}
  const current=(await get(id)).body.job;await command(id,{action:'retry',requestId:randomUUID(),version:current.version,reason:'Explicit retry after authority restoration.',acknowledgeNewInference:true}).expect(201);
  await fail(id);expect((await get(id)).body.job).toMatchObject({attempts:3,canRetry:false});
  await command(id,{...body,requestId:randomUUID(),version:(await get(id)).body.job.version}).expect(409);
 });
 it('lets exactly one distinct concurrent cancellation win the lifecycle version',async()=>{
  const id=await queued(),detail=await get(id),intent={action:'cancel',version:detail.body.job.version,reason:'Cancel the same isolated planning revision.'};
  const results=await Promise.all([command(id,{...intent,requestId:randomUUID()}),command(id,{...intent,requestId:randomUUID()})]);
  expect(results.map(result=>result.status).sort()).toEqual([201,409]);
  expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='ai.planning.command'",[id]))[0].n).toBe(1);
 });
 it('pages all 57 observed events and preserves Unknown legacy counts without inventing attempts',async()=>{
  const id=randomUUID();await db.query("INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status) VALUES(@0,NEWID(),@1,@2,@3,'{}','failed')",[id,creator,project,session]);
  for(let n=0;n<57;n++)await db.query("INSERT INTO planning_job_events(planId,eventType) VALUES(@0,'legacy_observed')",[id]);
  const page=await get(id,{stream:'events',page:'3',pageSize:'25'}).expect(200);expect(page.body.history).toMatchObject({total:57,page:3,items:expect.any(Array)});expect(page.body.history.items).toHaveLength(7);
  expect(page.body.job).toMatchObject({attempts:null,startedAt:null,originalIntentKnown:false,canRetry:false});
  await get(id,{stream:'events;DROP TABLE users'}).expect(400);
 });
 it('rolls cancellation and command receipt back if atomic audit fails',async()=>{
  const id=await queued(),detail=await get(id),body={action:'cancel',requestId:randomUUID(),version:detail.body.job.version,reason:'Synthetic atomic rollback check.'};
  await db.query("CREATE TRIGGER dbo.planning_command_audit_fixture ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='ai.planning.command') THROW 51000,'Synthetic planning command audit failure',1; END");
  try{await expect(app.get(PlanningJobOperations).command(actor,id,body)).rejects.toThrow('Synthetic planning command audit failure');await command(id,body).expect(500);}finally{await db.query('DROP TRIGGER dbo.planning_command_audit_fixture');}
  expect((await get(id)).body.job).toMatchObject({status:'generating',version:body.version});expect((await db.query('SELECT COUNT(*) n FROM planning_job_commands WHERE requestId=@0',[body.requestId]))[0].n).toBe(0);
 });
 let recoveryId:string,recoveryCalls:number;
 it('retains a queued job and queue pause across an actual Backend application rebuild',async()=>{
  const [old]=await db.query("SELECT id,generationControlVersion version FROM ai_generation_batches WHERE sessionId=@0 AND status='generating'",[session]);
  if(old)await command(old.id,{action:'cancel',requestId:randomUUID(),version:old.version,reason:'Close prior isolated rollback fixture.'}).expect(201);
  recoveryId=await queued();recoveryCalls=modelCalls;await app.close();await boot();await generation.processPlanningJob(recoveryId);expect(modelCalls).toBe(recoveryCalls);
  expect((await get(recoveryId)).body.job).toMatchObject({status:'generating',phase:'queued',attempts:0});
 });
 it('retains an unavailable AI job with zero dispatch attempts after restart and resume',async()=>{
  expect(recoveryId).toBeDefined();
  const [control]=await db.query("SELECT version FROM domain_queue_controls WHERE queueKey='planning'");await app.get(DomainWorkerOperations).command(actor,{action:'resume',queue:'planning',version:control.version,requestId:randomUUID()});
  const offline=jest.spyOn(app.get(AiService),'isConfigured','get').mockReturnValue(false);
  try{await generation.processPlanningJob(recoveryId);}finally{offline.mockRestore();}
  expect((await get(recoveryId)).body.job).toMatchObject({status:'generating',phase:'waiting_ai',attempts:0});expect(modelCalls).toBe(recoveryCalls);
 });
 it('completes the waiting job exactly once after AI returns and never publishes sprints',async()=>{
  expect(recoveryId).toBeDefined();
  await db.query('UPDATE ai_generation_batches SET generationNextAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[recoveryId]);
  await Promise.all([generation.processPlanningJob(recoveryId),generation.processPlanningJob(recoveryId)]);
  expect((await get(recoveryId)).body.job).toMatchObject({status:'ready',phase:'ready',attempts:1});expect(modelCalls).toBeGreaterThan(recoveryCalls);
  const completedCalls=modelCalls;await generation.processPlanningJob(recoveryId);expect(modelCalls).toBe(completedCalls);
  expect((await db.query('SELECT COUNT(*) n FROM sprints WHERE sessionId=@0',[session]))[0].n).toBe(0);
 });
 it('pages the recovered graph/AI correlation and rechecks permission revocation on the very next read',async()=>{
  expect(recoveryId).toBeDefined();
  expect((await get(recoveryId,{stream:'agents'})).body.history.total).toBe(1);
  expect((await get(recoveryId,{stream:'aiRuns'})).body.history.total).toBeGreaterThanOrEqual(2);
  const [otherAdminRole]=await db.query("SELECT id FROM roles WHERE code='admin'");
  await db.query('DELETE FROM user_roles WHERE userId=@0 AND roleId=@1',[actor,otherAdminRole.id]);
  try{await get(recoveryId).expect(403);}finally{await db.query('INSERT INTO user_roles(userId,roleId) VALUES(@0,@1)',[actor,otherAdminRole.id]);}
 });
});
