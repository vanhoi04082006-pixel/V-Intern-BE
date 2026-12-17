import { randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import type { Request,Response } from 'express';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { MailTransport } from '../src/communications/mail-transport';
import { GithubClient } from '../src/github/github-client';
import { Project } from '../src/projects/entities/project.entity';
import { InternshipSession } from '../src/sessions/entities/internship-session.entity';
import { Assignment } from '../src/assignments/entities/assignment.entity';
import { Task } from '../src/tasks/entities/task.entity';

describe('bounded actual task assignment HTTP, scoped SQL authority and restart readback',()=>{
 const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-task-assignment-'+Date.now()),nonce=randomBytes(32).toString('base64url'),owner=randomUUID(),foreign=randomUUID(),students=Array.from({length:4},()=>randomUUID()),localRequire=createRequire(__filename);
 let app:INestApplication,db:DataSource,database:string,origin:string,externalCalls=0,project:Project;
 let participants:Array<{managerId:string;managerToken:string;assigneeId:string;assigneeToken:string;taskId:string;projectId:string;expectedVersion:number}>;
 async function start(){
  const module=await Test.createTestingModule({imports:[AppModule]})
   .overrideProvider(MailTransport).useValue({configured:()=>false,send:async()=>{externalCalls++;throw Error('Fixture forbids email delivery');}})
   .overrideProvider(GithubClient).useValue({call:async()=>{externalCalls++;throw Error('Fixture forbids GitHub requests');}}).compile();
  app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');
  app.use('/_qualification/ownership',(req:Request,res:Response)=>{if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});});
  app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
 }
 beforeAll(async()=>{
  database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_LOCAL_ONLY:'true',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_MOCK_SCENARIO:'normal',AI_MOCK_FAILURES_BEFORE_SUCCESS:'0',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:join(base,'cv'),OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  mkdirSync(base,{recursive:true});db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  for(const id of [owner,foreign,...students]){await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic HTTP assignment user','unused-synthetic-hash','active')",[id,id+'@fixture.invalid']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,[owner,foreign].includes(id)?'instructor':'intern']);}
  project=await db.getRepository(Project).save({code:'HTTP-'+randomUUID(),name:'Synthetic assignment project',description:'Real scoped task assignment fixture',mentorId:owner,status:'active'});
  const session=await db.getRepository(InternshipSession).save({code:'HTTP-'+randomUUID(),name:'Synthetic assignment session',leadInstructorId:owner,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)}),tasks:Task[]=[];
  for(const userId of students.slice(0,3)){
   await db.getRepository(Assignment).save({internId:userId,projectId:project.id,sessionId:session.id,status:'active',assignedById:owner,assignedAt:new Date()});
   tasks.push(await db.getRepository(Task).save({code:'HTTP-'+randomUUID(),title:'Synthetic unassigned task',projectId:project.id,createdById:owner,status:'todo',priority:'medium',progress:0}));
  }
  await start();participants=tasks.map((task,n)=>({managerId:owner,managerToken:app.get(JwtService).sign({sub:owner,av:0}),assigneeId:students[n],assigneeToken:app.get(JwtService).sign({sub:students[n],av:0}),taskId:task.id,projectId:project.id,expectedVersion:task.version}));
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 async function run(level:1|20,selected:typeof participants){
  const {runLoad}=localRequire('../scripts/http-load.cjs'),{taskAssignmentWorkload}=localRequire('../scripts/http-task-assignment-workload.cjs');
  const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:10},maxRequests:selected.length,maxHttpRequests:selected.length*5,budgetMs:15000,requestTimeoutMs:5000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[taskAssignmentWorkload({participants:selected})],measure:async()=>{const began=performance.now();await db.query('SELECT COUNT(*) assigned FROM tasks WHERE projectId=@0 AND assigneeId IS NOT NULL',[project.id]);return {source:'sql-server',database,queryId:'http-task-assignment',sqlLatencyMs:performance.now()-began};}});
  writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Actual manager/assignee HTTP with scoped SQL mutation; no capacity or AI inference acceptance',report,externalCalls},null,2));return report;
 }
 it('assigns one existing task under the real managing principal and reads the same version as the assignee',async()=>{
  const report=await run(1,participants.slice(0,1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(5);expect(report.completedScenarios).toBe(1);expect(report.scenarioErrors).toBe(0);
 },30000);
 it('assigns two distinct tasks and persists one exact notification, assignment audit and activity per task',async()=>{
  const report=await run(20,participants.slice(1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(10);expect(report.completedScenarios).toBe(2);expect(report.scenarioErrors).toBe(0);
  const [counts]=await db.query(`SELECT (SELECT COUNT(*) FROM tasks WHERE projectId=@0 AND assigneeId IS NOT NULL AND version=2 AND status='todo') tasks,
   (SELECT COUNT(*) FROM audit_logs WHERE action='task.assignee_changed') assignmentAudits,(SELECT COUNT(*) FROM audit_logs WHERE action='task.updated') updateAudits,
   (SELECT COUNT(*) FROM activity_events WHERE action='task.assigned') activities,(SELECT COUNT(*) FROM notifications WHERE type='task') notifications,
   (SELECT COUNT(*) FROM ai_runs) aiRuns,(SELECT COUNT(*) FROM ai_local_jobs) inferenceReceipts`,[project.id]);
  expect(counts).toEqual({tasks:3,assignmentAudits:3,updateAudits:3,activities:3,notifications:3,aiRuns:0,inferenceReceipts:0});expect(externalCalls).toBe(0);
  for(const participant of participants){const [notice]=await db.query("SELECT COUNT(*) n FROM notifications WHERE userId=@0 AND linkUrl=@1 AND type='task'",[participant.assigneeId,'/intern/tasks/'+participant.taskId]);expect(notice.n).toBe(1);}
 },30000);
 it('restores authoritative assignment views after restart and denies stale, unmanaged, unauthorized and inactive-assignee edits',async()=>{
  const snapshot=async()=>db.query("SELECT (SELECT SUM(version) FROM tasks) versions,(SELECT COUNT(*) FROM audit_logs WHERE action LIKE 'task.%') audits,(SELECT COUNT(*) FROM notifications) notifications");
  const before=await snapshot();await app.close();await start();const sample=participants[0],route='/api/v1/tasks/'+sample.taskId;
  const dispatch=async(token?:string,body?:Record<string,unknown>)=>{const response=await fetch(origin+route,{method:body?'PATCH':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(5000)});const json:unknown=await response.json();return {status:response.status,json};};
  expect((await dispatch()).status).toBe(401);expect((await dispatch(sample.assigneeToken)).json).toMatchObject({id:sample.taskId,assigneeId:sample.assigneeId.toUpperCase(),version:2,status:'todo'});
  const foreignToken=app.get(JwtService).sign({sub:foreign,av:0});expect((await dispatch(foreignToken)).status).toBe(403);
  expect((await dispatch(foreignToken,{expectedVersion:2,assigneeId:students[1]})).status).toBe(403);
  expect((await dispatch(sample.assigneeToken,{expectedVersion:2,assigneeId:students[1]})).status).toBe(403);
  expect((await dispatch(sample.managerToken,{expectedVersion:1,assigneeId:sample.assigneeId})).status).toBe(409);
  expect((await dispatch(sample.managerToken,{expectedVersion:2,assigneeId:students[3]})).status).toBe(409);
  expect(await snapshot()).toEqual(before);expect(externalCalls).toBe(0);
  writeFileSync(join(base,'qualification.json'),JSON.stringify({status:'VERIFIED',scope:'Actual manager-to-assignee task HTTP/SQL/version/audit/notification and restart/authorization scope only; no project-placement creation, model inference or capacity claim',database,configuredLevels:[1,20],scenarios:3,httpRequests:15,tasks:3,assignmentAudits:3,updateAudits:3,activities:3,notifications:3,modelCalls:0,externalCalls,restartReadback:true,anonymous401:true,foreign403:true,assigneeCannotManage403:true,stale409:true,inactiveAssignee409:true},null,2));
 },30000);
});
