import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { Request,Response } from 'express';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { MailTransport } from '../src/communications/mail-transport';
import { GithubClient } from '../src/github/github-client';
import { ApplicationWorkflow } from '../src/applications/application-workflow.service';
import { processHttpMetrics } from '../src/common/http-metrics';

describe('bounded HTTP CV verification and real domain worker with strict Mock AI',()=>{
  const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-cv-processing-'+Date.now()),cvStorage=join(base,'cv'),round=randomUUID(),actor=randomUUID(),slot=randomUUID(),nonce=randomBytes(32).toString('base64url'),role='http-cv-fixture-role';
  const cases=Array.from({length:3},()=>({applicationId:randomUUID(),roundId:round,verificationToken:randomBytes(32).toString('base64url'),revision:1,expectedStatus:'booked',expectedRoleCode:role}));
  const localRequire=createRequire(__filename),reports:Array<Record<string,unknown>>=[];
  let app:INestApplication,db:DataSource,origin:string,database:string,timer:ReturnType<typeof setInterval>|undefined,activeTick:Promise<unknown>|undefined;
  let workerError:unknown,externalDeliveries=0,stopping=false;
  beforeAll(async()=>{
    database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
    const assessment=Object.fromEntries(['content','layout','presentation','readability'].map(key=>[key,{level:4,reason:'Dẫn chứng fixture đúng định dạng.',ref:'page:1',quote:'React and TypeScript',page:1}]));
    const fixtures={'business-agent-decision':{$mockSequence:[{action:'tool',query:'React TypeScript CV evidence'},{action:'final',query:''}]},'cv-quality-screening':assessment,'cv-analysis':{confidence:0.9,missing:[],facts:[{skill:'React',evidenceIndex:0}]},'cv-role-match':{roleCode:role,factIndexes:[0],confidence:0.9,reason:'Fixture React evidence supports the configured role.'},'interview-coordination':{slotId:slot,reason:'The only available fixture slot.'}};
    Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_LOCAL_ONLY:'true',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:JSON.stringify(fixtures),AI_MOCK_SCENARIO:'normal',AI_MOCK_LATENCY_MS:'5',AI_MOCK_FAILURES_BEFORE_SUCCESS:'0',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:cvStorage,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
    mkdirSync(cvStorage,{recursive:true});db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic CV workflow instructor','unused-synthetic-hash','active')",[actor,actor+'@fixture.invalid']);
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='instructor'",[actor]);
    await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'HTTP CV worker fixture','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
    await db.query("INSERT INTO career_roles(code,name,description,requiredSkillsJson,status,acceptingApplications) VALUES(@0,'HTTP CV fixture role','Synthetic React role','[\"React\"]','published',1)",[role]);
    for(let n=0;n<10;n++)await db.query("INSERT INTO interview_questions(id,roleCode,category,difficulty,prompt,rubricJson,isActive,sortOrder) VALUES(@0,@1,@2,'easy','Synthetic question',@3,1,@4)",[randomUUID(),role,n<6?'technical':'soft',JSON.stringify({phase:n<6?'technical':n<8?'introduction':'english'}),n]);
    await db.query("INSERT INTO interview_slots(id,roundId,roleCode,startsAt,endsAt,timezone,capacity,minimumPreparationMinutes,credentialsLeadMinutes,status) VALUES(@0,@1,@2,DATEADD(hour,3,SYSUTCDATETIME()),DATEADD(hour,4,SYSUTCDATETIME()),'Asia/Ho_Chi_Minh',3,60,30,'open')",[slot,round,role]);
    const policy={threshold:60,criteria:Object.fromEntries([['content',45],['layout',25],['presentation',15],['readability',15]].map(([key,weight])=>[key,{weight,instructions:'Synthetic evidence-based fixture criterion.'}])),examples:'Fixture scoring verifies contracts, not semantic quality.'};
    await db.query('INSERT INTO cv_screening_rubrics(roundId,authorId,rubric) VALUES(@0,@1,@2)',[round,actor,JSON.stringify(policy)]);
    const PDFDocument=localRequire('pdfkit'),text='React and TypeScript with automated tests, SQL APIs and Git. Synthetic CV without personal information.';
    const pdf=await new Promise<Buffer>(accept=>{const doc=new PDFDocument(),parts:Buffer[]=[];doc.on('data',(part:Buffer)=>parts.push(part));doc.on('end',()=>accept(Buffer.concat(parts)));doc.text(text);doc.end();});
    for(const sample of cases){const fileId=randomUUID();writeFileSync(join(cvStorage,fileId),pdf,{mode:0o600});await db.query(`INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,verificationHash,verificationExpiresAt,fileId,fileFormat,fileSha256,segmentsJson)
      VALUES(@0,@1,@2,N'Synthetic HTTP worker candidate','cv-consent-v1',SYSUTCDATETIME(),@3,DATEADD(day,1,SYSUTCDATETIME()),@4,'pdf',@5,@6)`,[sample.applicationId,round,BigInt('0x'+randomUUID().replace(/-/g,'')).toString()+'@lachong.edu.vn',createHash('sha256').update(sample.verificationToken).digest('hex'),fileId,createHash('sha256').update(pdf).digest('hex'),JSON.stringify([{ref:'page:1',text}])]);}
    const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(MailTransport).useValue({configured:()=>true,send:async()=>{externalDeliveries++;throw Error('Fixture forbids external delivery');}}).overrideProvider(GithubClient).useValue({call:async()=>{throw Error('Fixture forbids external GitHub requests');}}).compile();
    app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.use('/_qualification/ownership',(req:Request,res:Response)=>{if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});});
    app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));processHttpMetrics.attachServer(app.getHttpServer());await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
    const workflow=app.get(ApplicationWorkflow);timer=setInterval(()=>{if(!stopping&&!activeTick)activeTick=workflow.tick().catch(error=>{workerError=error;}).finally(()=>{activeTick=undefined;});},500);timer.unref();
  },120000);
  afterAll(async()=>{stopping=true;if(timer)clearInterval(timer);await activeTick;await app?.close();if(db?.isInitialized)await db.destroy();});
  async function run(level:1|20,selected:typeof cases){
    const {runLoad}=localRequire('../scripts/http-load.cjs'),{cvVerificationWorkload}=localRequire('../scripts/http-cv-verification-workload.cjs');
    const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:10},maxRequests:selected.length,maxHttpRequests:200,budgetMs:30000,requestTimeoutMs:10000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[cvVerificationWorkload({participants:selected,maximumPolls:80})],measure:async()=>{
      const began=performance.now(),[metrics]=await db.query(`SELECT SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) queued,SUM(CASE WHEN status='booked' THEN 1 ELSE 0 END) jobsCompleted,
        AVG(CONVERT(float,DATEDIFF_BIG(millisecond,verifiedAt,processingStartedAt))) queueWaitingMs,AVG(CONVERT(float,DATEDIFF_BIG(millisecond,verifiedAt,processingCompletedAt))) jobCompletionMs FROM cv_applications WHERE roundId=@0`,[round]);
      return {source:'sql-server',database,queryId:'cv-worker-lifecycle',sqlLatencyMs:performance.now()-began,queued:Number(metrics.queued??0),jobsCompleted:Number(metrics.jobsCompleted??0),queueWaitingMs:metrics.queueWaitingMs??null,jobCompletionMs:metrics.jobCompletionMs??null};
    }});
    reports.push(report);writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Actual candidate HTTP verification/polling and real domain worker with strict Mock provider; fixture semantics only, not model quality or capacity',report,externalDeliveries},null,2));return report;
  }
  it('completes one HTTP candidate through screening, all three real CV Agent graphs and a persisted booking',async()=>{
    // Exercise an acknowledged503 retry inside inference; never replay the business verification/booking.
    app.get(ConfigService).set('AI_MOCK_FAILURES_BEFORE_SUCCESS',1);app.get(ConfigService).set('ai.maxRetries',1);
    const result=await run(1,cases.slice(0,1));expect(result.status).toBe('VERIFIED');expect(result.completedScenarios).toBe(1);expect(result.scenarioErrors).toBe(0);expect(workerError).toBeUndefined();
    const [application]=await db.query('SELECT status,matchedRole,processingStartedAt,processingCompletedAt FROM cv_applications WHERE id=@0',[cases[0].applicationId]);expect(application).toMatchObject({status:'booked',matchedRole:role});expect(application.processingStartedAt).toBeTruthy();expect(application.processingCompletedAt).toBeTruthy();
    const agents:Array<{agentId:string;status:string}>=await db.query("SELECT agentId,status FROM agent_runs WHERE LOWER(JSON_VALUE(inputJson,'$.resourceId'))=LOWER(@0)",[cases[0].applicationId]);expect(agents.map(row=>row.agentId).sort()).toEqual(['cv-analyst','interview-coordinator','role-matcher']);expect(agents.every(row=>row.status==='succeeded')).toBe(true);
    const [screen]=await db.query('SELECT score FROM cv_screening_reports WHERE applicationId=@0',[cases[0].applicationId]);expect(screen.score).toBe(100);
    const [retry]=await db.query("SELECT COUNT(*) n FROM ai_local_jobs WHERE status='FAILED' AND capacityHeld=0 AND errorCode IS NOT NULL");expect(retry.n).toBe(1);
  },60000);
  it('runs two bounded candidate sessions with one authoritative worker/inference slot and no duplicate business mutations',async()=>{
    const result=await run(20,cases.slice(1));expect(result.status).toBe('VERIFIED');expect(result.completedScenarios).toBe(2);expect(result.scenarioErrors).toBe(0);expect(workerError).toBeUndefined();
    const [counts]=await db.query(`SELECT (SELECT COUNT(*) FROM cv_applications WHERE roundId=@0 AND status='booked') applications,
      (SELECT COUNT(*) FROM interview_bookings WHERE slotId=@1 AND status='confirmed') bookings,(SELECT COUNT(*) FROM cv_screening_reports p JOIN cv_applications a ON a.id=p.applicationId WHERE a.roundId=@0 AND p.score=100) screens,
      (SELECT COUNT(*) FROM agent_runs WHERE agentId IN('cv-analyst','role-matcher','interview-coordinator') AND status='succeeded') agents,
      (SELECT COUNT(*) FROM ai_runs WHERE provider='mock' AND status='succeeded') aiRuns,(SELECT COUNT(*) FROM ai_local_jobs WHERE status='COMPLETED' AND capacityHeld=0 AND aiRunId IS NOT NULL) receipts,
      (SELECT COUNT(*) FROM ai_local_jobs WHERE status='FAILED' AND capacityHeld=0 AND errorCode IS NOT NULL) acknowledgedRetryFailures,
      (SELECT COUNT(*) FROM ai_local_jobs WHERE status IN('QUEUED','PROCESSING') OR capacityHeld=1) activeReceipts,
      (SELECT COUNT(*) FROM recruitment_results) hiringDecisions`,[round,slot]);
    expect(counts).toEqual({applications:3,bookings:3,screens:3,agents:9,aiRuns:30,receipts:30,acknowledgedRetryFailures:1,activeReceipts:0,hiringDecisions:0});expect(externalDeliveries).toBe(0);
    const [duplicates]=await db.query('SELECT COUNT(*) n FROM(SELECT applicationId FROM interview_bookings GROUP BY applicationId HAVING COUNT(*)>1)d');expect(duplicates.n).toBe(0);
    const [outbox]=await db.query("SELECT COUNT(*) n FROM mail_outbox WHERE status='pending' AND sealedPayload IS NOT NULL");expect(outbox.n).toBeGreaterThanOrEqual(3);
    writeFileSync(join(base,'workflow-result.json'),JSON.stringify({status:'MOCK VERIFIED',scope:'Actual HTTP/SQL/worker integration for CV screening and CV analyst/role matcher/interview coordinator with strict Mock AI; semantic quality, fairness and real inference remain unverified',database,scenarios:3,counts,externalDeliveries,configuredLevels:[1,20],workerConcurrency:1,inferenceConcurrency:1,reports:reports.length},null,2));
  },60000);
  it('rejects anonymous, unknown-capability and spent-token HTTP access without changing persisted domain outcomes',async()=>{
    const snapshot=async()=>db.query(`SELECT (SELECT COUNT(*) FROM cv_applications WHERE roundId=@0 AND status='booked') applications,
      (SELECT COUNT(*) FROM interview_bookings WHERE slotId=@1) bookings,(SELECT COUNT(*) FROM ai_runs) aiRuns,(SELECT COUNT(*) FROM ai_local_jobs) receipts`,[round,slot]);
    const before=await snapshot();
    const dispatch=async(route:string,init:RequestInit={})=>{const response=await fetch(origin+route,{...init,redirect:'error',signal:AbortSignal.timeout(5000)});await response.body?.cancel();return response.status;};
    expect(await dispatch('/api/v1/applications/me')).toBe(401);
    expect(await dispatch('/api/v1/applications/me',{headers:{Cookie:'vintern_candidate='+'z'.repeat(43)}})).toBe(401);
    expect(await dispatch('/api/v1/applications/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:cases[0].verificationToken})})).toBe(400);
    expect(await dispatch('/api/v1/applications/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:'x'.repeat(43),applicationId:cases[1].applicationId})})).toBe(400);
    expect(await snapshot()).toEqual(before);expect(externalDeliveries).toBe(0);
    const measured:Array<{queueWaitingMs:string;executionMs:string;completionMs:string}>=await db.query(`SELECT
      DATEDIFF_BIG(millisecond,verifiedAt,processingStartedAt) queueWaitingMs,
      DATEDIFF_BIG(millisecond,processingStartedAt,processingCompletedAt) executionMs,
      DATEDIFF_BIG(millisecond,verifiedAt,processingCompletedAt) completionMs FROM cv_applications WHERE roundId=@0 AND status='booked'`,[round]);
    expect(measured).toHaveLength(3);
    const distribution=(key:keyof typeof measured[number])=>{const values=measured.map(row=>Number(row[key])).sort((a,b)=>a-b);for(const value of values){expect(Number.isSafeInteger(value)).toBe(true);expect(value).toBeGreaterThanOrEqual(0);}const percentile=(p:number)=>values[Math.max(0,Math.ceil(values.length*p)-1)];return {samples:values.length,p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)};};
    const workflow=JSON.parse(readFileSync(join(base,'workflow-result.json'),'utf8')) as Record<string,unknown>;
    writeFileSync(join(base,'qualification.json'),JSON.stringify({...workflow,completionMeasurements:{scope:'Actual SQL lifecycle timestamps for three synthetic applications; tiny-sample functional qualification only',queueWaiting:distribution('queueWaitingMs'),execution:distribution('executionMs'),completion:distribution('completionMs')},security:{httpRequests:4,anonymous401:1,unknownCapability401:1,duplicateVerification400:1,unrecognizedPayload400:1,domainStateUnchanged:true}},null,2));
  },30000);
});
