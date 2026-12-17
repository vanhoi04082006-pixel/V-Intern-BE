import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request,Response } from 'express';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { MailTransport } from '../src/communications/mail-transport';
import { GithubClient } from '../src/github/github-client';
import { CommunicationsService } from '../src/communications/communications.service';
import { ApplicationsService } from '../src/applications/applications.service';
import { CvStorage } from '../src/applications/cv-storage';
import { processHttpMetrics } from '../src/common/http-metrics';

describe('bounded real multipart CV HTTP workload — isolated SQL and private storage',()=>{
  const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-cv-upload-'+Date.now()),cvStorage=join(base,'cv'),round=randomUUID(),actor=randomUUID(),nonce=randomBytes(32).toString('base64url');
  let app:INestApplication,db:DataSource,origin:string,database:string,pdf:Buffer;
  let externalDeliveries=0;
  const participants:Array<{email:string;fullName:string}>=[];
  const reports:Array<Record<string,unknown>>=[];
  const localRequire=createRequire(__filename);
  const profiler=localRequire('../scripts/cv-intake-profiler.cjs').createIntakeProfiler({maximumSamplesPerStage:100}) as {
    attach(target:object,key:string,stage:string):void;run<T>(work:()=>Promise<T>):Promise<T>;restore():void;
    snapshot():{scope:string;stages:Record<string,{count:number;totalMs:number;p50Ms:number|null;p95Ms:number|null}>};
  };
  let restoreApply:(()=>void)|undefined;
  beforeAll(async()=>{
    database=process.env.E2E_DB_NAME??'';
    if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
    Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:cvStorage,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004'});
    Object.assign(process.env,{OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
    mkdirSync(base,{recursive:true});
    db=new DataSource({...source.options,database,logging:false});await db.initialize();
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'CV workload owner','unused-synthetic-hash','active')",[actor,actor+'@fixture.invalid']);
    await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'CV HTTP workload','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
    const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(MailTransport).useValue({configured:()=>true,send:async()=>{externalDeliveries++;throw Error('Fixture forbids external delivery');}}).overrideProvider(GithubClient).useValue({call:async()=>{throw Error('Fixture forbids external GitHub requests');}}).compile();
    app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');
    app.use('/_qualification/ownership',(req:Request,res:Response)=>{
      if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}
      res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});
    });
    app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));processHttpMetrics.attachServer(app.getHttpServer());
    await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
    const applications=app.get(ApplicationsService),originalApply=applications.apply;
    const measuredApply:ApplicationsService['apply']=(dto,file)=>profiler.run(()=>originalApply.call(applications,dto,file));applications.apply=measuredApply;
    restoreApply=()=>{if(applications.apply!==measuredApply)throw Error('Qualification wrapper ownership changed');applications.apply=originalApply;};
    for(const [target,key,stage] of [[app.get(CvStorage),'extract','parser.extract'],[app.get(CvStorage),'save','storage.save'],[app.get(CvStorage),'remove','storage.remove'],[app.get(DataSource),'query','database.query'],[app.get(DataSource),'transaction','database.transaction'],[app.get(CommunicationsService),'enqueue','mail.enqueue']] as const)profiler.attach(target,key,stage);
    const PDFDocument=localRequire('pdfkit');
    pdf=await new Promise<Buffer>(accept=>{const doc=new PDFDocument(),parts:Buffer[]=[];doc.on('data',(part:Buffer)=>parts.push(part));doc.on('end',()=>accept(Buffer.concat(parts)));doc.text('SYNTHETIC CV HTTP LOAD FIXTURE. TypeScript SQL API Git and tests. No personal information.');doc.end();});
    for(let n=0;n<3;n++)participants.push({email:BigInt('0x'+randomUUID().replace(/-/g,'')).toString()+'@lachong.edu.vn',fullName:'Synthetic HTTP candidate '+n});
  },120000);
  afterAll(async()=>{try{restoreApply?.();profiler.restore();}finally{await app?.close();if(db?.isInitialized)await db.destroy();}});
  async function run(level:1|20,selected:typeof participants){
    const {runLoad}=localRequire('../scripts/http-load.cjs'),{cvUploadWorkload}=localRequire('../scripts/http-cv-upload-workload.cjs');
    const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:2},maxRequests:selected.length,maxHttpRequests:selected.length,budgetMs:15000,requestTimeoutMs:10000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,
      workloads:[cvUploadWorkload({syntheticOnly:true,roundId:round,pdfBytes:pdf,participants:selected})],measure:async()=>{
        const began=performance.now();
        const [counts]=await db.query("SELECT COUNT(*) total,SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) queued FROM cv_applications WHERE roundId=@0",[round]);
        return {source:'sql-server',database,queryId:'cv-intake-count',sqlLatencyMs:performance.now()-began,queued:Number(counts.queued??0),jobCompletionMs:null,queueWaitingMs:null};
      }});
    reports.push(report);writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Real bounded HTTP multipart intake only; targetVUs differs from actual scenario/request count. No AI inference, verification or job completion claim.',syntheticOnly:true,externalDeliveries,report},null,2));
    return report;
  }
  it('uploads one real PDF through the bounded connector and verifies its SQL/file/outbox identity',async()=>{
    const report=await run(1,participants.slice(0,1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(1);expect(report.scenarioErrors).toBe(0);
    const [row]=await db.query('SELECT id,status,fileId,fileSha256,segmentsJson FROM cv_applications WHERE roundId=@0 AND email=@1',[round,participants[0].email]);
    expect(row.status).toBe('unverified');expect(row.segmentsJson).toContain('SYNTHETIC CV HTTP LOAD FIXTURE');
    expect(createHash('sha256').update(readFileSync(join(cvStorage,row.fileId.toLowerCase()))).digest('hex')).toBe(row.fileSha256);
    const [outbox]=await db.query("SELECT COUNT(*) n FROM mail_outbox WHERE eventKey=@0 AND status='pending' AND sealedPayload IS NOT NULL",['cv.verify:'+row.id.toLowerCase()+':1']);expect(outbox.n).toBe(1);
  },30000);
  it('steps up the20-VU profile while bounding actual work to two distinct intake scenarios and two concurrent requests',async()=>{
    const report=await run(20,participants.slice(1));expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(2);expect(report.scenarioErrors).toBe(0);
    const rows:Array<{email:string;fileId:string;fileSha256:string;status:string}>=await db.query('SELECT email,fileId,fileSha256,status FROM cv_applications WHERE roundId=@0',[round]);
    expect(rows).toHaveLength(3);expect(new Set(rows.map(row=>row.email)).size).toBe(3);expect(new Set(rows.map(row=>row.fileId)).size).toBe(3);
    for(const row of rows){expect(row.status).toBe('unverified');expect(createHash('sha256').update(readFileSync(join(cvStorage,row.fileId.toLowerCase()))).digest('hex')).toBe(row.fileSha256);}
    const [mail]=await db.query("SELECT COUNT(*) n FROM mail_outbox WHERE eventKey LIKE 'cv.verify:%' AND status='pending' AND sealedPayload IS NOT NULL");expect(mail.n).toBe(3);
    expect(externalDeliveries).toBe(0);
    const [ai]=await db.query('SELECT (SELECT COUNT(*) FROM ai_runs) runs,(SELECT COUNT(*) FROM ai_local_jobs) jobs');expect(ai).toEqual({runs:0,jobs:0});
    const stageProfile=profiler.snapshot();for(const stage of ['intake.total','parser.extract','storage.save','database.transaction','mail.enqueue'])expect(stageProfile.stages[stage].count).toBe(3);
    writeFileSync(join(base,'qualification.json'),JSON.stringify({status:'VERIFIED',scope:'Three bounded real HTTP CV intake scenarios; not20 concurrent people, AI workflow or capacity acceptance',database,pdfBytes:pdf.length,scenarios:3,httpRequests:3,externalDeliveries,aiCalls:0,sqlRows:rows.length,distinctFileIds:new Set(rows.map(row=>row.fileId)).size,reports:reports.length,stageProfile},null,2));
  },30000);
});
