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
import { processHttpMetrics } from '../src/common/http-metrics';

describe('bounded real HTTP submission intake, SQL authority and restart readback',()=>{
 const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-submission-'+Date.now()),nonce=randomBytes(32).toString('base64url'),owner=randomUUID(),ids=Array.from({length:4},()=>randomUUID()),localRequire=createRequire(__filename),reports:Array<Record<string,unknown>>=[];
 let app:INestApplication,db:DataSource,database:string,origin:string,externalCalls=0,project:Project;
 let participants:Array<{userId:string;token:string;taskId:string;projectId:string;version:number;prUrl:string;summary:string;expectedHeadSha:null}>;
 async function start(){
  const module=await Test.createTestingModule({imports:[AppModule]})
   .overrideProvider(MailTransport).useValue({configured:()=>false,send:async()=>{externalCalls++;throw Error('Fixture forbids email delivery');}})
   .overrideProvider(GithubClient).useValue({call:async()=>{externalCalls++;throw Error('Fixture forbids GitHub requests');}}).compile();
  app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');
  app.use('/_qualification/ownership',(req:Request,res:Response)=>{if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});});
  app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));processHttpMetrics.attachServer(app.getHttpServer());await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
 }
 beforeAll(async()=>{
  database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_LOCAL_ONLY:'true',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_MOCK_SCENARIO:'normal',AI_MOCK_FAILURES_BEFORE_SUCCESS:'0',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:join(base,'cv'),OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  mkdirSync(base,{recursive:true});db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  for(const id of [owner,...ids]){await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic HTTP submission user','unused-synthetic-hash','active')",[id,id+'@fixture.invalid']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,id===owner?'instructor':'intern']);}
  project=await db.getRepository(Project).save({code:'HTTP-'+randomUUID(),name:'Synthetic submission project',description:'Unmanaged task intake fixture; no repository fetch or official grading',mentorId:owner,status:'active'});
  const session=await db.getRepository(InternshipSession).save({code:'HTTP-'+randomUUID(),name:'Synthetic submission session',leadInstructorId:owner,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)});
  const tasks:Task[]=[];
  for(const userId of ids.slice(0,3)){
   await db.getRepository(Assignment).save({internId:userId,projectId:project.id,sessionId:session.id,status:'active',assignedById:owner,assignedAt:new Date()});
   tasks.push(await db.getRepository(Task).save({code:'HTTP-'+randomUUID(),title:'Synthetic versioned submission task',projectId:project.id,assigneeId:userId,createdById:owner,status:'doing',priority:'medium',progress:50}));
  }
  await start();participants=tasks.map((task,n)=>({userId:ids[n],token:app.get(JwtService).sign({sub:ids[n],av:0}),taskId:task.id,projectId:project.id,version:task.version,prUrl:'https://github.com/synthetic-owner/fixture-repo/pull/'+(n+1),summary:'Synthetic submission: implemented the assigned API and deterministic tests.',expectedHeadSha:null}));
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 async function run(level:1|20,selected:typeof participants){
  const {runLoad}=localRequire('../scripts/http-load.cjs'),{submissionWorkload}=localRequire('../scripts/http-submission-workload.cjs');
  const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:10},maxRequests:selected.length,maxHttpRequests:selected.length*5,budgetMs:15000,requestTimeoutMs:5000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[submissionWorkload({participants:selected})],measure:async()=>{const began=performance.now();await db.query("SELECT COUNT(*) persisted FROM task_submissions s JOIN tasks t ON t.id=s.taskId WHERE t.projectId=@0 AND s.status='submitted'",[project.id]);return {source:'sql-server',database,queryId:'http-submission-intake',sqlLatencyMs:performance.now()-began};}});
  reports.push(report);writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Actual versioned unmanaged submission intake/readback. No review, official score, model inference or capacity acceptance.',report,externalCalls},null,2));return report;
 }
 it('submits one own task through the actual HTTP dispatcher and reads the committed intake and version transition',async()=>{
  const report=await run(1,participants.slice(0,1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(5);expect(report.completedScenarios).toBe(1);expect(report.scenarioErrors).toBe(0);
 },30000);
 it('submits two distinct tasks with bounded concurrent scenarios and exact SQL/audit/notification evidence without grading',async()=>{
  const report=await run(20,participants.slice(1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(10);expect(report.completedScenarios).toBe(2);expect(report.scenarioErrors).toBe(0);
  const [counts]=await db.query(`SELECT (SELECT COUNT(*) FROM task_submissions WHERE status='submitted' AND score IS NULL AND reviewerId IS NULL AND headSha IS NULL) submissions,
   (SELECT COUNT(*) FROM tasks WHERE projectId=@0 AND status='review' AND version=2) tasks,
   (SELECT COUNT(*) FROM task_status_histories WHERE toStatus='review') transitions,
   (SELECT COUNT(*) FROM audit_logs WHERE action='submission.create') audits,
   (SELECT COUNT(*) FROM notifications WHERE type='task.submitted' AND userId=@1) notifications,
   (SELECT COUNT(*) FROM ai_runs) aiRuns,(SELECT COUNT(*) FROM ai_local_jobs) inferenceReceipts,(SELECT COUNT(*) FROM submission_code_reviews) reviews`,[project.id,owner]);
  expect(counts).toEqual({submissions:3,tasks:3,transitions:3,audits:3,notifications:3,aiRuns:0,inferenceReceipts:0,reviews:0});expect(externalCalls).toBe(0);
  const [duplicates]=await db.query('SELECT COUNT(*) n FROM(SELECT taskId FROM task_submissions GROUP BY taskId HAVING COUNT(*)>1)d');expect(duplicates.n).toBe(0);
 },30000);
 it('preserves SQL outcomes after restart and rejects anonymous, foreign, stale/duplicate and over-posted submissions',async()=>{
  const snapshot=async()=>db.query("SELECT (SELECT COUNT(*) FROM task_submissions) submissions,(SELECT COUNT(*) FROM notifications) notifications,(SELECT COUNT(*) FROM audit_logs WHERE action='submission.create') audits,(SELECT SUM(version) FROM tasks) versions");
  const before=await snapshot();await app.close();await start();
  const dispatch=async(route:string,token?:string,body?:Record<string,unknown>)=>{const response=await fetch(origin+'/api/v1'+route,{method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(5000)});const json:unknown=await response.json();return {status:response.status,json};};
  const sample=participants[0],route='/tasks/'+sample.taskId+'/submissions',body={prUrl:sample.prUrl,summary:sample.summary,version:2};
  expect((await dispatch(route)).status).toBe(401);
  expect((await dispatch(route,app.get(JwtService).sign({sub:ids[3],av:0}))).status).toBe(403);
  const persisted=await dispatch(route,sample.token);expect(persisted.status).toBe(200);expect(persisted.json).toEqual([expect.objectContaining({taskId:sample.taskId,internId:sample.userId.toUpperCase(),status:'submitted',score:null})]);
  expect((await dispatch(route,sample.token,{...body,version:1})).status).toBe(409);
  expect((await dispatch(route,sample.token,body)).status).toBe(409);
  expect((await dispatch(route,sample.token,{...body,score:100})).status).toBe(400);
  expect(await snapshot()).toEqual(before);expect(externalCalls).toBe(0);
  writeFileSync(join(base,'qualification.json'),JSON.stringify({status:'VERIFIED',scope:'Actual unmanaged submission HTTP/SQL intake and version/authorization/duplicate/restart readback only; no managed review, official grading, AI quality or user capacity claim',database,configuredLevels:[1,20],scenarios:3,httpRequests:15,submissions:3,transitions:3,audits:3,notifications:3,modelCalls:0,externalCalls,restartReadback:true,anonymous401:true,foreign403:true,stale409:true,duplicate409:true,overPost400:true,reports:reports.length},null,2));
 },30000);
});
