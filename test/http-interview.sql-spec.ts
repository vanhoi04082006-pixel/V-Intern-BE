import { randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request,Response } from 'express';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { MailTransport } from '../src/communications/mail-transport';
import { GithubClient } from '../src/github/github-client';
import { AI_PROVIDER_TOKEN,AiStructuredRequest } from '../src/ai/ai-provider.interface';
import { MockAiProvider } from '../src/ai/providers/mock.provider';
import { SqlLocalAdmission } from '../src/ai/execution/sql-local-admission';
import { processHttpMetrics } from '../src/common/http-metrics';

describe('bounded HTTP interview with actual SQL, conversation and strict Mock admission',()=>{
 const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-interview-'+Date.now()),nonce=randomBytes(32).toString('base64url'),role='http-interview-fixture',round=randomUUID(),owner=randomUUID(),slot=randomUUID();
 const ids=Array.from({length:4},()=>randomUUID()),localRequire=createRequire(__filename),reports:Array<Record<string,unknown>>=[];
 const prompts=Array.from({length:10},(_,n)=>n<8?`Câu hỏi fixture ${n+1}: Bạn giải thích cách kiểm thử một chức năng như thế nào?`:`Fixture question ${n+1}: How would you explain a software test?`);
 let app:INestApplication,db:DataSource,database:string,origin:string,externalDeliveries=0;
 let participants:Array<{userId:string;token:string;roleCode:string;answers:string[];followUpAnswer:string;expectedDecision:string;expectedOverallScore:number}>;
 async function start(){
  const module=await Test.createTestingModule({imports:[AppModule]})
   .overrideProvider(MailTransport).useValue({configured:()=>true,send:async()=>{externalDeliveries++;throw Error('Fixture forbids external delivery');}})
   .overrideProvider(GithubClient).useValue({call:async()=>{throw Error('Fixture forbids external GitHub requests');}})
   .overrideProvider(AI_PROVIDER_TOKEN).useFactory({inject:[ConfigService,DataSource],factory:(config:ConfigService,sql:DataSource)=>{
    const admission=new SqlLocalAdmission(sql,config),common=new MockAiProvider(config,admission);
    return {name:common.name,model:common.model,onModuleInit:()=>common.onModuleInit(),onModuleDestroy:()=>common.onModuleDestroy(),generateStructured:<T>(request:AiStructuredRequest<T>,signal?:AbortSignal)=>{
     if(request.task!=='interview_next_question')return common.generateStructured(request,signal);
     // Exact synthetic approved-question lookup, not a model or a semantic-quality oracle.
     const planned=request.input.plannedQuestion;if(typeof planned!=='string'||!prompts.includes(planned))throw Error('Unknown synthetic interview question');
     const fixtureConfig=new ConfigService({NODE_ENV:'test',DB_NAME:database,AI_MOCK_ENABLED:'true',AI_MOCK_LATENCY_MS:'5',AI_MOCK_SCENARIO:'normal',AI_MOCK_RESPONSES_JSON:JSON.stringify({interview_next_question:{message:planned}})});
     return new MockAiProvider(fixtureConfig,admission).generateStructured(request,signal);
    }};
   }}).compile();
  app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');
  app.use('/_qualification/ownership',(req:Request,res:Response)=>{if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});});
  app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));processHttpMetrics.attachServer(app.getHttpServer());await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
 }
 beforeAll(async()=>{
  database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  const evaluation={technicalScore:80,softSkillScore:80,criteria:['knowledge','communication','problem_solving','english','confidence','reasoning'].map(code=>({code,score:80,feedback:'Synthetic fixture reference, not a real AI quality assessment.'})),strengths:['Synthetic demonstrated evidence'],weaknesses:['Synthetic improvement'],feedback:'Synthetic functional evaluation only.',recommendedRole:null};
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_LOCAL_ONLY:'true',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:JSON.stringify({'business-agent-decision':{$mockSequence:[{action:'tool',query:'Synthetic interview assessment evidence'},{action:'final',query:''}]},interview_follow_up:{needsFollowUp:false,message:''},'recruitment-evaluation':evaluation}),AI_MOCK_SCENARIO:'normal',AI_MOCK_LATENCY_MS:'5',AI_MOCK_FAILURES_BEFORE_SUCCESS:'0',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:join(base,'cv'),PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  mkdirSync(base,{recursive:true});db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  for(const id of [owner,...ids]){await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic HTTP interview user','unused-synthetic-hash','active')",[id,id+'@fixture.invalid']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,id===owner?'instructor':'intern']);}
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'HTTP interview fixture','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))",[round,owner]);
  await db.query("INSERT INTO career_roles(code,name,description,requiredSkillsJson,status,acceptingApplications) VALUES(@0,'HTTP interview fixture','Synthetic functional fixture','[\"testing\"]','published',1)",[role]);
  for(let n=0;n<10;n++)await db.query("INSERT INTO interview_questions(id,roleCode,category,difficulty,prompt,rubricJson,isActive,sortOrder) VALUES(@0,@1,@2,'easy',@3,@4,1,@5)",[randomUUID(),role,n>=2&&n<8?'technical':'soft',prompts[n],JSON.stringify({phase:n<2?'introduction':n<8?'technical':'english',expected:'Private expected evidence',keywords:['testing'],scoringGuide:'Private scoring rubric'}),n]);
  await db.query("INSERT INTO interview_slots(id,roundId,roleCode,startsAt,endsAt,timezone,capacity,minimumPreparationMinutes,credentialsLeadMinutes,status) VALUES(@0,@1,@2,DATEADD(minute,-1,SYSUTCDATETIME()),DATEADD(minute,30,SYSUTCDATETIME()),'Asia/Ho_Chi_Minh',3,60,30,'open')",[slot,round,role]);
  for(const userId of ids.slice(0,3)){
   const application=randomUUID();await db.query("INSERT INTO recruitment_profiles(userId,selectedRole,status,attemptCount) VALUES(@0,@1,'role_selected',0)",[userId,role]);
   await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,verifiedAt,status,matchedRole,userId) VALUES(@0,@1,@2,N'Synthetic scheduled interview candidate','cv-consent-v1',SYSUTCDATETIME(),SYSUTCDATETIME(),'booked',@3,@4)",[application,round,userId+'@fixture.invalid',role,userId]);
   await db.query('INSERT INTO interview_bookings(id,applicationId,slotId) VALUES(@0,@1,@2)',[randomUUID(),application,slot]);
  }
  await start();participants=ids.slice(0,3).map(userId=>({userId,token:app.get(JwtService).sign({sub:userId,av:0}),roleCode:role,answers:Array.from({length:10},()=> 'Synthetic answer: I write an isolated test, run it, inspect the assertion and verify the API contract.'),followUpAnswer:'Synthetic supporting test evidence.',expectedDecision:'passed',expectedOverallScore:80}));
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 async function run(level:1|20,selected:typeof participants){
  const {runLoad}=localRequire('../scripts/http-load.cjs'),{interviewWorkload}=localRequire('../scripts/http-interview-workload.cjs');
  const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:10},maxRequests:selected.length,maxHttpRequests:100,budgetMs:30000,requestTimeoutMs:10000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[interviewWorkload({participants:selected})],measure:async()=>{const began=performance.now(),[row]=await db.query("SELECT COUNT(*) jobsCompleted FROM interview_sessions WHERE roleCode=@0 AND status='completed'",[role]);return {source:'sql-server',database,queryId:'http-interview-lifecycle',sqlLatencyMs:performance.now()-began,jobsCompleted:row.jobsCompleted};}});
  reports.push(report);writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Actual HTTP interview and SQL persistence; strict synthetic Mock fixtures only, not semantic quality or capacity',report,externalDeliveries},null,2));return report;
 }
 it('completes a scheduled candidate through ten actual HTTP conversation turns and backend-computed evaluation',async()=>{
  const result=await run(1,participants.slice(0,1));expect(result.status).toBe('VERIFIED');expect(result.completedScenarios).toBe(1);expect(result.scenarioErrors).toBe(0);
  const [session]=await db.query('SELECT status,questionCount,attemptNumber FROM interview_sessions WHERE userId=@0',[ids[0]]);expect(session).toEqual({status:'completed',questionCount:10,attemptNumber:1});
 },60000);
 it('runs two distinct candidates concurrently with SQL admission, complete evidence and no duplicate submissions or questions',async()=>{
  const report=await run(20,participants.slice(1));expect(report.status).toBe('VERIFIED');expect(report.completedScenarios).toBe(2);expect(report.scenarioErrors).toBe(0);
  const [counts]=await db.query(`SELECT (SELECT COUNT(*) FROM interview_sessions WHERE roleCode=@0 AND status='completed') sessions,
   (SELECT COUNT(*) FROM interview_answers) answers,(SELECT COUNT(*) FROM interview_conversation_turns WHERE status='ready') turns,
   (SELECT COUNT(*) FROM recruitment_results WHERE overallScore=80 AND decision='passed') results,
   (SELECT COUNT(*) FROM recruitment_profiles WHERE status='passed' AND attemptCount=1 AND recruitedAt IS NOT NULL) profiles,
   (SELECT COUNT(*) FROM ai_runs WHERE provider='mock' AND status='succeeded') aiRuns,
   (SELECT COUNT(*) FROM ai_local_jobs WHERE status='COMPLETED' AND capacityHeld=0) receipts,
   (SELECT COUNT(*) FROM ai_local_jobs WHERE status IN('QUEUED','PROCESSING') OR capacityHeld=1) activeReceipts,
   (SELECT COUNT(*) FROM agent_runs WHERE status='succeeded' AND agentId='interview-conversation') conversationAgents,
   (SELECT COUNT(*) FROM agent_runs WHERE status='succeeded' AND agentId='interview-evaluator') evaluatorAgents`,[role]);
  expect(counts).toEqual({sessions:3,answers:30,turns:30,results:3,profiles:3,aiRuns:153,receipts:153,activeReceipts:0,conversationAgents:48,evaluatorAgents:3});expect(externalDeliveries).toBe(0);
  const turns:Array<{sessionId:string;position:number;prompt:string}>=await db.query('SELECT t.sessionId,q.position,t.prompt FROM interview_conversation_turns t JOIN interview_session_questions q ON q.id=t.questionId ORDER BY t.sessionId,q.position');
  for(const sessionId of new Set(turns.map(t=>t.sessionId))){const own=turns.filter(t=>t.sessionId===sessionId);expect(own).toHaveLength(10);expect(own.filter(t=>t.prompt.startsWith('Xin chào!'))).toHaveLength(1);expect(new Set(own.map(t=>t.prompt.replace(/^Xin chào![\s\S]*?fixture\. /,'').trim())).size).toBe(10);expect(own.every(t=>!t.prompt.includes('Private scoring rubric'))).toBe(true);}
 },60000);
 it('keeps completed outcomes through restart, denies foreign access and idempotently reads back an acknowledged submission',async()=>{
  const [session]=await db.query('SELECT id FROM interview_sessions WHERE userId=@0',[ids[0]]),snapshot=async()=>db.query("SELECT (SELECT COUNT(*) FROM recruitment_results) results,(SELECT COUNT(*) FROM ai_runs) aiRuns,(SELECT COUNT(*) FROM notifications) notifications,(SELECT COUNT(*) FROM audit_logs WHERE action='interview.submitted') submitted");
  const before=await snapshot();await app.close();await start();
  const dispatch=async(path:string,token?:string,method='GET')=>{const response=await fetch(origin+'/api/v1'+path,{method,headers:token?{Authorization:'Bearer '+token}:{},redirect:'error',signal:AbortSignal.timeout(10000)});const json:unknown=await response.json();return {status:response.status,json};};
  expect((await dispatch('/recruitment/me/interviews/'+session.id)).status).toBe(401);
  expect((await dispatch('/recruitment/me/interviews/'+session.id,app.get(JwtService).sign({sub:ids[3],av:0}))).status).toBe(404);
  expect((await dispatch('/recruitment/me/result',participants[0].token)).json).toMatchObject({sessionId:session.id,overallScore:80,decision:'passed'});
  const duplicate=await dispatch('/recruitment/me/interviews/'+session.id+'/submit',participants[0].token,'POST');expect(duplicate.status).toBe(200);expect(duplicate.json).toMatchObject({session:{id:session.id,status:'completed'},result:{sessionId:session.id,overallScore:80}});expect(await snapshot()).toEqual(before);expect(externalDeliveries).toBe(0);
  writeFileSync(join(base,'qualification.json'),JSON.stringify({status:'MOCK VERIFIED',scope:'Three synthetic scheduled interviews through real HTTP/SQL/AiService/conversation/evaluator Agent graphs/strict Mock provider and inference admission; deterministic fixture output and backend scoring only; no real semantic quality, fairness,all12-Agent or user-capacity claim',database,configuredLevels:[1,20],scenarios:3,mainQuestions:30,answers:30,results:3,agentRuns:51,aiRuns:153,receipts:153,inferenceConcurrency:1,externalDeliveries,restartReadback:true,foreign404:true,anonymous401:true,acknowledgedDuplicateSubmissionUnchanged:true,reports:reports.length},null,2));
 },60000);
});
