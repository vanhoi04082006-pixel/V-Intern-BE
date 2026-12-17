import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import type { Request,Response } from 'express';
import { hash } from 'bcryptjs';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { ApplicationWorkflow } from '../src/applications/application-workflow.service';
import { CreateCvProcessingMonitor1796342400000 } from '../src/database/migrations/1796342400000-CreateCvProcessingMonitor';
import { OllamaAvailability } from '../src/ai/providers/ollama-availability';
import { AgentStateStore } from '../src/agents/runtime/agent-state.store';
import { sqlPoolSnapshot,projectDiskSnapshot } from '../src/common/resource-metrics';
import { NotificationsService } from '../src/notifications/notifications.service';
import { MailTransport } from '../src/communications/mail-transport';
import { GithubClient } from '../src/github/github-client';

describe('CV Processing Monitor — isolated HTTP/SQL domain qualification',()=>{
 let db:DataSource,app:INestApplication,admin:string,intern:string,instructor:string,actor:string,round:string;
 const rows:string[]=[],path='/api/v1/admin/cv-processing';
 const nonce=randomBytes(32).toString('hex');
 const cvStorage=resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-upload-'+Date.now());
 const api=()=>request(app.getHttpServer());
 const auth=()=>({'Authorization':'Bearer '+admin});
 async function start(){
  const module=await Test.createTestingModule({imports:[AppModule]})
   .overrideProvider(MailTransport).useValue({configured:()=>false,send:async()=>{throw Error('HTTP load fixture forbids external email delivery');}})
   .overrideProvider(GithubClient).useValue({call:async()=>{throw Error('HTTP load fixture forbids external GitHub requests');}}).compile();
  app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');
  app.use('/_qualification/ownership',(req:Request,res:Response)=>{
   if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}
   res.json({nonce,syntheticOnly:true,provider:'mock',externalIntegrations:'mock',database:process.env.E2E_DB_NAME});
  });
  app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
 }
 async function cv(status='failed',code:string|null='AI_PROVIDER_TIMEOUT'){
  const id=randomUUID();
  await db.query(`INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verifiedAt,lastCode,segmentsJson)
   VALUES(@0,@1,@2,N'Ứng viên SQL','cv-consent-v1',SYSUTCDATETIME(),@3,SYSUTCDATETIME(),@4,N'[{"text":"PRIVATE_CV_CANARY"}]')`,[id,round,id+'@fixture.invalid',status,code]);
  return id;
 }
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';
  if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:name,AI_PROVIDER:'mock',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  Object.assign(process.env,{MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:resolve(__dirname,'../..'),CV_STORAGE_DIR:cvStorage,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004'});
  db=new DataSource({...source.options,database:name,logging:false});await db.initialize();await ensureRbac(db);await start();
  const tokens:string[]=[];
  for(const role of ['admin','intern','instructor']){
   const id=randomUUID(),email=id+'@fixture.invalid',password='Cv-Synthetic-123!';
   await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic CV operator',@2,'active')",[id,email,await hash(password,10)]);
   await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);
   tokens.push((await api().post('/api/v1/auth/login').send({email,password}).expect(200)).body.accessToken);
   if(role==='admin')actor=id;
  }
  [admin,intern,instructor]=tokens;round=randomUUID();
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'CV Monitor Fixture','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,30,SYSUTCDATETIME()))",[round,actor]);
  for(let n=0;n<63;n++)rows.push(await cv());
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 it('reads live fixture SQL pool and project filesystem capacity without opening another database',async()=>{
  const pool=sqlPoolSnapshot(db);expect(pool.status).toBe('available');expect(pool.size).toBeGreaterThanOrEqual(1);expect(pool.idle).toBeGreaterThanOrEqual(0);expect(pool.borrowed).toBeGreaterThanOrEqual(0);expect(pool.pendingAcquires).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(pool)).not.toMatch(/password|username|host|VIntern_E2E/);
  const disk=projectDiskSnapshot(resolve(__dirname,'../..'));expect(disk.status).toBe('available');expect(disk.availableBytes).toBeGreaterThan(0);expect(disk.totalBytes).toBeGreaterThanOrEqual(disk.availableBytes as number);
 });
 it('enforces authentication, admin role and permission on every read/mutation route',async()=>{
  await api().get(path).expect(401);
  for(const token of [intern,instructor]){
   for(const route of [path,path+'/'+rows[0]])await api().get(route).set('Authorization','Bearer '+token).expect(403);
   for(const action of ['retry','cancel'])await api().post(path+'/'+rows[0]+'/'+action).set('Authorization','Bearer '+token).send({}).expect(403);
  }
 });
 it('reads all 63 records beyond the old 50 window, with real totals and parameterized filters',async()=>{
  const all:string[]=[];
  for(let page=1;page<=3;page++){
   const response=await api().get(path).query({page}).set(auth()).expect(200);
   expect(response.headers['cache-control']).toBe('no-store');expect(response.body).toMatchObject({total:63,page,pageSize:25,summary:{total:63,failed:63}});
   all.push(...response.body.items.map((x:{id:string})=>x.id));
   expect(JSON.stringify(response.body)).not.toMatch(/PRIVATE_CV_CANARY|segmentsJson|verificationHash|capabilityHash|factsJson|matchJson/);
  }
  expect(new Set(all).size).toBe(63);
  const found=await api().get(path).query({search:rows[0]}).set(auth()).expect(200);expect(found.body.total).toBe(1);expect(found.body.summary.total).toBe(63);
  expect((await api().get(path).query({search:"%' OR 1=1 --"}).set(auth()).expect(200)).body.total).toBe(0);
  await api().get(path).query({pageSize:101}).set(auth()).expect(400);
  await api().get(path).query({status:['failed','queued']}).set(auth()).expect(400);
  await api().get(path+'/bad-id').set(auth()).expect(400);
  await api().get(path+'/'+randomUUID()).set(auth()).expect(404);
 });
 it('pages the domain job registry from SQL beyond 50 records and reads every registered source',async()=>{
  const jobs='/api/v1/admin/ai-operations/jobs';
  const response=await api().get(jobs).query({source:'cv',page:3}).set(auth()).expect(200);
  expect(response.body).toMatchObject({page:3,pageSize:25,total:63,knownTotal:63});expect(response.body.items).toHaveLength(13);
  const combined=await api().get(jobs).set(auth()).expect(200);
  expect(combined.body.sources.map((s:{source:string})=>s.source).sort()).toEqual(['cv','agent','review','mail','repository_access','repository_creation','generation','notification','telemetry'].sort());
  expect(combined.body.sources.every((s:{status:string})=>s.status==='available')).toBe(true);
  expect(combined.body.total).toBeGreaterThanOrEqual(63);
  await api().get(jobs).query({page:'1 OR 1=1'}).set(auth()).expect(400);
 });
 it('separates waiting for AI, actual queued work and backoff; normalizes date offsets',async()=>{
  await cv('queued','WAITING_FOR_AI');await cv('queued',null);await cv('analyzing','AI_PROVIDER_TIMEOUT');
  for(const status of ['waiting_for_ai','queued','retry_wait'])expect((await api().get(path).query({status}).set(auth()).expect(200)).body.total).toBe(1);
  const dated=await api().get(path).query({from:'2026-01-01T07:00:00+07:00',to:'2027-01-01T00:00:00Z'}).set(auth()).expect(200);expect(dated.body.total).toBe(66);
  // Leave only failed/unverified jobs for deterministic worker qualification below.
  await db.query("UPDATE cv_applications SET status='failed',leaseToken=NULL,leaseUntil=NULL WHERE status IN('queued','analyzing')");
 });
 it('atomically retries once, preserves checkpoints, replays an identical request and rejects stale/conflicting intents',async()=>{
  const id=rows[0],detail=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(detail.application.version).toMatch(/^0x[0-9A-F]{16}$/i);
  const command={requestId:randomUUID(),version:detail.application.version};
  const results=await Promise.all([1,2].map(()=>api().post(path+'/'+id+'/retry').set(auth()).send(command)));
  expect(results.map(r=>({status:r.status,body:r.body}))).toMatchObject([{status:201},{status:201}]);expect(results[0].body).toEqual(results[1].body);
  await api().post(path+'/'+id+'/cancel').set(auth()).send(command).expect(409);
  await api().post(path+'/'+id+'/cancel').set(auth()).send({...command,requestId:randomUUID()}).expect(409);
  const [counts]=await db.query("SELECT (SELECT COUNT(*) FROM audit_logs WHERE targetId=@0 AND action='cv.processing.retry') auditCount,(SELECT COUNT(*) FROM cv_processing_history WHERE applicationId=@0 AND kind='admin_retry') retries",[id]);
  expect(counts).toEqual({auditCount:1,retries:1});
  const [saved]=await db.query('SELECT status,workerAttempts FROM cv_applications WHERE id=@0',[id]);expect(saved).toEqual({status:'queued',workerAttempts:0});
 });
 it('persists worker steps, start/end timestamps and attempt history through a real domain worker',async()=>{
  expect(await app.get(ApplicationWorkflow).tick()).toBe(1);
  const detail=(await api().get(path+'/'+rows[0]).set(auth()).expect(200)).body;
  expect(detail.application).toMatchObject({status:'waitlisted',workerAttempts:1,processingAttempt:1,retryCount:1});
  expect(detail.application.processingStartedAt).toBeTruthy();expect(detail.application.processingCompletedAt).toBeTruthy();
  expect(detail.links.timeline.items.map((entry:{kind:string})=>entry.kind)).toEqual(expect.arrayContaining(['admin_retry','claimed','waitlisted']));
 });
 it('recovers an expired business lease and preserves a recorded recovery attempt',async()=>{
  const id=rows[3];
  await db.query("UPDATE cv_applications SET status='analyzing',workerAttempts=1,processingAttempt=1,leaseToken=NEWID(),leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0",[id]);
  expect(await app.get(ApplicationWorkflow).tick()).toBe(1);
  const detail=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(detail.application).toMatchObject({status:'waitlisted',workerAttempts:2,processingAttempt:2});
  expect(detail.links.timeline.items.map((entry:{kind:string})=>entry.kind)).toContain('lease_recovered');
 });
 it('waits offline without spending attempts, then resumes the durable CV when availability returns',async()=>{
  const id=await cv('queued',null),availability=jest.spyOn(OllamaAvailability.prototype,'available');
  try{
   availability.mockResolvedValue(false);expect(await app.get(ApplicationWorkflow).tick()).toBe(0);
   const offline=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
   expect(offline.application).toMatchObject({processingState:'waiting_for_ai',workerAttempts:0,processingAttempt:0});
   availability.mockResolvedValue(true);expect(await app.get(ApplicationWorkflow).tick()).toBe(1);
   expect((await api().get(path+'/'+id).set(auth()).expect(200)).body.application).toMatchObject({status:'waitlisted',workerAttempts:1,processingAttempt:1});
  }finally{availability.mockRestore();}
 });
 it('refuses processing commands for booked CVs and retries in a closed round',async()=>{
  const booked=await cv('booked',null),read=async(id:string)=>(await api().get(path+'/'+id).set(auth()).expect(200)).body.application;
  const current=await read(booked);expect(current).toMatchObject({canRetry:false,canCancel:false});
  for(const action of ['retry','cancel'])await api().post(path+'/'+booked+'/'+action).set(auth()).send({requestId:randomUUID(),version:current.version}).expect(409);
  await db.query("UPDATE recruitment_rounds SET status='closed' WHERE id=@0",[round]);
  try{
   const failed=await read(rows[4]);expect(failed.canRetry).toBe(false);
   await api().post(path+'/'+rows[4]+'/retry').set(auth()).send({requestId:randomUUID(),version:failed.version}).expect(409);
  }finally{await db.query("UPDATE recruitment_rounds SET status='open' WHERE id=@0",[round]);}
 });
 it('cancels a leased CV and fences a late worker mutation without replaying external effects',async()=>{
  const id=rows[1],lease=randomUUID();
  await db.query("UPDATE cv_applications SET status='analyzing',leaseToken=@1,leaseUntil=DATEADD(minute,1,SYSUTCDATETIME()) WHERE id=@0",[id,lease]);
  const before=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  const command={requestId:randomUUID(),version:before.application.version};
  await api().post(path+'/'+id+'/cancel').set(auth()).send(command).expect(201);
  expect(await db.query("UPDATE cv_applications SET status='booked' OUTPUT inserted.id WHERE id=@0 AND status='analyzing' AND leaseToken=@1 AND leaseUntil>SYSUTCDATETIME()",[id,lease])).toEqual([]);
  const detail=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(detail.application).toMatchObject({status:'cancelled',canRetry:false,canCancel:false});
  await api().post(path+'/'+id+'/cancel').set(auth()).send(command).expect(201);
  const [count]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='cv.processing.cancel'",[id]);expect(count.n).toBe(1);
 });
 it('pages full history and correlates AI runs and inference receipts without leaking payloads',async()=>{
  const id=rows[2],run=randomUUID(),receipt=randomUUID();
  await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,resourceType,resourceId,promptVersion) VALUES(@0,'cv-analysis','mock','fixture:local','succeeded','cv_application',@1,'fixture-v1')",[run,id]);
  await db.query("INSERT INTO ai_local_jobs(id,requestId,actorId,aiRunId,feature,model,status,owner,deadlineAt,resourceId,agentId,priority) VALUES(@0,@0,@1,@2,'cv-analysis','fixture:local','COMPLETED',@0,SYSUTCDATETIME(),@3,'cv-analyst',0)",[receipt,actor,run,id]);
  const agent=await new AgentStateStore(db).create({actorId:actor,requestId:randomUUID(),agentId:'cv-analyst',agentVersion:'1',promptVersion:'fixture-v1',policyVersion:'fixture-v1',input:{resourceType:'cv_application',resourceId:id,privateCanary:'PRIVATE_AGENT_INPUT'}});
  const decision=randomUUID(),decisionReceipt=randomUUID();
  await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,resourceType,resourceId,promptVersion) VALUES(@0,'agent.business.decision','mock','fixture:local','succeeded','agent_run',@1,'fixture-v1')",[decision,agent.id]);
  await db.query("INSERT INTO ai_local_jobs(id,requestId,actorId,aiRunId,feature,model,status,owner,deadlineAt,resourceId,agentId,priority) VALUES(@0,@0,@1,@2,'agent.business.decision','fixture:local','COMPLETED',@0,SYSUTCDATETIME(),@3,'cv-analyst',0)",[decisionReceipt,actor,decision,agent.id]);
  for(let n=0;n<57;n++)await db.query("INSERT INTO cv_processing_history(applicationId,revision,processingAttempt,workerAttempts,status,kind) VALUES(@0,1,1,1,'failed','qualification_observation')",[id]);
  const details=await api().get(path+'/'+id).query({page:3}).set(auth()).expect(200);
  expect(details.body.links.timeline).toMatchObject({total:57,page:3,items:expect.any(Array)});expect(details.body.links.timeline.items).toHaveLength(7);
  const first=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(first.links.timeline.items[0].sequence).toMatch(/^\d+$/);
  const sequences=first.links.timeline.items.map((entry:{sequence:string})=>BigInt(entry.sequence));
  expect(sequences.every((value:bigint,index:number)=>index===0||sequences[index-1]>value)).toBe(true);
  expect(first.application).toMatchObject({aiModel:'fixture:local',aiAgent:'cv-analyst'});expect(first.links.agents.total).toBe(1);expect(first.links.aiRuns.total).toBe(2);expect(first.links.inferenceReceipts.total).toBe(2);
  expect(first.links.inferenceReceipts.items.map((receipt:{aiRunId:string})=>receipt.aiRunId.toLowerCase())).toEqual(expect.arrayContaining([run,decision]));
  expect(JSON.stringify(first)).not.toContain('PRIVATE_AGENT_INPUT');
 });
 it('recovers persisted state on backend restart and refuses destructive migration rollback with history',async()=>{
  const before=(await api().get(path+'/'+rows[1]).set(auth()).expect(200)).body;
  await app.close();await start();
  const after=(await api().get(path+'/'+rows[1]).set(auth()).expect(200)).body;
  expect(after.application).toEqual(before.application);expect(after.links.timeline).toEqual(before.links.timeline);
  const runner=db.createQueryRunner();await runner.connect();
  try{await expect(new CreateCvProcessingMonitor1796342400000().down(runner)).rejects.toThrow('Preserve CV monitor');}finally{await runner.release();}
 });
 it('uploads a real PDF over HTTP and verifies persisted file/parser/outbox/domain status without external deliveries',async()=>{
  const PDFDocument=createRequire(__filename)('pdfkit');
  const bytes=await new Promise<Buffer>(resolve=>{const doc=new PDFDocument(),parts:Buffer[]=[];doc.on('data',(part:Buffer)=>parts.push(part));doc.on('end',()=>resolve(Buffer.concat(parts)));doc.text('SYNTHETIC CV QUALIFICATION. React TypeScript validation tests, Git and API integration. No personal information.');doc.end();});
  if(!app.getHttpServer().listening)await app.listen(0,'127.0.0.1');
  const origin='http://127.0.0.1:'+app.getHttpServer().address().port,email=BigInt('0x'+randomUUID().replace(/-/g,'')).toString()+'@lachong.edu.vn',began=performance.now();
  const body=new FormData();body.set('roundId',round);body.set('fullName','Synthetic HTTP CV');body.set('email',email);body.set('consentVersion','cv-consent-v1');body.set('cv',new Blob([new Uint8Array(bytes)],{type:'application/pdf'}),'synthetic.pdf');
  const response=await fetch(origin+'/api/v1/applications',{method:'POST',body,signal:AbortSignal.timeout(10000)});
  const intakeResult=await response.json();expect({status:response.status,body:intakeResult}).toEqual({status:201,body:{accepted:true}});const uploadMs=performance.now()-began;
  const [stored]=await db.query('SELECT id,fileId,fileSha256,status,segmentsJson FROM cv_applications WHERE roundId=@0 AND email=@1',[round,email]);
  expect(stored.status).toBe('unverified');expect(stored.segmentsJson).toContain('SYNTHETIC CV QUALIFICATION');
  expect(createHash('sha256').update(readFileSync(join(cvStorage,stored.fileId.toLowerCase()))).digest('hex')).toBe(stored.fileSha256);
  const [mail]=await db.query("SELECT status,CASE WHEN sealedPayload IS NULL THEN 0 ELSE 1 END encrypted FROM mail_outbox WHERE eventKey=@0",['cv.verify:'+stored.id.toLowerCase()+':1']);expect(mail).toEqual({status:'pending',encrypted:1});
  // Fixture-controlled verification token, delivered through the real HTTP contract; never decrypt operator mail.
  const token=randomBytes(32).toString('base64url');await db.query('UPDATE cv_applications SET verificationHash=@1,verificationExpiresAt=DATEADD(hour,1,SYSUTCDATETIME()) WHERE id=@0',[stored.id,createHash('sha256').update(token).digest('hex')]);
  await api().post('/api/v1/applications/verify').send({token}).expect(201);
  expect(await app.get(ApplicationWorkflow).tick()).toBe(1);
  const final=(await api().get(path+'/'+stored.id).set(auth()).expect(200)).body;
  expect(final.application.status).toBe('waitlisted');expect(final.application.processingStartedAt).toBeTruthy();expect(final.application.processingCompletedAt).toBeTruthy();
  writeFileSync(resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-cv-upload-'+Date.now()+'.json'),JSON.stringify({status:'VERIFIED',scope:'Real HTTP multipart PDF intake/parser/private storage/encrypted undelivered outbox/verification/domain waitlist. No recruiting roles in fixture; AI generation not exercised.',uploadMs,elapsedMs:performance.now()-began,pdfBytes:bytes.length,externalDeliveries:0,aiCalls:0,domainStatus:final.application.status},null,2));
 },60000);
 it('measures a bounded real HTTP mixed read workload with SQL latency and queue samples',async()=>{
  const {runLoad}=createRequire(__filename)('../scripts/http-load.cjs');if(!app.getHttpServer().listening)await app.listen(0,'127.0.0.1');
  const origin='http://127.0.0.1:'+app.getHttpServer().address().port;
  const result=await runLoad({origin,nonce,root:resolve(__dirname,'../..'),profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:5},maxRequests:10,budgetMs:20000,
   workloads:[['dashboard','/api/v1/dashboard/admin'],['realtime-notifications','/api/v1/notifications/unread-count'],['mixed',path]].map(([name,route])=>({name,run:async({fetch}:{fetch:(route:string,options:unknown)=>Promise<{status:number}>})=>{const response=await fetch(route,{headers:auth()});if(response.status!==200)throw Error('HTTP_LOAD_STATUS');}})),
   measure:async()=>{const began=performance.now();await db.query('SELECT 1');const sqlLatencyMs=performance.now()-began;const [queue]=await db.query("SELECT COUNT(*) queued,MAX(DATEDIFF_BIG(millisecond,createdAt,SYSUTCDATETIME())) oldestAgeMs FROM cv_applications WHERE status='queued'");return {sqlLatencyMs,queue};}});
  writeFileSync(resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-mixed-'+Date.now()+'.json'),JSON.stringify(result,null,2));
  // Same exact in-flight limit; socket count remains Unknown until actually instrumented.
  expect(result).toMatchObject({status:'VERIFIED',requests:10,errors:0,scenarioErrors:0,peakActiveHttpRequests:1,activeHttpConnections:null});
  expect(result.p95Ms).toBeGreaterThan(0);expect(result.sqlAndQueueSamples.length).toBeGreaterThan(0);
 },60000);
 it('qualifies the reusable dashboard HTTP scenario against actual SQL counters without writes or private response retention',async()=>{
  await api().get('/api/v1/dashboard/admin').expect(401);
  await api().get('/api/v1/dashboard/admin').set('Authorization','Bearer '+intern).expect(403);
  const [expected]=await db.query(`SELECT (SELECT COUNT(*) FROM users WHERE status<>'deleted') userCount,
   (SELECT COUNT(DISTINCT ur.userId) FROM user_roles ur JOIN roles r ON r.id=ur.roleId JOIN users u ON u.id=ur.userId WHERE r.code='instructor' AND u.status<>'deleted') instructorCount,
   (SELECT COUNT(DISTINCT ur.userId) FROM user_roles ur JOIN roles r ON r.id=ur.roleId JOIN users u ON u.id=ur.userId WHERE r.code='intern' AND u.status<>'deleted') internCount,
   (SELECT COUNT(*) FROM internship_sessions WHERE status='active') activeSessions,
   (SELECT COUNT(*) FROM ai_runs WHERE createdAt>=CONVERT(date,SYSUTCDATETIME())) aiRunsToday`);
  const [before]=await db.query('SELECT COUNT(*) total FROM audit_logs');
  const {runLoad}=createRequire(__filename)('../scripts/http-load.cjs'),{dashboardWorkload}=createRequire(__filename)('../scripts/http-dashboard-workload.cjs');
  if(!app.getHttpServer().listening)await app.listen(0,'127.0.0.1');
  const result=await runLoad({origin:'http://127.0.0.1:'+app.getHttpServer().address().port,nonce,root:resolve(__dirname,'../..'),profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:4},maxRequests:1,maxHttpRequests:2,budgetMs:10000,minFreeRamBytes:805306368,workloads:[dashboardWorkload([{userId:actor,accessToken:admin}],expected)],measure:async()=>{const began=performance.now();await db.query('SELECT 1');return {source:'sql-server',database:process.env.E2E_DB_NAME,sqlLatencyMs:performance.now()-began};}});
  expect(result).toMatchObject({status:'VERIFIED',requests:2,scenarioStarts:1,completedScenarios:1,errors:0,scenarioErrors:0,peakActiveHttpRequests:1});
  const [after]=await db.query('SELECT COUNT(*) total FROM audit_logs');expect(after.total).toBe(before.total);
  expect(JSON.stringify(result)).not.toContain(admin);expect(JSON.stringify(result)).not.toContain(actor);
  writeFileSync(resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-dashboard-'+Date.now()+'.json'),JSON.stringify({...result,scope:'Actual owned HTTP Admin principal/dashboard with five SQL counter references; 1 scenario,2 requests, no capacity or other-role dashboard claim'},null,2));
 },60000);
 it('qualifies bounded authentication HTTP scenarios against persisted session/audit state without re-enabling public registration',async()=>{
  const accounts:Array<{email:string;password:string;userId:string}>=[];
  for(let n=0;n<2;n++){
   const userId=randomUUID(),email=userId+'@fixture.invalid',password='Auth-Load-Synthetic-123!';
   await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'HTTP auth synthetic',@2,'active')",[userId,email,await hash(password,10)]);
   await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'",[userId]);accounts.push({email,password,userId});
  }
  const registrationEmail=randomUUID()+'@fixture.invalid';
  await api().post('/api/v1/auth/register').send({email:registrationEmail,password:'Disabled-Registration-123!'}).expect(404);
  const [unregistered]=await db.query('SELECT COUNT(*) total FROM users WHERE email=@0',[registrationEmail]);expect(unregistered.total).toBe(0);
  const {runLoad}=createRequire(__filename)('../scripts/http-load.cjs'),{authenticationWorkload}=createRequire(__filename)('../scripts/http-auth-workload.cjs');
  if(!app.getHttpServer().listening)await app.listen(0,'127.0.0.1');
  const result=await runLoad({origin:'http://127.0.0.1:'+app.getHttpServer().address().port,nonce,root:resolve(__dirname,'../..'),profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:4},maxRequests:accounts.length,maxHttpRequests:accounts.length*2,budgetMs:10000,minFreeRamBytes:805306368,workloads:[authenticationWorkload(accounts)],measure:async()=>{const began=performance.now();await db.query('SELECT 1');return {source:'sql-server',database:process.env.E2E_DB_NAME,sqlLatencyMs:performance.now()-began};}});
  expect(result).toMatchObject({status:'VERIFIED',requests:4,scenarioStarts:2,completedScenarios:2,errors:0,scenarioErrors:0});
  for(const account of accounts){
   const [tokens]=await db.query('SELECT COUNT(*) total,COUNT(DISTINCT familyId) families FROM refresh_tokens WHERE userId=@0',[account.userId]);expect(tokens).toEqual({total:1,families:1});
   const [audit]=await db.query("SELECT COUNT(*) total FROM audit_logs WHERE actorId=@0 AND action='auth.login'",[account.userId]);expect(audit.total).toBe(1);
   const [user]=await db.query('SELECT lastLoginAt FROM users WHERE id=@0',[account.userId]);expect(user.lastLoginAt).toBeTruthy();
  }
  expect(JSON.stringify(result)).not.toMatch(/Auth-Load-Synthetic|accessToken|Bearer/);
  writeFileSync(resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-authentication-'+Date.now()+'.json'),JSON.stringify({...result,scope:'Actual synthetic login/authenticated read/session family/audit/lastLoginAt; public registration404. No live external integrations or capacity acceptance.'},null,2));
 },60000);
 it('runs bounded HTTP notification delivery/readback and verifies ownership and exact persistent fanout',async()=>{
  const sessions:Array<{userId:string;notificationId:string;accessToken:string}>=[];
  for(let n=0;n<2;n++){
   const userId=randomUUID(),email=userId+'@fixture.invalid',password='Notify-Load-Synthetic-123!';
   await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'HTTP notification synthetic',@2,'active')",[userId,email,await hash(password,10)]);
   await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'",[userId]);
   const accessToken=(await api().post('/api/v1/auth/login').send({email,password}).expect(200)).body.accessToken;
   expect(await app.get(NotificationsService).notifyUsers([userId,userId.toUpperCase()],{type:'system',title:'Synthetic HTTP delivery',body:'PRIVATE_NOTIFICATION_LOAD_CANARY'})).toEqual({sent:1,skipped:0});
   const [notification]=await db.query('SELECT id FROM notifications WHERE userId=@0',[userId]);sessions.push({userId,notificationId:notification.id,accessToken});
  }
  await api().get('/api/v1/notifications').expect(401);
  await api().post('/api/v1/notifications/'+sessions[1].notificationId+'/read').set('Authorization','Bearer '+sessions[0].accessToken).expect(403);
  expect((await db.query('SELECT readAt FROM notifications WHERE id=@0',[sessions[1].notificationId]))[0].readAt).toBeNull();
  const {runLoad}=createRequire(__filename)('../scripts/http-load.cjs'),{notificationWorkload}=createRequire(__filename)('../scripts/http-notification-workload.cjs');
  if(!app.getHttpServer().listening)await app.listen(0,'127.0.0.1');
  const result=await runLoad({origin:'http://127.0.0.1:'+app.getHttpServer().address().port,nonce,root:resolve(__dirname,'../..'),profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:4},maxRequests:sessions.length,maxHttpRequests:sessions.length*4,budgetMs:10000,minFreeRamBytes:805306368,workloads:[notificationWorkload(sessions)],measure:async()=>{const began=performance.now();await db.query('SELECT 1');return {source:'sql-server',database:process.env.E2E_DB_NAME,sqlLatencyMs:performance.now()-began};}});
  expect(result).toMatchObject({status:'VERIFIED',requests:8,scenarioStarts:2,completedScenarios:2,errors:0,scenarioErrors:0});
  for(const session of sessions){const [saved]=await db.query('SELECT COUNT(*) total,COUNT(readAt) readCount FROM notifications WHERE userId=@0',[session.userId]);expect(saved).toEqual({total:1,readCount:1});}
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_NOTIFICATION_LOAD_CANARY|accessToken|Bearer|Notify-Load-Synthetic/);
  writeFileSync(resolve(__dirname,'../../.runtime/cv-monitor-20261204/http-notifications-'+Date.now()+'.json'),JSON.stringify({...result,scope:'Actual NotificationsService fanout, HTTP polling/list/read/readback, ownership403 and SQL persistence. This is a small functional fixture, not realtime push or capacity acceptance.'},null,2));
 },60000);
 it('shows current-revision SQL review signals without changing thresholds/outcomes or exposing private assessment text',async()=>{
  const id=await cv('cv_rejected',null),policy={threshold:60,criteria:{},examples:''};
  const [rubric]=await db.query('INSERT INTO cv_screening_rubrics(roundId,authorId,rubric) OUTPUT inserted.version VALUES(@0,@1,@2)',[round,actor,JSON.stringify(policy)]);
  await db.query('INSERT INTO cv_screening_reports(applicationId,revision,rubricVersion,aiRunId,score,report) SELECT id,revision,@1,@2,59,@3 FROM cv_applications WHERE id=@0',[id,rubric.version,randomUUID(),'{"private":"PRIVATE_REVIEW_CANARY"}']);
  await db.query('UPDATE cv_applications SET factsJson=@1,matchJson=@2 WHERE id=@0',[id,'{"confidence":0.55,"private":"PRIVATE_FACTS_CANARY"}','{"confidence":0.9}']);
  const result=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(result.application.status).toBe('cv_rejected');
  expect(result.application.reviewSignals).toMatchObject({recommended:true,score:59,threshold:60,reasons:['near_threshold','low_facts_confidence']});
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_REVIEW_CANARY|PRIVATE_FACTS_CANARY/);
  await db.query('UPDATE cv_applications SET revision=revision+1,factsJson=NULL,matchJson=NULL WHERE id=@0',[id]);
  const refreshed=(await api().get(path+'/'+id).set(auth()).expect(200)).body;
  expect(refreshed.application.reviewSignals).toMatchObject({recommended:false,score:null,threshold:null,reasons:[]});
 });

});
