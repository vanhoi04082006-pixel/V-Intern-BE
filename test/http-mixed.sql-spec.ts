import { randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { hash } from 'bcryptjs';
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
import { NotificationsService } from '../src/notifications/notifications.service';
import { processHttpMetrics } from '../src/common/http-metrics';

describe('actual mixed HTTP authentication/dashboard/notifications with shared SQL and dispatcher guards',()=>{
 const root=resolve(__dirname,'../..'),base=join(root,'.runtime/http-mixed-'+Date.now()),nonce=randomBytes(32).toString('base64url'),localRequire=createRequire(__filename);
 const groups=Array.from({length:2},()=>({authId:randomUUID(),adminId:randomUUID(),notifyId:randomUUID(),password:'Synthetic-Mixed-Password-123!'}));
 let app:INestApplication,db:DataSource,database:string,origin:string,externalCalls=0;
 let sessions:Array<{auth:{userId:string;email:string;password:string};dashboard:{userId:string;accessToken:string};notification:{userId:string;notificationId:string;accessToken:string}}>;
 async function start(){
  const module=await Test.createTestingModule({imports:[AppModule]})
   .overrideProvider(MailTransport).useValue({configured:()=>false,send:async()=>{externalCalls++;throw Error('Mixed fixture forbids email delivery');}})
   .overrideProvider(GithubClient).useValue({call:async()=>{externalCalls++;throw Error('Mixed fixture forbids external GitHub requests');}}).compile();
  app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.use('/_qualification/ownership',(req:Request,res:Response)=>{if(req.headers['x-qualification-nonce']!==nonce){res.sendStatus(403);return;}res.json({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock'});});app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));processHttpMetrics.attachServer(app.getHttpServer());await app.listen(0,'127.0.0.1');origin='http://127.0.0.1:'+app.getHttpServer().address().port;
 }
 beforeAll(async()=>{
  database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');mkdirSync(base,{recursive:true});
  Object.assign(process.env,{NODE_ENV:'test',DB_NAME:database,AI_PROVIDER:'mock',AI_LOCAL_ONLY:'true',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_MOCK_SCENARIO:'normal',AI_MOCK_FAILURES_BEFORE_SUCCESS:'0',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root,CV_STORAGE_DIR:join(base,'cv'),OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  for(const group of groups)for(const id of [group.authId,group.adminId,group.notifyId]){await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic HTTP mixed user',@2,'active')",[id,id+'@fixture.invalid',id===group.authId?await hash(group.password,10):'unused-synthetic-hash']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,id===group.adminId?'admin':'intern']);}
  await start();sessions=[];
  for(const group of groups){expect(await app.get(NotificationsService).notifyUsers([group.notifyId,group.notifyId.toUpperCase()],{type:'system',title:'Synthetic mixed notification',body:'Synthetic non-personal fixture message'})).toEqual({sent:1,skipped:0});const [notification]=await db.query('SELECT id FROM notifications WHERE userId=@0',[group.notifyId]);sessions.push({auth:{userId:group.authId,email:group.authId+'@fixture.invalid',password:group.password},dashboard:{userId:group.adminId,accessToken:app.get(JwtService).sign({sub:group.adminId,av:0})},notification:{userId:group.notifyId,notificationId:notification.id,accessToken:app.get(JwtService).sign({sub:group.notifyId,av:0})}});}
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
 async function run(level:1|20,n:number){
  const {runLoad}=localRequire('../scripts/http-load.cjs'),{mixedWorkload}=localRequire('../scripts/http-mixed-workload.cjs'),{authenticationWorkload}=localRequire('../scripts/http-auth-workload.cjs'),{dashboardWorkload}=localRequire('../scripts/http-dashboard-workload.cjs'),{notificationWorkload}=localRequire('../scripts/http-notification-workload.cjs');
  const [expected]=await db.query(`SELECT (SELECT COUNT(*) FROM users WHERE status<>'deleted') userCount,
   (SELECT COUNT(DISTINCT ur.userId) FROM user_roles ur JOIN roles r ON r.id=ur.roleId JOIN users u ON u.id=ur.userId WHERE r.code='instructor' AND u.status<>'deleted') instructorCount,
   (SELECT COUNT(DISTINCT ur.userId) FROM user_roles ur JOIN roles r ON r.id=ur.roleId JOIN users u ON u.id=ur.userId WHERE r.code='intern' AND u.status<>'deleted') internCount,
   (SELECT COUNT(*) FROM internship_sessions WHERE status='active') activeSessions,(SELECT COUNT(*) FROM ai_runs WHERE createdAt>=CONVERT(date,SYSUTCDATETIME())) aiRunsToday`);
  const counts:Record<string,number>={},children=[authenticationWorkload([sessions[n].auth]),dashboardWorkload([sessions[n].dashboard],expected),notificationWorkload([sessions[n].notification])];
  const observed=children.map(child=>({name:child.name,run:async(context:unknown)=>{await child.run(context);counts[child.name]=(counts[child.name]??0)+1;}}));
  const report=await runLoad({origin,nonce,root,profile:{virtualUsers:level,maxInFlightHttpRequests:level===1?1:2,targetRps:10},maxRequests:3,maxHttpRequests:8,budgetMs:15000,requestTimeoutMs:5000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[mixedWorkload(observed)],measure:async()=>{const began=performance.now();await db.query('SELECT COUNT(*) n FROM refresh_tokens');return {source:'sql-server',database,queryId:'http-mixed-session-store',sqlLatencyMs:performance.now()-began};}});
  writeFileSync(join(base,'level-'+level+'.json'),JSON.stringify({scope:'Actual three-domain mixed HTTP correctness: authentication/Admin dashboard/notifications on the same Backend and SQL. Other six domain connectors not executed in this mixed fixture; no capacity/long-soak claim.',report,completedDomainScenarios:counts,externalCalls},null,2));expect(counts).toEqual({'registration-authentication':1,dashboard:1,'realtime-notifications':1});return report;
 }
 it('runs three real domain scenarios sequentially at profile1 with exact request accounting and SQL references',async()=>{
  const report=await run(1,0);expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(8);expect(report.completedScenarios).toBe(3);expect(report.scenarioErrors).toBe(0);expect(report.peakActiveHttpRequests).toBe(1);
 },30000);
 it('uses fresh private domain pools under the profile20 shared concurrent dispatcher without duplicate logins or notification reads',async()=>{
  const report=await run(20,1);expect(report.status).toBe('VERIFIED');expect(report.requests).toBe(8);expect(report.completedScenarios).toBe(3);expect(report.scenarioErrors).toBe(0);expect(report.peakActiveHttpRequests).toBeLessThanOrEqual(2);
  for(const group of groups){const [tokens]=await db.query('SELECT COUNT(*) total,COUNT(DISTINCT familyId) families FROM refresh_tokens WHERE userId=@0',[group.authId]);expect(tokens).toEqual({total:1,families:1});const [audit]=await db.query("SELECT COUNT(*) total FROM audit_logs WHERE actorId=@0 AND action='auth.login'",[group.authId]);expect(audit.total).toBe(1);const [notification]=await db.query('SELECT COUNT(*) n FROM notifications WHERE userId=@0 AND readAt IS NOT NULL',[group.notifyId]);expect(notification.n).toBe(1);}
  const [ai]=await db.query('SELECT (SELECT COUNT(*) FROM ai_runs) runs,(SELECT COUNT(*) FROM ai_local_jobs) receipts');expect(ai).toEqual({runs:0,receipts:0});expect(externalCalls).toBe(0);
 },30000);
 it('keeps mixed SQL state after restart and preserves authorization and disabled public registration',async()=>{
  const snapshot=async()=>db.query('SELECT (SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM refresh_tokens) tokens,(SELECT COUNT(*) FROM notifications WHERE readAt IS NOT NULL) readNotifications');const before=await snapshot();await app.close();await start();
  const dispatch=async(route:string,token?:string,body?:Record<string,unknown>)=>{const response=await fetch(origin+'/api/v1'+route,{method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(5000)});const json:unknown=await response.json();return {status:response.status,json};};
  expect((await dispatch('/dashboard/admin')).status).toBe(401);expect((await dispatch('/dashboard/admin',sessions[0].notification.accessToken)).status).toBe(403);
  expect((await dispatch('/notifications/unread-count',sessions[0].notification.accessToken)).json).toEqual({count:0});expect((await dispatch('/notifications/unread-count',sessions[1].notification.accessToken)).json).toEqual({count:0});
  expect((await dispatch('/auth/register',undefined,{email:randomUUID()+'@fixture.invalid',password:'Disabled-Synthetic-Registration-123!'})).status).toBe(404);expect(await snapshot()).toEqual(before);expect(externalCalls).toBe(0);
  writeFileSync(join(base,'qualification.json'),JSON.stringify({status:'VERIFIED',scope:'Actual mixed authentication/Admin dashboard/notification HTTP and SQL persistence across two bounded phases. Three of nine domain types executed, not complete AI-heavy mixed/capacity/fault/soak acceptance.',database,configuredLevels:[1,20],scenarios:6,httpRequests:16,completedDomainScenarios:{'registration-authentication':2,dashboard:2,'realtime-notifications':2},loginFamilies:2,loginAudits:2,readNotifications:2,modelCalls:0,externalCalls,restartReadback:true,anonymous401:true,internDashboard403:true,publicRegistration404:true},null,2));
 },30000);
});
