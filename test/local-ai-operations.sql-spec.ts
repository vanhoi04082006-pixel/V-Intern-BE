import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { createServer } from 'node:http';
import { ConfigService } from '@nestjs/config';

describe('isolated local AI operations HTTP + SQL contract',()=>{
 let db:DataSource,app:INestApplication,admin:string,intern:string;
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||source.options.type!=='mssql')throw Error('Fresh synthetic SQL required');
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:name,AI_PROVIDER:'mock',AI_MOCK_ENABLED:'true',AI_MOCK_LATENCY_MS:'5',AI_MOCK_RESPONSES_JSON:'{"local-connectivity-check":{"ok":true}}',OLLAMA_MODEL:'fixture:local',OLLAMA_MODEL_MAP_JSON:'{}',OLLAMA_BASE_URL:'http://127.0.0.1:11434',OLLAMA_ALLOWED_ORIGINS:'[]',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000',AI_EXECUTION_MODE:'off'});
  db=new DataSource({...source.options,database:name,logging:false});await db.initialize();await ensureRbac(db);
  const module=await Test.createTestingModule({imports:[AppModule]}).compile();app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
  const password='Synthetic-Operator-123!',tokens:string[]=[];
  for(const role of ['admin','intern']){const id=randomUUID(),email=id+'@fixture.invalid';await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic operator',@2,'active')",[id,email,await hash(password,10)]);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);const response=await request(app.getHttpServer()).post('/api/v1/auth/login').send({email,password}).expect(200);tokens.push(response.body.accessToken);}[admin,intern]=tokens;
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 const api=()=>request(app.getHttpServer());
 it('denies anonymous and ordinary-user access to configuration, queue and model controls',async()=>{
  await api().get('/api/v1/admin/ai-operations/local').expect(401);
  for(const route of ['local','local/jobs','local/configuration','jobs'])await api().get('/api/v1/admin/ai-operations/'+route).set('Authorization','Bearer '+intern).expect(403);
  await api().post('/api/v1/admin/ai-operations/local/control').set('Authorization','Bearer '+intern).send({action:'pause',version:0}).expect(403);
 });
 it('saves an audited pending policy without changing the active provider or allowing generic setting bypass',async()=>{
  const before=await api().get('/api/v1/admin/ai-operations/local/configuration').set('Authorization','Bearer '+admin).expect(200),policy=before.body.policy;
  await api().post('/api/v1/admin/ai-operations/local/configuration').set('Authorization','Bearer '+admin).send({...policy,endpoint:'http://public.invalid:11434'}).expect(400);
  const saved=await api().post('/api/v1/admin/ai-operations/local/configuration').set('Authorization','Bearer '+admin).send({...policy,modelMap:{'cv-analyst':'fixture:local'}}).expect(201);expect(saved.body).toMatchObject({policy:{version:1},activeVersion:0,selectedProvider:'mock',appliesAfterRestart:true});
  await api().post('/api/v1/admin/ai-operations/local/configuration').set('Authorization','Bearer '+admin).send(policy).expect(409);
  await api().patch('/api/v1/settings').set('Authorization','Bearer '+admin).send({key:'ai.local.runtime',value:'{}'}).expect(400);
  const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='ai.local.configuration.saved'");expect(audit.n).toBe(1);
 });
 it('reads actual Windows network counters behind Admin authorization without exporting interface identity',async()=>{
  const config=app.get(ConfigService),before=config.get('NETWORK_METRICS_PROVIDER');config.set('NETWORK_METRICS_PROVIDER','windows-ip-statistics');
  try{
   const response=await api().get('/api/v1/admin/ai-operations/local').set('Authorization','Bearer '+admin).expect(200),network=response.body.host.network;
   expect(network).toMatchObject({status:'available',source:'windows-ip-statistics',errorCode:null,receiveBytesPerSecond:null,sendBytesPerSecond:null,intervalMs:null});
   expect(network.interfaceCount).toBeGreaterThan(0);expect(Number.isSafeInteger(network.receivedBytes)).toBe(true);expect(network.receivedBytes).toBeGreaterThanOrEqual(0);expect(Number.isSafeInteger(network.sentBytes)).toBe(true);
   expect(Object.keys(network).sort()).toEqual(['status','source','sampledAt','receivedBytes','sentBytes','interfaceCount','receiveBytesPerSecond','sendBytesPerSecond','intervalMs','errorCode'].sort());
  }finally{config.set('NETWORK_METRICS_PROVIDER',before);}
 });
 it('returns actual snapshot alert policy through the Admin route with no control or audit mutation',async()=>{
  const [before]=await db.query('SELECT COUNT(*) n FROM audit_logs');
  const response=await api().get('/api/v1/admin/ai-operations/local').set('Authorization','Bearer '+admin).expect(200);
  expect(response.body.alerts).toMatchObject({policyVersion:'local-operations-v1',scope:'api_process_snapshot',checks:expect.arrayContaining([
   {code:'HOST_RAM_LOW',state:response.body.host.ramFreeBytes<1073741824?'firing':'clear',severity:'warning',observedValue:response.body.host.ramFreeBytes,threshold:1073741824,unit:'bytes',window:'point_in_time'},
   {code:'LOCAL_AI_UNAVAILABLE',state:'not_applicable',severity:'critical',observedValue:null,threshold:1,unit:'availability',window:'runtime_probe'},
  ])});
  expect(response.body.alerts.checks).toHaveLength(5);expect(Number.isFinite(Date.parse(response.body.alerts.observedAt))).toBe(true);
  const [after]=await db.query('SELECT COUNT(*) n FROM audit_logs');expect(after.n).toBe(before.n);
 });
 it('uses only model metadata for capability checks, never generation',async()=>{
  const config=await api().get('/api/v1/admin/ai-operations/local/configuration').set('Authorization','Bearer '+admin).expect(200);
  const calls:Array<{path:string;method:string;model:unknown}>=[];
  const protocol=createServer((req,res)=>{let body='';req.on('data',chunk=>{body+=String(chunk);if(body.length>8192)req.destroy();});req.on('end',()=>{
   calls.push({path:req.url??'',method:req.method??'',model:JSON.parse(body).model});
   res.setHeader('content-type','application/json');res.statusCode=req.url==='/api/show'&&req.method==='POST'?200:500;res.end(JSON.stringify({capabilities:['completion','vision']}));
  });});
  await new Promise<void>(resolve=>protocol.listen(0,'127.0.0.1',resolve));
  try{const address=protocol.address();if(!address||typeof address==='string')throw Error('Owned protocol fixture unavailable');
   const checked=await api().post('/api/v1/admin/ai-operations/local/configuration/check').set('Authorization','Bearer '+admin).send({...config.body.policy,endpoint:'http://127.0.0.1:'+address.port}).expect(201);
   expect(checked.body).toMatchObject({local:true,documentImages:true,inferencePerformed:false});expect(calls).toHaveLength(1);expect(calls[0]).toEqual({path:'/api/show',method:'POST',model:'fixture:local'});
  }finally{protocol.closeAllConnections();await new Promise<void>(resolve=>protocol.close(()=>resolve()));}
 });
 it('records a clearly simulated probe through AiService and SQL admission with run correlation',async()=>{
  const health=await api().get('/api/v1/health').expect(200);expect(health.body.checks).toMatchObject({aiProvider:'mock',aiSimulation:true,aiModel:'synthetic-fixtures'});expect(health.headers['x-vintern-ai-simulation']).toBe('true');
  const result=await api().post('/api/v1/admin/ai-operations/local/test').set('Authorization','Bearer '+admin).send({}).expect(201);expect(result.body).toMatchObject({ok:true,simulated:true});const [receipt]=await db.query('SELECT status,dispatched,capacityHeld FROM ai_local_jobs WHERE aiRunId=@0',[result.body.runId]);expect(receipt).toEqual({status:'COMPLETED',dispatched:true,capacityHeld:false});
 });
 it('versions pause/resume and refuses inference while paused',async()=>{
  const state=await api().get('/api/v1/admin/ai-operations/local').set('Authorization','Bearer '+admin).expect(200),version=state.body.control.version;
  await api().post('/api/v1/admin/ai-operations/local/control').set('Authorization','Bearer '+admin).send({action:'pause',version}).expect(201);
  await api().post('/api/v1/admin/ai-operations/local/test').set('Authorization','Bearer '+admin).send({}).expect(503);
  await api().post('/api/v1/admin/ai-operations/local/control').set('Authorization','Bearer '+admin).send({action:'resume',version}).expect(409);
  await api().post('/api/v1/admin/ai-operations/local/control').set('Authorization','Bearer '+admin).send({action:'resume',version:version+1}).expect(201);
 });
 it('filters inference receipts with bounded pagination and audits only queued priority changes',async()=>{
  const jobId=randomUUID(),actor=randomUUID(),resource=randomUUID();
  await db.query("INSERT INTO ai_local_jobs(id,requestId,actorId,feature,model,status,owner,priority,deadlineAt,resourceId,agentId) VALUES(@0,@0,@1,'cv-analysis','fixture:small','QUEUED',@0,0,DATEADD(minute,5,SYSUTCDATETIME()),@2,'cv-analyst')",[jobId,actor,resource]);
  const path='/api/v1/admin/ai-operations/local/jobs',auth={'Authorization':'Bearer '+admin};
  await api().get(path+'?offset=-1').set(auth).expect(400);
  const page=await api().get(path).query({model:'fixture:small',agentId:'cv-analyst',id:resource,status:'QUEUED'}).set(auth).expect(200);
  expect(page.body).toMatchObject({offset:0,limit:30,nextOffset:null,items:[{id:jobId.toUpperCase(),model:'fixture:small',agentId:'cv-analyst',priority:0}]});
  expect(await api().get(path).query({model:'fixture:other'}).set(auth).then(result=>result.body.items)).toEqual([]);
  const state=await api().get('/api/v1/admin/ai-operations/local').set(auth).expect(200),version=state.body.control.version;
  const body={action:'priority',version,jobId,priority:7};
  await api().post('/api/v1/admin/ai-operations/local/control').set('Authorization','Bearer '+intern).send(body).expect(403);
  await api().post('/api/v1/admin/ai-operations/local/control').set(auth).send(body).expect(201);
  await api().post('/api/v1/admin/ai-operations/local/control').set(auth).send(body).expect(409);
  const [saved]=await db.query('SELECT priority FROM ai_local_jobs WHERE id=@0',[jobId]);expect(saved.priority).toBe(7);
  const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='ai.local.control' AND JSON_VALUE(detail,'$.jobId')=@0 AND JSON_VALUE(detail,'$.priority')='7'",[jobId]);expect(audit.n).toBe(1);
  await db.query("UPDATE ai_local_jobs SET status='COMPLETED' WHERE id=@0",[jobId]);
  await api().post('/api/v1/admin/ai-operations/local/control').set(auth).send({...body,version:version+1}).expect(409);
 });
 it('reads true planning states and safe failure codes from SQL without exposing drafts, messages or invented completion times',async()=>{
  const [owner]=await db.query("SELECT TOP(1) u.id FROM users u JOIN user_roles ur ON ur.userId=u.id JOIN roles r ON r.id=ur.roleId WHERE r.code='admin'");
  const project=randomUUID(),session=randomUUID();
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Planning registry',N'Synthetic fixture',@1,'active','beginner')",[project,owner.id]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Planning registry','active',@1,SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[session,owner.id]);
  const rows:Array<{id:string;status:string;code:string|null}>=[];
  for(const [status,error] of [['generating',null],['ready',null],['failed','AI_PROVIDER_TIMEOUT'],['confirmed',null],['failed','PRIVATE_CODE_CANARY\nsecret']]){
   const id=randomUUID();rows.push({id,status:status!,code:error==='AI_PROVIDER_TIMEOUT'?error:null});
   await db.query('INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status,draftJson,errorJson) VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8)',[id,randomUUID(),owner.id,project,session,'{"private":"PRIVATE_SUMMARY_CANARY"}',status,'{"private":"PRIVATE_DRAFT_CANARY"}',error?JSON.stringify({code:error,message:'PRIVATE_ERROR_CANARY'}):null]);
  }
  const endpoint='/api/v1/admin/ai-operations/jobs',auth={Authorization:'Bearer '+admin};
  const all=await api().get(endpoint).query({source:'generation',id:session}).set(auth).expect(200);expect(all.body.total).toBe(5);expect(all.body.items).toHaveLength(5);
  for(const expected of rows){const item=all.body.items.find((item:{id:string})=>item.id.toLowerCase()===expected.id);expect(item).toMatchObject({status:expected.status,errorCode:expected.code,updatedAt:null});}
  expect(JSON.stringify(all.body)).not.toMatch(/PRIVATE_(?:DRAFT|SUMMARY|ERROR|CODE)_CANARY/);
  const failed=await api().get(endpoint).query({source:'generation',id:session,status:'failed'}).set(auth).expect(200);expect(failed.body.total).toBe(2);expect(failed.body.items.every((item:{status:string})=>item.status==='failed')).toBe(true);
 });
});
