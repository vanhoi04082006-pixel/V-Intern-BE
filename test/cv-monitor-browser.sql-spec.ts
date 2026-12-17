import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { hash } from 'bcryptjs';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { OperationalAlertsService } from '../src/operations/operational-alerts.service';
import { operationsAlerts } from '../src/common/operations-alerts';
import { RepositoryAccessQueue } from '../src/github/repository-access.queue';
import { accessFixture } from './support/repository-access-fixture';
import { GithubApiError,GithubClient } from '../src/github/github-client';
import { sealToken } from '../src/github/github-security';
import { DomainWorkerOperations } from '../src/operations/domain-worker-operations.service';
import { AiGenerationService } from '../src/ai-generation/ai-generation.service';
import { claimPlanningJob,startPlanningAttempt,finishPlanningAttempt } from '../src/ai-generation/planning-job-state';
import { processHttpMetrics } from '../src/common/http-metrics';
import { Project } from '../src/projects/entities/project.entity';
import { Assignment } from '../src/assignments/entities/assignment.entity';
import { Task } from '../src/tasks/entities/task.entity';
import { GithubEvidenceService } from '../src/github/github-evidence.service';
import { InternshipSession } from '../src/sessions/entities/internship-session.entity';
import { qualifyMeetingBrowser, startMeetingSpeechFixture } from './support/meeting-browser-fixture';

/** Narrow response contract used by waitForResponse predicates; no runtime dependency on FE packages. */
type BrowserHttpResponse = { url(): string; status(): number; request(): { method(): string } };

describe('Final-build CV Monitor actual browser interactions with real SQL',()=>{
 let db:DataSource,app:INestApplication;
 let speechFixture:Awaited<ReturnType<typeof startMeetingSpeechFixture>>;
 const creationKey=Buffer.alloc(32,31).toString('base64'),githubCalls:Array<{path:string;method:string}>=[];
 const githubFixture={call:async(path:string,_token:string,method='GET')=>{githubCalls.push({path,method});if(method!=='GET')throw Error('Browser fixture forbids external mutation');throw new GithubApiError(404);}};
 const root=resolve(process.env.PROJECT_STORAGE_ROOT??resolve(__dirname,'../..')),evidence=join(root,'.runtime','cv-monitor-20261204','browser-'+Date.now());
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';
  if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  Object.assign(process.env,{NODE_ENV:'test',AI_PROVIDER:'mock',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  process.env.NETWORK_METRICS_PROVIDER='windows-ip-statistics';
  mkdirSync(evidence,{recursive:true});
  process.env.GITHUB_TOKEN_ENCRYPTION_KEY=creationKey;
  db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  speechFixture=await startMeetingSpeechFixture();
  const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(GithubClient).useValue(githubFixture).compile();app=module.createNestApplication({logger:false});
  app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));app.enableCors({origin:'http://127.0.0.1:3004',credentials:true,exposedHeaders:['X-Speech-Job-Id','X-Speech-Prompt-Hash','X-Speech-Generation','X-Speech-Room-Version','Content-Encoding']});
  processHttpMetrics.attachServer(app.getHttpServer());
  await app.listen(3005,'127.0.0.1');
  await app.get(DomainWorkers).heartbeat();
  const alerts=app.get(OperationalAlertsService),alertLease=await alerts.acquire('browser-health-fixture',randomUUID());
  if(!alertLease)throw Error('Owned browser alert fixture lease unavailable');
  const alertClock=Date.now()-10000;
  for(let index=0;index<60;index++)await alerts.persist(alertLease,operationsAlerts({ramFreeBytes:index%2?2147483648:1,disk:{status:'available',availableBytes:3221225472},sqlPool:{status:'available',pendingAcquires:0},http:{completedRequests:100,serverErrors:0},enabled:true,runtime:'online'},new Date(alertClock+index*100).toISOString()));
 },120000);
 afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();await speechFixture?.close();});
 it('uses the final build to search/page/read SQL history/retry/cancel/refresh in light and dark responsive views and records video',async()=>{
  const buildId=readFileSync(join(root,'V-INTERN FE','.next-qualification','BUILD_ID'),'utf8').trim();
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright'));
  const id=randomUUID(),round=randomUUID(),actor=randomUUID(),email=actor+'@fixture.invalid',password='Browser-Qualification-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Browser qualification admin',@2,'active')",[actor,email,await hash(password,10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'Browser CV qualification','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
  for(let n=0;n<31;n++)await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verifiedAt,lastCode) VALUES(@0,@1,@2,@3,'cv-consent-v1',SYSUTCDATETIME(),'failed',SYSUTCDATETIME(),'AI_PROVIDER_TIMEOUT')",[n===0?id:randomUUID(),round,'cv-'+n+'@fixture.invalid',n===0?'CV browser fixture':'CV pagination fixture '+n]);
  const [rubric]=await db.query('INSERT INTO cv_screening_rubrics(roundId,authorId,rubric) OUTPUT inserted.version VALUES(@0,@1,@2)',[round,actor,JSON.stringify({threshold:60,criteria:{},examples:'Synthetic browser review cue'})]);
  await db.query('INSERT INTO cv_screening_reports(applicationId,revision,rubricVersion,aiRunId,score,report) SELECT id,revision,@1,@2,59,N\'{}\' FROM cv_applications WHERE id=@0',[id,rubric.version,randomUUID()]);
  const evaluationUser=randomUUID(),evaluationProfile=randomUUID(),evaluationSession=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Interview journal browser fixture','unused-no-login','active')",[evaluationUser,evaluationUser+'@fixture.invalid']);
  await db.query("INSERT INTO recruitment_profiles(id,userId,selectedRole,status,attemptCount) VALUES(@0,@1,'frontend','evaluation_pending',2)",[evaluationProfile,evaluationUser]);
  await db.query("INSERT INTO interview_sessions(id,userId,profileId,roleCode,status,attemptNumber,questionCount,evaluationStartedAt) VALUES(@0,@1,@2,'frontend','evaluation_failed',2,8,SYSUTCDATETIME())",[evaluationSession,evaluationUser,evaluationProfile]);
  await db.query(`INSERT INTO interview_evaluation_attempts(id,sessionId,attemptNumber,generation,status,startedAt,deadlineAt,completedAt,errorCode)
    SELECT NEWID(),@0,CONVERT(int,[value]),DATEADD(second,CONVERT(int,[value]),'2026-01-01'),'failed',
    DATEADD(second,CONVERT(int,[value]),'2026-01-01'),DATEADD(minute,11,DATEADD(second,CONVERT(int,[value]),'2026-01-01')),SYSUTCDATETIME(),'AI_PROVIDER_TIMEOUT'
    FROM OPENJSON(@1)`,[evaluationSession,JSON.stringify(Array.from({length:55},(_,index)=>index+1))]);
  const backupSource=randomUUID(),backupIds=Array.from({length:63},()=>randomUUID());
  await db.query(`INSERT INTO backup_health_observations(id,eventKey,sourceId,sourceLabel,configurationHash,manifestHash,observedAt,health,integrity,maxAgeMs,alertsJson)
   SELECT CONVERT(uniqueidentifier,[value]),LOWER(CONVERT(char(64),HASHBYTES('SHA2_256',[value]),2)),@0,N'Backup browser fixture',@1,@2,
   DATEADD(second,CONVERT(int,[key]),'2026-01-01'),'failed','FAILED',86400000,N'[{"code":"BACKUP_INTEGRITY_FAILED","severity":"error"}]' FROM OPENJSON(@3)`,[backupSource,'a'.repeat(64),'b'.repeat(64),JSON.stringify(backupIds)]);
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir:evidence,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[],requests:Array<{path:string;status:number}>=[],backupRequests:Array<{path:string;status:number}>=[];
  await context.route('**/*',(route:{request:()=>{url:()=>string};continue:()=>Promise<void>;abort:()=>Promise<void>})=>{
   const url=new URL(route.request().url());return ['http://127.0.0.1:3004','http://127.0.0.1:3005'].includes(url.origin)?route.continue():route.abort();
  });
  page.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push('console: '+message.text());});
  page.on('pageerror',(error:Error)=>errors.push(error.message));
  page.on('response',(response:{url:()=>string;status:()=>number})=>{if(response.url().includes('/admin/cv-processing'))requests.push({path:new URL(response.url()).pathname,status:response.status()});});
  page.on('response',(response:{url:()=>string;status:()=>number})=>{if(response.url().includes('/admin/backup-operations')){const url=new URL(response.url());backupRequests.push({path:url.pathname+url.search,status:response.status()});}});
  try{
   page.setDefaultTimeout(20000);
   await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();
   await page.waitForURL(/\/admin/);await page.goto('http://127.0.0.1:3004/admin/ai');
   const monitor=page.getByRole('region',{name:'CV Processing Monitor'});
   await monitor.getByText('31 CV khớp bộ lọc',{exact:false}).waitFor();
   const tcp=page.getByText('TCP đang mở (tiến trình API)',{exact:true}).locator('..').locator('dd');
   await tcp.filter({hasText:/^\d+$/}).waitFor();
   expect(Number(await tcp.textContent())).toBeGreaterThanOrEqual(1);
   const network=page.getByText('Network API host: nhận / gửi tích lũy',{exact:true}).locator('..');
   await network.locator('dd').filter({hasText:/^\d+\.\d \/ \d+\.\d MiB$/}).waitFor();
   await network.screenshot({path:join(evidence,'network-counters.png')});
   const alerts=page.getByRole('region',{name:'Cảnh báo vận hành',exact:true});
   await alerts.getByText(/Chính sách local-operations-v1/).waitFor();
   expect(await alerts.getByText(/cảnh báo đang bật/).count()).toBe(1);
   expect(await alerts.getByText(/lịch sử SQL nằm trong phần/).count()).toBe(1);
   const operationalHistory=page.getByRole('region',{name:'Lịch sử cảnh báo vận hành'});
   await operationalHistory.getByText('64 sự kiện theo bộ lọc',{exact:false}).waitFor();
   await operationalHistory.getByLabel('Nguồn collector').fill('browser-health-fixture');
   await operationalHistory.getByRole('button',{name:'Lọc lịch sử cảnh báo',exact:true}).click();
   const nextAlertPage=page.waitForResponse((response:BrowserHttpResponse)=>{const url=new URL(response.url());return url.pathname.endsWith('/admin/operational-alerts/history')&&url.searchParams.get('page')==='2'&&url.searchParams.get('sourceId')==='browser-health-fixture';});
   await operationalHistory.getByRole('button',{name:'Cảnh báo trang sau',exact:true}).click();
   const alertPage=await nextAlertPage;expect(alertPage.status()).toBe(200);expect(await alertPage.json()).toMatchObject({total:64,page:2,pageSize:25});
   await operationalHistory.getByText('Trang 2',{exact:true}).waitFor();expect(await operationalHistory.getByRole('row').count()).toBe(26);
   const alertAcknowledgement=page.waitForResponse((response:BrowserHttpResponse)=>new URL(response.url()).pathname.endsWith('/admin/operational-alerts/acknowledge')&&response.request().method()==='POST');
   await operationalHistory.getByRole('button',{name:'Ghi nhận đang điều tra',exact:true}).first().click();
   const acknowledged=await alertAcknowledgement;expect(acknowledged.status()).toBe(201);const acknowledgedBody=await acknowledged.json();expect(acknowledgedBody).toMatchObject({reason:'investigating',changesState:false});
   const [alertAudit]=await db.query("SELECT COUNT(*) total FROM audit_logs WHERE action='operational.alert.acknowledge' AND targetId=@0",[acknowledgedBody.eventId]);expect(alertAudit.total).toBe(1);
   const [recordedAlert]=await db.query('SELECT state FROM operational_alert_events WHERE id=@0',[acknowledgedBody.eventId]);expect(recordedAlert.state).toBe('firing');
   await operationalHistory.getByText(/Đã ghi nhận đang điều tra/).waitFor();
   await operationalHistory.screenshot({path:join(evidence,'operational-alert-history.png')});
   await page.reload();await operationalHistory.getByText('64 sự kiện theo bộ lọc',{exact:false}).waitFor();
   await operationalHistory.getByLabel('Xác nhận xử lý').selectOption('true');await operationalHistory.getByRole('button',{name:'Lọc lịch sử cảnh báo',exact:true}).click();
   await operationalHistory.getByText('1 sự kiện theo bộ lọc',{exact:false}).waitFor();expect(await operationalHistory.getByRole('cell',{name:'1 xác nhận',exact:true}).count()).toBe(1);
   writeFileSync(join(evidence,'operational-alert-history-result.json'),JSON.stringify({scope:'Actual final UI against isolated SQL synthetic health-event fixtures; not actual host metric acceptance or outbound delivery',total:64,pageSize:25,visitedPage:2,acknowledgement:acknowledgedBody,auditRows:alertAudit.total,recordedState:recordedAlert.state,refreshPersistence:true}));
   await alerts.screenshot({path:join(evidence,'operational-alerts.png')});
   await page.getByText(/tài khoản có request xác thực hoàn tất/).waitFor();
   await monitor.getByRole('button',{name:'Trang CV tiếp'}).click();await monitor.getByText('Trang 2/2',{exact:false}).waitFor();
   await monitor.getByLabel('Tìm CV / tên / email').fill(id);await monitor.getByRole('button',{name:'Lọc CV',exact:true}).click();
   const openCvDetail=async()=>{
    const opened=context.waitForEvent('page');
    await monitor.getByRole('link',{name:'Chi tiết CV '+id.toUpperCase()+' (tab mới)'}).click();
    const detailPage=await opened;
    detailPage.on('pageerror',(error:Error)=>errors.push(error.message));
    detailPage.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push('console: '+message.text());});
    detailPage.on('response',(response:BrowserHttpResponse)=>{
     const path=new URL(response.url()).pathname;
     if(path.includes('/admin/cv-processing'))requests.push({path,status:response.status()});
    });
    await detailPage.getByRole('heading',{name:'Chi tiết xử lý CV',exact:true}).waitFor();
    expect(detailPage.url()).toContain('/#/admin/ai-config/'+id.toUpperCase());
    return detailPage;
   };
   const cvPage=await openCvDetail();
   const cvDetail=cvPage.getByRole('region',{name:'Chi tiết xử lý CV '+id.toUpperCase()});
   await cvPage.getByRole('region',{name:'CV cần người có chuyên môn xem xét'}).getByText('Điểm CV: 59',{exact:false}).waitFor();
   await cvDetail.getByRole('button',{name:'Yêu cầu xử lý lại CV'}).waitFor();
   await db.query("UPDATE cv_applications SET lastCode='APPLICATION_SQL_TRANSIENT' WHERE id=@0",[id]);
   // A real SQL metadata change must appear without a user refresh, within the 10-second poll interval.
   await cvDetail.getByText('APPLICATION_SQL_TRANSIENT',{exact:false}).first().waitFor({timeout:15000});
   await cvDetail.getByRole('button',{name:'Yêu cầu xử lý lại CV'}).click();await cvDetail.getByRole('button',{name:'Xác nhận xử lý lại',exact:true}).click();
   await cvDetail.getByRole('button',{name:'Yêu cầu hủy xử lý CV'}).waitFor();
   await cvDetail.getByLabel('Độ ưu tiên xử lý CV mới').fill('4');await cvDetail.getByRole('button',{name:'Yêu cầu đổi ưu tiên CV',exact:true}).click();await cvDetail.getByRole('button',{name:'Xác nhận ưu tiên CV',exact:true}).click();
   await cvDetail.getByText('Revision CV: 1 · Độ ưu tiên: 4.',{exact:false}).waitFor();
   const [priority]=await db.query('SELECT processingPriority,status FROM cv_applications WHERE id=@0',[id]);expect(priority).toEqual({processingPriority:4,status:'queued'});
   const [priorityAudit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='cv.processing.priority'",[id]);expect(priorityAudit.n).toBe(1);
   // Playwright waits for the action to become enabled after the SQL detail refresh.
   await cvDetail.getByRole('button',{name:'Yêu cầu hủy xử lý CV'}).click();await cvDetail.getByRole('button',{name:'Xác nhận hủy CV',exact:true}).click();
   await cvDetail.getByText('Trạng thái hiện tại không cho phép retry/cancel',{exact:false}).waitFor();
   const [saved]=await db.query('SELECT status FROM cv_applications WHERE id=@0',[id]);expect(saved.status).toBe('cancelled');
   const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action IN('cv.processing.retry','cv.processing.cancel')",[id]);expect(audit.n).toBe(2);
   await cvPage.close();
   const backups=page.getByRole('region',{name:'Giám sát backup'});
   await backups.getByLabel('Tìm nguồn / ID quan sát').fill('Backup browser fixture');await backups.getByRole('button',{name:'Lọc lịch sử backup',exact:true}).click();
   await backups.getByText('63 quan sát theo bộ lọc.',{exact:false}).waitFor();
   await backups.getByRole('button',{name:'Backup trang sau',exact:true}).click();await backups.getByText('Trang 2 / 3',{exact:true}).waitFor();
   await backups.getByRole('button',{name:'Backup trang sau',exact:true}).click();await backups.getByText('Trang 3 / 3',{exact:true}).waitFor();
   expect(await backups.locator('tbody tr').count()).toBe(13);
   await backups.getByRole('button',{name:'Đánh dấu đang điều tra',exact:true}).first().click();await backups.getByText('Đã ghi nhận đang điều tra. Kết quả kiểm tra backup được giữ nguyên.',{exact:true}).waitFor();
   const [backupAudit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE actorId=@0 AND action='backup.health.acknowledge'",[actor]);expect(backupAudit.n).toBe(1);
   const [backupState]=await db.query("SELECT COUNT(*) n FROM backup_health_observations WHERE sourceId=@0 AND health='failed'",[backupSource]);expect(backupState.n).toBe(63);
   await backups.scrollIntoViewIfNeeded();await page.screenshot({path:join(evidence,'backup-desktop-light.png'),animations:'disabled'});
   await page.reload();const refreshedBackups=page.getByRole('region',{name:'Giám sát backup'});await refreshedBackups.getByText('63 quan sát theo bộ lọc.',{exact:false}).waitFor();
   await refreshedBackups.getByLabel('Tìm nguồn / ID quan sát').fill(backupIds[12]);await refreshedBackups.getByRole('button',{name:'Lọc lịch sử backup',exact:true}).click();
   await refreshedBackups.getByText('1 xác nhận xử lý',{exact:true}).waitFor();
   writeFileSync(join(evidence,'backup-health-result.json'),JSON.stringify({status:'VERIFIED',buildId,total:63,thirdPageRows:13,auditCount:backupAudit.n,failedAfterAcknowledgement:backupState.n,refreshPersisted:true,requests:backupRequests,scope:'Actual final-build Admin backup history/filter/paging/acknowledgement/refresh with isolated SQL; synthetic observations, no backup deletion or external delivery'},null,2));
   const openEvaluation=async()=>{
    await page.getByLabel('Nguồn job nghiệp vụ',{exact:true}).selectOption('interview_evaluation');
    await page.getByLabel('Job / hồ sơ / user ID',{exact:true}).fill(evaluationSession);
    await page.getByRole('button',{name:'Lọc job nghiệp vụ',exact:true}).click();
    await page.getByRole('button',{name:new RegExp('^Lịch sử chấm phỏng vấn '+evaluationSession+'$','i')}).click();
    const detail=page.getByRole('region',{name:'Lịch sử chấm phỏng vấn',exact:true});
    await detail.getByText('Chấm chưa hoàn tất',{exact:true}).waitFor();return detail;
   };
   const evaluationDetail=await openEvaluation();await evaluationDetail.getByText('55 bản ghi',{exact:false}).waitFor();
   await evaluationDetail.getByRole('button',{name:'Lịch sử chấm tiếp',exact:true}).click();await evaluationDetail.getByText('Trang 2',{exact:false}).waitFor();
   const evaluationThirdPage=page.waitForResponse((response:BrowserHttpResponse)=>{const url=new URL(response.url());return url.pathname.toLowerCase().endsWith('/admin/interview-evaluation-jobs/'+evaluationSession.toLowerCase())&&url.searchParams.get('page')==='3';});
   await evaluationDetail.getByRole('button',{name:'Lịch sử chấm tiếp',exact:true}).click();await evaluationDetail.getByText('Trang 3',{exact:false}).waitFor();
   const evaluationPage=await evaluationThirdPage;expect(evaluationPage.status()).toBe(200);const evaluationBody=await evaluationPage.json();
   expect(evaluationBody.history).toMatchObject({total:55,page:3,pageSize:25});expect(evaluationBody.history.items).toHaveLength(5);
   expect(await evaluationDetail.getByText('Model quan sát cuối',{exact:true}).locator('..').textContent()).toContain('Chưa ghi nhận');
   await evaluationDetail.scrollIntoViewIfNeeded();await evaluationDetail.screenshot({path:join(evidence,'evaluation-history-desktop-light.png'),animations:'disabled'});
   await monitor.scrollIntoViewIfNeeded();
   await page.screenshot({path:join(evidence,'desktop-light.png'),animations:'disabled'});
   await page.getByRole('radio',{name:'Tối — theme bảng đen'}).first().click();await page.screenshot({path:join(evidence,'desktop-dark.png'),animations:'disabled'});
   await evaluationDetail.scrollIntoViewIfNeeded();await evaluationDetail.screenshot({path:join(evidence,'evaluation-history-desktop-dark.png'),animations:'disabled'});
   await refreshedBackups.scrollIntoViewIfNeeded();await page.screenshot({path:join(evidence,'backup-desktop-dark.png'),animations:'disabled'});
   await page.reload();await page.getByRole('region',{name:'CV Processing Monitor'}).waitFor();
   await page.getByLabel('Tìm CV / tên / email').fill(id);await page.getByRole('button',{name:'Lọc CV',exact:true}).click();
   const mobileCv=await openCvDetail();
   await mobileCv.setViewportSize({width:390,height:844});
   await mobileCv.getByText('Trạng thái hiện tại không cho phép retry/cancel',{exact:false}).waitFor();
   await mobileCv.getByRole('region',{name:'Chi tiết xử lý CV '+id.toUpperCase()}).scrollIntoViewIfNeeded();
   await mobileCv.screenshot({path:join(evidence,'mobile-dark.png'),animations:'disabled'});
   await mobileCv.close();
   await page.setViewportSize({width:390,height:844});
   const mobileBackups=page.getByRole('region',{name:'Giám sát backup'}),backupScroll=mobileBackups.getByRole('region',{name:'Bảng lịch sử backup cuộn ngang'});
   await backupScroll.locator('tbody tr').first().scrollIntoViewIfNeeded();
   const backupGeometry=await backupScroll.evaluate((element:{clientWidth:number;scrollWidth:number})=>({clientWidth:element.clientWidth,scrollWidth:element.scrollWidth})) as {clientWidth:number;scrollWidth:number};
   expect(backupGeometry.clientWidth).toBeLessThan(backupGeometry.scrollWidth);
   await page.screenshot({path:join(evidence,'backup-mobile-dark.png'),animations:'disabled'});
   const backupScrollLeft=await backupScroll.evaluate((element:{scrollLeft:number;scrollWidth:number;clientWidth:number})=>{element.scrollLeft=element.scrollWidth-element.clientWidth;return element.scrollLeft;}) as number;
   expect(backupScrollLeft).toBeGreaterThan(0);await page.screenshot({path:join(evidence,'backup-mobile-dark-scrolled.png'),animations:'disabled'});
   writeFileSync(join(evidence,'backup-mobile-result.json'),JSON.stringify({status:'VERIFIED',buildId,viewport:390,geometry:backupGeometry,horizontalScrollLeft:backupScrollLeft,scope:'Actual mobile horizontal table navigation; desktop filtering/paging/acknowledgement/refresh in backup-health-result.json'},null,2));
   const evaluationMobile=await openEvaluation();await evaluationMobile.scrollIntoViewIfNeeded();await evaluationMobile.screenshot({path:join(evidence,'evaluation-history-mobile-dark.png'),animations:'disabled'});
   const [evaluationCount]=await db.query('SELECT COUNT(*) total FROM interview_evaluation_attempts WHERE sessionId=@0',[evaluationSession]);expect(evaluationCount.total).toBe(55);
   writeFileSync(join(evidence,'evaluation-history-result.json'),JSON.stringify({status:'VERIFIED',buildId,scope:'Actual UI/HTTP/SQL journal paging and refresh on synthetic attempts; no model inference or scoring quality claim',total:55,thirdPageRows:evaluationBody.history.items.length,refreshPersisted:true,unknownModelPreserved:true,lightDark:true,mobileWidth:390},null,2));
   expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')).toBe(true);
   expect(errors).toEqual([]);expect(requests.some(r=>r.path.endsWith('/retry')&&r.status===201)).toBe(true);expect(requests.some(r=>r.path.endsWith('/cancel')&&r.status===201)).toBe(true);
   writeFileSync(join(evidence,'result.json'),JSON.stringify({status:'VERIFIED',scope:'Actual Admin CV UI interactions including revision-fenced priority; synthetic accounts in real isolated SQL; no model inference',buildId,requests,pageErrors:errors,sqlStatus:saved.status,auditCount:audit.n,priority:priority.processingPriority,priorityAuditCount:priorityAudit.n},null,2));
  }catch(error){writeFileSync(join(evidence,'result.json'),JSON.stringify({status:'FAILED',buildId,requests,pageErrors:errors,error:error instanceof Error?error.message:String(error)},null,2));try{await page.screenshot({path:join(evidence,'failure.png'),animations:'disabled',timeout:5000});}catch{/* Retain the original failure even if an overloaded renderer cannot capture evidence. */}throw error;}
  finally{await context.close();await browser.close();}
 },180000);
 it('smoke-tests Instructor and Student final-build entry points and prevents Admin CV UI access',async()=>{
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright'));
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']});
  const results:Array<{role:string;landing:string;adminCvVisible:boolean;pageErrors:string[]}>=[];
  let teacher='';
  try{for(const role of ['instructor','intern']){
   const id=randomUUID(),email=id+'@fixture.invalid',password='Role-Browser-123!';
   await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Role browser fixture',@2,'active')",[id,email,await hash(password,10)]);
   await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);
   if(role==='instructor')teacher=id;
   const videoDir=join(evidence,'role-feedback-video');mkdirSync(videoDir,{recursive:true});
   const context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir:videoDir,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[];
   page.on('pageerror',(error:Error)=>errors.push(error.message));page.setDefaultTimeout(20000);
   try{
    await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();
    await page.waitForURL(new RegExp('/'+role));const landing=page.url();await page.screenshot({path:join(evidence,role+'-landing.png')});
    if(role==='intern'){await page.goto('http://127.0.0.1:3004/intern/github');await page.getByRole('region',{name:'Quyền GitHub sau bàn giao'}).getByText('Chưa có lượt đối chiếu quyền sau bàn giao.',{exact:true}).waitFor();}
    if(role==='intern'){
     async function logoutToLogin(){
      const acknowledgement=page.waitForResponse((response:BrowserHttpResponse)=>new URL(response.url()).pathname.endsWith('/auth/logout')&&response.request().method()==='POST');
      await page.getByRole('button',{name:'Đăng xuất',exact:true}).click();expect((await acknowledgement).status()).toBe(204);
      await page.goto('http://127.0.0.1:3004/login');
     }
     const project=await db.getRepository(Project).save({code:randomUUID(),name:'Submission feedback browser fixture',description:'Synthetic feedback UI qualification only.',mentorId:teacher,status:'active'});
     const session=await db.getRepository(InternshipSession).save({code:randomUUID(),name:'Submission feedback browser session',leadInstructorId:teacher,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)});
     await db.getRepository(Assignment).save({internId:id,projectId:project.id,sessionId:session.id,assignedById:teacher,status:'active',assignedAt:new Date()});
     const task=await db.getRepository(Task).save({code:'FB-'+randomUUID(),title:'Kiểm tra quyền trước khi cập nhật',projectId:project.id,assigneeId:id,status:'doing',priority:'medium',progress:50});
     await db.query('INSERT INTO task_specs(taskId,specJson) VALUES(@0,@1)',[task.id,JSON.stringify({requirements:'Kiểm tra chủ sở hữu trước khi ghi dữ liệu.',role:'backend',dod:['Có kiểm thử phân quyền.'],documentation:'Synthetic browser qualification task.',rubricVersion:'task-review-v1'})]);
     const submission=randomUUID(),review=randomUUID(),notice=randomUUID(),sha='a'.repeat(40),rubric={functional:85,quality:85,testing:85,errors:85,security:85,dod:85};
     const result={score:45,rubric:{functional:45,quality:45,testing:45,errors:45,security:45,dod:45},summary:'Chưa kiểm tra chủ sở hữu trước khi ghi dữ liệu.',findings:[{severity:'major',file:'index.js',line:1,message:'Kiểm tra chủ sở hữu trước khi cập nhật.'}],limitations:[]};
     const evidenceJson=JSON.stringify({complete:true,warnings:[],trustedTests:{status:'completed',passed:1,failed:1,summary:'Một kiểm thử phân quyền chưa đạt.',checks:[{name:'Quyền sở hữu',passed:false,log:'Expected 403, received 200'}]}});
     await db.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha,feedback) VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1',N'Bài nộp fixture để kiểm tra giao diện','ai_rework',@3,@4)",[submission,task.id,id,sha,result.summary]);
     await db.query("INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,resultJson,evidenceJson) VALUES(@0,@1,@2,'needs_changes',NEWID(),@3,@4)",[review,submission,sha,JSON.stringify(result),evidenceJson]);
     await db.query("INSERT INTO notifications(id,userId,type,title,body,linkUrl) VALUES(@0,@1,'task.ai_review.needs_changes',N'AI chấm chưa đạt — cần sửa',N'Điểm AI: 45/100\nNhận xét:\nChưa kiểm tra quyền.\nBước tiếp theo: Sửa, kiểm thử và nộp lại.',@2)",[notice,id,`/intern/work/${task.id}`]);
     await page.goto('http://127.0.0.1:3004/#/intern/notifications');
     const warning=page.locator('article [data-outcome="needs_changes"]').filter({hasText:'Cần sửa và nộp lại'});await warning.waitFor();
     expect(await warning.getAttribute('class')).toContain('text-[var(--danger)]');
     const warningColor=String(await page.evaluate(`getComputedStyle(document.querySelector('article [data-outcome="needs_changes"]')).color`));
     const channels=warningColor.match(/\d+(?:\.\d+)?/g)?.map(Number)??[];
     expect(channels.length).toBeGreaterThanOrEqual(3);expect(channels[0]).toBeGreaterThan(channels[1]*1.4);expect(channels[0]).toBeGreaterThan(channels[2]*1.2);
     const readAck=page.waitForResponse((response:BrowserHttpResponse)=>new URL(response.url()).pathname.toLowerCase().endsWith(`/notifications/${notice}/read`)&&response.request().method()==='POST');
     await page.getByRole('button',{name:'Đánh dấu thông báo "AI chấm chưa đạt — cần sửa" là đã đọc'}).click();
     expect((await readAck).status()).toBe(204);
     await page.getByRole('button',{name:'Hoàn tác đã đọc cho thông báo "AI chấm chưa đạt — cần sửa"'}).waitFor();
     await page.reload();await warning.waitFor();
     expect((await db.query('SELECT readAt FROM notifications WHERE id=@0',[notice]))[0].readAt).not.toBeNull();
     await page.screenshot({path:join(evidence,'student-red-notification.png'),animations:'disabled'});
     await page.goto(`http://127.0.0.1:3004/#/intern/work/${task.id}`);
     await page.getByRole('heading',{name:'Vấn đề cần sửa',exact:true}).waitFor();
     await page.getByText('index.js:1',{exact:true}).waitFor();await page.getByText('Expected 403, received 200',{exact:true}).waitFor();
     await page.getByRole('region',{name:'Đánh giá tự động bài nộp',exact:true}).screenshot({path:join(evidence,'student-ai-rework.png'),animations:'disabled'});
     await logoutToLogin();
     await page.locator('#login-email').fill(teacher+'@fixture.invalid');await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/instructor/);
     await page.goto(`http://127.0.0.1:3004/#/instructor/grading/${task.id}`);
     await page.getByRole('heading',{name:'Bài nộp',exact:true}).waitFor();
     expect(await page.getByRole('button',{name:'Xác nhận đánh giá',exact:true}).count()).toBe(0);
     // Seed the accepted AI checkpoint only. Real browser/API authority confirms the official decision.
     await db.query("UPDATE submission_code_reviews SET status='awaiting_instructor',resultJson=@1,evidenceJson=@2 WHERE id=@0",[review,JSON.stringify({...result,rubric,score:85,findings:[],summary:'Đã đủ điều kiện cho giảng viên kiểm tra.'}),JSON.stringify({complete:true,warnings:[],trustedTests:{status:'completed',passed:2,failed:0,summary:'Hai kiểm thử đạt.',checks:[{name:'Quyền sở hữu',passed:true,log:'Expected 403, received 403'}]}})]);
     await db.query("UPDATE task_submissions SET status='submitted' WHERE id=@0",[submission]);
     await db.getRepository(Task).update(task.id,{status:'review'});
     await page.reload();await page.getByRole('button',{name:'Xác nhận đánh giá',exact:true}).waitFor();
     expect(await page.getByLabel(/Lý do chấm thủ công/).count()).toBe(0);
     const github=app.get(GithubEvidenceService),originalFresh=github.assertFresh;
     try{
      github.assertFresh=async()=>undefined; // This isolated external-integration fixture never reads real GitHub.
      await page.getByLabel('Nhận xét',{exact:true}).fill('Đã kiểm tra quyền và bằng chứng.\nTiếp tục nhiệm vụ tiếp theo.');
      const approved=page.waitForResponse((response:BrowserHttpResponse)=>new URL(response.url()).pathname.toLowerCase().endsWith(`/submissions/${submission}/review`)&&response.request().method()==='POST');
      await page.getByRole('button',{name:'Xác nhận đánh giá',exact:true}).click();
      expect((await approved).status()).toBe(201);
      await page.getByRole('heading',{name:'Giảng viên đã duyệt bài',exact:true}).waitFor();
      await page.getByRole('region',{name:'Kết quả giảng viên',exact:true}).scrollIntoViewIfNeeded();
      await page.screenshot({path:join(evidence,'instructor-confirmed.png'),animations:'disabled'});
     }finally{github.assertFresh=originalFresh;}
     await logoutToLogin();
     await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/intern/);
     await page.goto(`http://127.0.0.1:3004/#/intern/work/${task.id}`);await page.getByRole('heading',{name:'Giảng viên đã duyệt bài',exact:true}).waitFor();
     await page.getByRole('region',{name:'Kết quả giảng viên'}).getByText('85/100',{exact:true}).waitFor();
     expect(await page.getByText('Đánh giá tự động đề xuất đạt · Chờ giảng viên xác nhận',{exact:true}).count()).toBe(0);
     await page.setViewportSize({width:390,height:844});await page.getByRole('region',{name:'Kết quả giảng viên',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:join(evidence,'student-approved-mobile.png'),animations:'disabled'});
     expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')).toBe(true);
     const [saved]=await db.query('SELECT status,score FROM task_submissions WHERE id=@0',[submission]);
     expect(saved).toEqual({status:'approved',score:85});
     const [audit]=await db.query("SELECT detail FROM audit_logs WHERE action='submission.review' AND targetId=@0",[submission]);
     const audited=JSON.parse(audit.detail) as {acceptedAiReviewId:string;headSha:string};
     expect(audited.acceptedAiReviewId.toLowerCase()).toBe(review);expect(audited.headSha).toBe(sha);
     await page.goto('http://127.0.0.1:3004/#/intern/notifications');await page.getByText('Giảng viên đã duyệt',{exact:true}).waitFor();
     await page.getByText(/Điểm chính thức: 85\/100/).waitFor();await page.screenshot({path:join(evidence,'student-approved-notification.png'),animations:'disabled'});
     writeFileSync(join(evidence,'submission-feedback-result.json'),JSON.stringify({status:'VERIFIED',scope:'Actual student notification/read/refresh, AI feedback, instructor browser approval over HTTP201, student re-login/official result/mobile and SQL/audit; synthetic AI checkpoints and fixture GitHub freshness, no model inference',buildId:readFileSync(join(root,'V-INTERN FE/.next-qualification/BUILD_ID'),'utf8').trim(),submission,review,warningColor,sqlResult:saved},null,2));
    }
    await page.goto('http://127.0.0.1:3004/admin/ai');await page.waitForLoadState('networkidle');
    const adminCvVisible=await page.getByRole('region',{name:'CV Processing Monitor'}).count()>0;
    expect(adminCvVisible).toBe(false);expect(errors).toEqual([]);results.push({role,landing,adminCvVisible,pageErrors:errors});
   }catch(error){
    writeFileSync(join(evidence,role+'-failure.json'),JSON.stringify({status:'FAILED',role,url:page.url(),error:error instanceof Error?error.message:String(error),pageErrors:errors},null,2));
    try{await page.screenshot({path:join(evidence,role+'-failure.png'),animations:'disabled',timeout:5000});}catch{/* Preserve the original error. */}
    throw error;
   }finally{await context.close();}
  }}finally{await browser.close();writeFileSync(join(evidence,'role-smoke.json'),JSON.stringify({scope:'Role entry and Admin UI denial only; not complete Instructor/Student workflow acceptance',results},null,2));}
 },120000);
 it('shows persisted Candidate waiting-for-AI and qualifies the owned meeting media lifecycle on the final build',async()=>{
  const actor=randomUUID(),round=randomUUID(),id=randomUUID(),token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Candidate fixture owner','not-a-login-hash','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'Candidate browser round','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
  await db.query(`INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verificationHash,verificationExpiresAt,lastCode,segmentsJson)
   VALUES(@0,@1,@2,N'Candidate browser fixture','cv-consent-v1',SYSUTCDATETIME(),'unverified',@3,DATEADD(hour,1,SYSUTCDATETIME()),'WAITING_FOR_AI',@4)`,[id,round,id+'@fixture.invalid',createHash('sha256').update(token).digest('hex'),JSON.stringify([{ref:'p1',text:'Synthetic CV evidence: React TypeScript validation tests and Git; no personal data.'}])]);
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright')),browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']}),context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),errors:string[]=[];
  page.on('pageerror',(error:Error)=>errors.push(error.message));
  try{
   await page.goto('http://127.0.0.1:3004/apply#verify='+token);await page.getByText('Candidate browser fixture',{exact:true}).waitFor();
   await page.getByText('Đang chờ dịch vụ AI khả dụng',{exact:true}).waitFor();await page.reload();await page.getByText('Đang chờ dịch vụ AI khả dụng',{exact:true}).waitFor();
   await page.screenshot({path:join(evidence,'candidate-waiting-ai.png'),fullPage:true});
   const [saved]=await db.query('SELECT status,lastCode,verifiedAt FROM cv_applications WHERE id=@0',[id]);expect(saved).toMatchObject({status:'queued',lastCode:'WAITING_FOR_AI'});expect(saved.verifiedAt).toBeTruthy();expect(errors).toEqual([]);
   writeFileSync(join(evidence,'candidate-result.json'),JSON.stringify({status:'VERIFIED',scope:'Candidate actual verification/SQL waiting-for-AI/refresh, no inference',pageErrors:errors,sqlStatus:saved.status},null,2));
  }finally{await context.close();await browser.close();}
  await qualifyMeetingBrowser(db,root,evidence,speechFixture);
 },180000);
 it('operates the worker controls on the final UI, checks persistent SQL/audit and records real video',async()=>{
  const actor=randomUUID(),email=actor+'@fixture.invalid',password='Worker-Browser-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Worker browser admin',@2,'active')",[actor,email,await hash(password,10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
  const repoFixture=await accessFixture(db),queue=app.get(RepositoryAccessQueue),claimed=await queue.claim(repoFixture.sessionId);expect(claimed).not.toBeNull();expect(await queue.finish(claimed!,'done',null,{kind:'absent'})).toBe(true);
  const [worker]=await db.query("SELECT id FROM domain_workers WHERE queueKey='cv' AND instanceId=@0",[app.get(DomainWorkers).instanceId]);
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright'));
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']});
  const videoDir=join(evidence,'workers');mkdirSync(videoDir,{recursive:true});
  const context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir:videoDir,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[];
  page.on('pageerror',(error:Error)=>errors.push(error.message));page.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push(message.text());});
  try{
   page.setDefaultTimeout(20000);await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/admin/);await page.goto('http://127.0.0.1:3004/admin/ai');
   const [observed]=await db.query('SELECT COUNT(*) n FROM domain_workers');const panel=page.getByRole('region',{name:'Domain Worker Operations'});await panel.getByText(observed.n+' worker khớp bộ lọc',{exact:false}).waitFor();await panel.scrollIntoViewIfNeeded();
   await panel.getByRole('button',{name:'Tạm dừng queue cv',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tiếp tục queue cv',exact:true}).waitFor();
   const [paused]=await db.query("SELECT paused,version FROM domain_queue_controls WHERE queueKey='cv'");expect(paused).toEqual({paused:true,version:1});
   await page.reload();await panel.getByRole('button',{name:'Tiếp tục queue cv',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tạm dừng queue cv',exact:true}).waitFor();
   await panel.getByRole('button',{name:'Ngừng nhận việc worker '+worker.id,exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Cho worker nhận việc '+worker.id,exact:true}).waitFor();
   await app.get(DomainWorkers).heartbeat();const [suspended]=await db.query('SELECT suspended,version FROM domain_workers WHERE id=@0',[worker.id]);expect(suspended).toEqual({suspended:true,version:1});
   await panel.getByRole('button',{name:'Cho worker nhận việc '+worker.id,exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Ngừng nhận việc worker '+worker.id,exact:true}).waitFor();
   const cvQueue = panel.getByRole('button',{name:'Tạm dừng queue cv',exact:true}).locator('..');
   await panel.getByLabel('Giới hạn CV mới (để trống để bỏ override)').fill('2');await panel.getByRole('button',{name:'Áp dụng giới hạn CV',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await cvQueue.getByText('Giới hạn toàn hệ thống: 2',{exact:true}).waitFor();
   await panel.getByLabel('Giới hạn CV mới (để trống để bỏ override)').fill('');await panel.getByRole('button',{name:'Áp dụng giới hạn CV',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await cvQueue.getByText('Giới hạn toàn hệ thống: Chưa đặt',{exact:true}).waitFor();
   await db.query('UPDATE domain_workers SET heartbeatAt=DATEADD(minute,-2,SYSUTCDATETIME()) WHERE id=@0',[worker.id]);await panel.getByRole('cell',{name:'cv Mất heartbeat',exact:false}).waitFor({timeout:15000});
   await panel.getByRole('button',{name:'Tạm dừng queue mail',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tiếp tục queue mail',exact:true}).waitFor();
   const [mailPaused]=await db.query("SELECT paused,version FROM domain_queue_controls WHERE queueKey='mail'");expect(mailPaused).toEqual({paused:true,version:1});
   await page.reload();await panel.getByRole('button',{name:'Tiếp tục queue mail',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tạm dừng queue mail',exact:true}).waitFor();
   await panel.getByRole('button',{name:'Tạm dừng queue repository_access',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tiếp tục queue repository_access',exact:true}).waitFor();
   await panel.getByRole('button',{name:'Tiếp tục queue repository_access',exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tạm dừng queue repository_access',exact:true}).waitFor();
   for(const queue of ['participation','admission_no_show','repository_sync','learning_alerts','knowledge_recovery','telemetry_export','planning','code_review']){
    await panel.getByRole('button',{name:'Tạm dừng queue '+queue,exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tiếp tục queue '+queue,exact:true}).waitFor();
    await panel.getByRole('button',{name:'Tiếp tục queue '+queue,exact:true}).click();await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();await panel.getByRole('button',{name:'Tạm dừng queue '+queue,exact:true}).waitFor();
   }
   await panel.getByText('Lịch sử điều khiển và Audit Log',{exact:true}).click();await panel.getByText('26 lệnh đã lưu',{exact:false}).waitFor();
   await page.getByRole('button',{name:new RegExp('Timeline repository job '+repoFixture.jobId,'i')}).click();await page.getByRole('region',{name:new RegExp('Timeline quyền repository '+repoFixture.jobId,'i')}).getByText('1 attempt đã ghi nhận',{exact:false}).waitFor();
   await panel.screenshot({path:join(videoDir,'worker-desktop.png')});await page.setViewportSize({width:390,height:844});await panel.scrollIntoViewIfNeeded();await page.screenshot({path:join(videoDir,'worker-mobile.png')});expect(await page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')).toBe(true);
   const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE actorId=@0 AND action='domain.worker.control'",[actor]);expect(audit.n).toBe(26);expect(errors).toEqual([]);
   const reviewQueue = panel.getByRole('button',{name:'Tạm dừng queue code_review',exact:true}).locator('..');
   await panel.getByLabel('Giới hạn code_review mới (để trống để bỏ override)').fill('1');
   await panel.getByRole('button',{name:'Áp dụng giới hạn code_review',exact:true}).click();
   await panel.getByRole('button',{name:'Xác nhận điều khiển',exact:true}).click();
   await reviewQueue.getByText('Giới hạn toàn hệ thống: 1',{exact:true}).waitFor();
   await page.reload(); await reviewQueue.getByText('Giới hạn toàn hệ thống: 1',{exact:true}).waitFor();
   const [reviewLimit]=await db.query("SELECT concurrencyLimit,version FROM domain_queue_controls WHERE queueKey='code_review'");
   expect(reviewLimit).toEqual({concurrencyLimit:1,version:3});
   const [limitAudit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE actorId=@0 AND action='domain.worker.control'",[actor]);
   expect(limitAudit.n).toBe(27); expect(errors).toEqual([]);
   await reviewQueue.screenshot({path:join(videoDir,'code-review-limit-mobile.png')});
   writeFileSync(join(evidence,'worker-result.json'),JSON.stringify({status:'VERIFIED',buildId:readFileSync(join(root,'V-INTERN FE','.next-qualification','BUILD_ID'),'utf8').trim(),auditCount:limitAudit.n,pageErrors:errors,scope:'Actual worker Admin UI, SQL pause/restart-visible state, suspend, global CV/code-review limits, polling and history; logical admission only'},null,2));
  }finally{await context.close();await browser.close();}
 },180000);
 it('uses the final Admin UI for explicit repository resolution and paused knowledge cancellation without external mutation or model calls',async()=>{
  const buildId=readFileSync(join(root,'V-INTERN FE','.next-qualification','BUILD_ID'),'utf8').trim();
  const actor=randomUUID(),session=randomUUID(),email=actor+'@fixture.invalid',password='Browser-Resolution-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Resolution browser fixture',@2,'active')",[actor,email,await hash(password,10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
  await db.query("INSERT INTO github_connections(userId,githubUserId,login,tokenCiphertext,scopes) VALUES(@0,123,'browser-owner',@1,'read:user public_repo')",[actor,sealToken('synthetic-never-dispatched',creationKey,actor.toLowerCase())]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Browser creation resolution','active',@1,SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[session,actor]);
  await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,status,leaseId) VALUES(@0,@1,123,'browser-owner',@2,'failed',NEWID())",[session,actor,'browser-'+session]);
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright'));
  const dir=join(evidence,'resolution');mkdirSync(dir);const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[];
  page.on('pageerror',(error:Error)=>errors.push(error.message));page.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push(message.text());});
  await context.route('**/*',(route:{request:()=>{url:()=>string};continue:()=>Promise<void>;abort:()=>Promise<void>})=>['http://127.0.0.1:3004','http://127.0.0.1:3005'].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
  try{
   page.setDefaultTimeout(20000);await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/admin/);await page.goto('http://127.0.0.1:3004/admin/ai');
   const openCreation=async()=>{await page.getByRole('combobox',{name:/^Nguồn/}).selectOption('repository_creation');await page.getByLabel('Job / hồ sơ / user ID',{exact:true}).fill(session);await page.getByRole('button',{name:'Lọc job nghiệp vụ',exact:true}).click();await page.getByRole('button',{name:new RegExp('Đối soát tạo repository '+session,'i')}).click();};
   await openCreation();const detail=page.getByRole('region',{name:new RegExp('Đối soát tạo repository '+session,'i')});
   await detail.getByText('Chưa có receipt từ khi bật theo dõi',{exact:false}).waitFor();
   await detail.getByLabel('Lý do cho phép lượt tạo repository mới').fill('Đối soát synthetic fixture và xác nhận thao tác chỉ cấp phép.');await detail.getByRole('checkbox').check();
   await detail.getByRole('button',{name:'Yêu cầu cấp phép lượt tạo repository mới',exact:true}).click();await detail.getByRole('button',{name:'Xác nhận cấp phép tạo repository',exact:true}).click();await detail.getByText('Đã cấp phép chu kỳ xử lý mới',{exact:false}).waitFor();
   const [saved]=await db.query('SELECT creationState,creationRetryCount FROM session_repositories WHERE sessionId=@0',[session]);expect(saved).toEqual({creationState:'unattempted',creationRetryCount:0});
   expect((await db.query('SELECT COUNT(*) n FROM repository_creation_attempts WHERE sessionId=@0',[session]))[0].n).toBe(0);
   expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE actorId=@0 AND targetId=@1 AND action='github.repository_creation.authorized'",[actor,session]))[0].n).toBe(1);
   await page.reload();await openCreation();await detail.getByText('Chưa gửi POST trong chu kỳ được cấp phép',{exact:false}).waitFor();await detail.screenshot({path:join(dir,'creation-desktop.png')});
   await page.setViewportSize({width:390,height:844});await detail.scrollIntoViewIfNeeded();await page.screenshot({path:join(dir,'creation-mobile.png')});expect(await page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')).toBe(true);
   const [control]=await db.query("SELECT version FROM domain_queue_controls WHERE queueKey='knowledge_recovery'");await app.get(DomainWorkerOperations).command(actor,{action:'pause',queue:'knowledge_recovery',version:control.version,requestId:randomUUID()});
   await page.setViewportSize({width:1280,height:900});await page.goto('http://127.0.0.1:3004/admin/knowledge');await page.getByRole('button',{name:'Agent runs',exact:true}).click();await page.getByRole('button',{name:'Khởi chạy agent kiến thức',exact:true}).click();
   await page.getByLabel('Câu hỏi cho agent (3-1000 ký tự)',{exact:true}).fill('Giải thích quy trình kiểm thử từ tài liệu.');await page.getByRole('button',{name:'Khởi chạy',exact:true}).click();
   await page.getByRole('dialog').getByText('Đang chờ worker được tiếp tục',{exact:false}).waitFor();
   const [run]=await db.query("SELECT id,status,attempts FROM agent_runs WHERE actorId=@0 AND agentId='knowledge-assistant'",[actor]);expect(run).toMatchObject({status:'queued',attempts:0});
   await page.screenshot({path:join(dir,'knowledge-paused.png')});await page.getByRole('button',{name:'Hủy lượt chạy',exact:true}).click();await page.getByRole('dialog').getByText('Đã hủy',{exact:true}).waitFor();
   expect((await db.query('SELECT status,attempts FROM agent_runs WHERE id=@0',[run.id]))[0]).toEqual({status:'cancelled',attempts:0});
   expect((await db.query('SELECT COUNT(*) n FROM ai_runs WHERE userId=@0',[actor]))[0].n).toBe(0);
   expect(githubCalls.length).toBeGreaterThan(0);expect(githubCalls.every(call=>call.method==='GET')).toBe(true);expect(errors).toEqual([]);
   writeFileSync(join(evidence,'resolution-result.json'),JSON.stringify({status:'VERIFIED',buildId,scope:'Actual Admin creation authorization/read-only fake GitHub readback and paused knowledge graph cancellation; real SQL, zero model calls',creationAuditCount:1,creationAttempts:0,knowledgeStatus:'cancelled',knowledgeAttempts:0,githubMethods:githubCalls.map(call=>call.method),pageErrors:errors},null,2));
  }catch(error){writeFileSync(join(evidence,'resolution-result.json'),JSON.stringify({status:'FAILED',buildId,pageErrors:errors,error:error instanceof Error?error.message:'Browser resolution failure'},null,2));try{await page.screenshot({path:join(dir,'failure.png'),timeout:5000});}catch{}throw error;}
  finally{await context.close();await browser.close();}
 },150000);
 it('pages real planning history, retries with explicit review, cancels the queued draft and verifies SQL audit on the final UI',async()=>{
  const actor=randomUUID(),student=randomUUID(),project=randomUUID(),session=randomUUID(),email=actor+'@fixture.invalid',password='Browser-Planning-123!';
  for(const [id,role]of [[actor,'admin'],[student,'intern']]){await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Planning browser fixture',@2,'active')",[id,id===actor?email:id+'@fixture.invalid',await hash(password,10)]);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);}
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Planning UI',N'Synthetic only',@1,'active','beginner')",[project,actor]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Planning UI','active',@1,SYSUTCDATETIME(),DATEADD(day,30,SYSUTCDATETIME()))",[session,actor]);
  await db.query("INSERT INTO assignments(id,internId,projectId,sessionId,status,assignedById,assignedAt) VALUES(NEWID(),@0,@1,@2,'active',@3,SYSUTCDATETIME())",[student,project,session,actor]);
  await db.query("INSERT INTO project_members(projectId,userId,roleInProject) VALUES(@0,@1,'backend')",[project,student]);
  const [control]=await db.query("SELECT version FROM domain_queue_controls WHERE queueKey='planning'");await app.get(DomainWorkerOperations).command(actor,{action:'pause',queue:'planning',version:control.version,requestId:randomUUID()});
  const generation=app.get(AiGenerationService),plan=await generation.generatePlan({projectId:project,sessionId:session,requestId:randomUUID()},{actorId:actor}),id=plan.planId;
  const contextHash=await generation.planningRetryContext(id),lease=(await db.transaction(em=>claimPlanningJob(em,id,contextHash)))!;
  await db.transaction(em=>startPlanningAttempt(em,lease));await db.transaction(em=>finishPlanningAttempt(em,lease,'failed',null,'AI_PROVIDER_TIMEOUT'));
  for(let n=0;n<57;n++)await db.query("INSERT INTO planning_job_events(planId,eventType) VALUES(@0,'fixture_observation')",[id]);
  const [history]=await db.query('SELECT COUNT(*) n FROM planning_job_events WHERE planId=@0',[id]);
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright')),dir=join(evidence,'planning');mkdirSync(dir);
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']}),context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[];
  page.on('pageerror',(error:Error)=>errors.push(error.message));page.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push(message.text());});
  await context.route('**/*',(route:{request:()=>{url:()=>string};continue:()=>Promise<void>;abort:()=>Promise<void>})=>['http://127.0.0.1:3004','http://127.0.0.1:3005'].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
  const buildId=readFileSync(join(root,'V-INTERN FE','.next-qualification','BUILD_ID'),'utf8').trim();
  try{
   page.setDefaultTimeout(20000);await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/admin/);await page.goto('http://127.0.0.1:3004/admin/ai');
   const open=async()=>{await page.getByRole('combobox',{name:/^Nguồn/}).selectOption('generation');await page.getByLabel('Job / hồ sơ / user ID',{exact:true}).fill(id);await page.getByRole('button',{name:'Lọc job nghiệp vụ',exact:true}).click();await page.getByRole('button',{name:new RegExp('Planning job '+id,'i')}).click();};
   await open();const detail=page.getByRole('region',{name:new RegExp('Planning job '+id,'i')});await detail.getByText(history.n+' bản ghi · Trang 1',{exact:false}).waitFor();
   await detail.getByRole('button',{name:'Lịch sử planning tiếp',exact:true}).click();await detail.getByText('Trang 2',{exact:false}).waitFor();await detail.getByRole('button',{name:'Lịch sử planning tiếp',exact:true}).click();await detail.getByText('Trang 3',{exact:false}).waitFor();
   await detail.getByLabel('Lý do thao tác planning').fill('Đã xem xét fixture và cho phép tạo lại bản nháp.');await detail.getByRole('checkbox').check();await detail.getByRole('button',{name:'Yêu cầu retry planning job',exact:true}).click();await detail.getByRole('button',{name:'Xác nhận thao tác planning',exact:true}).click();await detail.getByText('Đã xếp lại bản nháp',{exact:false}).waitFor();
   expect((await db.query('SELECT status,generationPhase,generationAttempts FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({status:'generating',generationPhase:'queued',generationAttempts:1});
   await detail.getByLabel('Lý do thao tác planning').fill('Hủy bản nháp fixture đang chờ worker.');await detail.getByRole('button',{name:'Yêu cầu hủy planning job',exact:true}).click();await detail.getByRole('button',{name:'Xác nhận thao tác planning',exact:true}).click();await detail.getByText('Đã hủy job',{exact:false}).waitFor();
   await page.reload();await open();await detail.getByText('Trạng thái: cancelled',{exact:false}).waitFor();await detail.screenshot({path:join(dir,'planning-desktop.png')});
   await page.setViewportSize({width:390,height:844});await detail.scrollIntoViewIfNeeded();await page.screenshot({path:join(dir,'planning-mobile.png')});expect(await page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')).toBe(true);
   const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='ai.planning.command' AND targetId=@0",[id]);expect(audit.n).toBe(2);
   expect((await db.query('SELECT COUNT(*) n FROM sprints WHERE sessionId=@0',[session]))[0].n).toBe(0);expect((await db.query('SELECT COUNT(*) n FROM ai_runs WHERE userId=@0',[actor]))[0].n).toBe(0);expect(errors).toEqual([]);
   writeFileSync(join(evidence,'planning-result.json'),JSON.stringify({status:'VERIFIED',buildId,auditCount:audit.n,historyCount:history.n,modelCalls:0,publishedSprints:0,pageErrors:errors,scope:'Actual Admin planning history paging/retry/cancel/refresh with isolated SQL; no real inference or publication'},null,2));
  }catch(error){writeFileSync(join(evidence,'planning-result.json'),JSON.stringify({status:'FAILED',buildId,error:error instanceof Error?error.message:'Planning browser failure',pageErrors:errors},null,2));try{await page.screenshot({path:join(dir,'failure.png'),timeout:5000});}catch{}throw error;}
  finally{await context.close();await browser.close();}
 },150000);
 it('pages all persisted code reviews from Admin, observes SQL polling and refresh, and records current-build responsive video',async()=>{
  const buildId=readFileSync(join(root,'V-INTERN FE','.next-qualification','BUILD_ID'),'utf8').trim();
  const {chromium}=createRequire(__filename)(join(root,'V-INTERN FE','node_modules','playwright'));
  const actor=randomUUID(),project=randomUUID(),task=randomUUID(),submission=randomUUID(),aiRun=randomUUID(),email=actor+'@fixture.invalid',password='Browser-Qualification-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,'Review browser admin',@2,'active')",[actor,email,await hash(password,10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,'Review browser project','Synthetic fixture',@1,'active','beginner')",[project,actor]);
  await db.query("INSERT INTO tasks(id,code,title,projectId,assigneeId,status,priority,progress,version) VALUES(@0,@0,'Review browser task',@1,@2,'review','medium',50,1)",[task,project,actor]);
  await db.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha) VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1','Synthetic browser submission','submitted',@3)",[submission,task,actor,'a'.repeat(40)]);
  await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,userId,resourceType,resourceId,promptVersion,startedAt,completedAt) VALUES(@0,'code_review','mock','browser-fixture-model','failed',@1,'task_submission',@2,'code-review-v5',SYSUTCDATETIME(),SYSUTCDATETIME())",[aiRun,actor,submission]);
  await db.query(`INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,errorCode,createdAt,completedAt,aiRunId,evidenceJson)
   SELECT NEWID(),@0,@1,CASE WHEN CONVERT(int,[key])%3=0 THEN 'inconclusive' ELSE 'failed' END,NEWID(),'AI_PROVIDER_TIMEOUT',
   DATEADD(second,CONVERT(int,[key]),'2026-01-01'),DATEADD(second,CONVERT(int,[key])+1,'2026-01-01'),
   CASE WHEN CONVERT(int,[key])=62 THEN @2 ELSE NULL END,'{"private":"PRIVATE_REVIEW_BROWSER_CANARY"}' FROM OPENJSON(@3)`,
   [submission,'a'.repeat(40),aiRun,JSON.stringify(Array.from({length:63},(_,index)=>index))]);
  const [latest]=await db.query('SELECT TOP(1) id FROM submission_code_reviews WHERE submissionId=@0 ORDER BY createdAt DESC,id DESC',[submission]);
  const dir=join(evidence,'review-history');mkdirSync(dir,{recursive:true});
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--renderer-process-limit=1','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:1280,height:900},recordVideo:{dir,size:{width:1280,height:900}}}),page=await context.newPage(),errors:string[]=[];
  await context.route('**/*',(route:{request:()=>{url:()=>string};continue:()=>Promise<void>;abort:()=>Promise<void>})=>['http://127.0.0.1:3004','http://127.0.0.1:3005'].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
  page.on('pageerror',(error:Error)=>errors.push(error.message));page.on('console',(message:{type:()=>string;text:()=>string})=>{if(message.type()==='error')errors.push('console: '+message.text());});
  try{
   page.setDefaultTimeout(20000);await page.goto('http://127.0.0.1:3004/login');await page.locator('#login-email').fill(email);await page.locator('#login-password').fill(password);await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();await page.waitForURL(/\/admin/);await page.goto('http://127.0.0.1:3004/admin/ai');
   const registry=page.getByRole('heading',{name:'Theo dõi xử lý nghiệp vụ',exact:true}).locator('..');
   const open=async()=>{await registry.getByRole('combobox',{name:/^Nguồn/}).selectOption('review');await registry.getByLabel('Job / hồ sơ / user ID',{exact:true}).fill(submission);await registry.getByRole('button',{name:'Lọc job nghiệp vụ',exact:true}).click();await registry.getByText('Tổng: 63',{exact:false}).waitFor();await registry.getByRole('button',{name:/^Lịch sử review /}).first().click();};
   await open();const panel=page.getByRole('region',{name:new RegExp('^Lịch sử code review '+submission+'$','i')});
   await panel.getByText('63 bản ghi · Trang 1',{exact:false}).waitFor();await panel.getByText('browser-fixture-model',{exact:false}).waitFor();
   await panel.getByRole('button',{name:'Lịch sử code review tiếp',exact:true}).click();await panel.getByText('Trang 2',{exact:false}).waitFor();
   await panel.getByRole('button',{name:'Lịch sử code review tiếp',exact:true}).click();await panel.getByText('Trang 3',{exact:false}).waitFor();expect(await panel.getByRole('listitem').count()).toBe(13);
   await panel.getByRole('combobox',{name:/^Lọc trạng thái code review/}).selectOption('failed');await panel.getByText('42 bản ghi · Trang 1',{exact:false}).waitFor();
   await db.query("UPDATE submission_code_reviews SET errorCode='REVIEW_BROWSER_POLL_OBSERVED' WHERE id=@0",[latest.id]);
   await panel.getByText('REVIEW_BROWSER_POLL_OBSERVED',{exact:false}).waitFor({timeout:15000});
   expect(await panel.textContent()).not.toContain('PRIVATE_REVIEW_BROWSER_CANARY');expect(await panel.getByRole('progressbar').count()).toBe(0);
   await panel.screenshot({path:join(dir,'review-history-light.png')});await page.getByRole('radio',{name:'Tối — theme bảng đen'}).first().click();await panel.screenshot({path:join(dir,'review-history-dark.png')});
   await page.reload();await open();await panel.getByText('REVIEW_BROWSER_POLL_OBSERVED',{exact:false}).waitFor();
   await page.setViewportSize({width:390,height:844});await panel.scrollIntoViewIfNeeded();await page.screenshot({path:join(dir,'review-history-mobile.png')});expect(await page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')).toBe(true);
   // Upgrade one synthetic technical failure to a fully known domain context for explicit Admin commands.
   const session=randomUUID(),sprint=randomUUID(),template=randomUUID(),attempt=randomUUID();
   await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,'Review UI','active',@1,SYSUTCDATETIME(),DATEADD(day,30,SYSUTCDATETIME()))",[session,actor]);
   await db.query("INSERT INTO sprints(id,code,name,projectId,sessionId,status,startDate,endDate) VALUES(@0,@0,'Review UI',@1,@2,'active',SYSUTCDATETIME(),DATEADD(day,7,SYSUTCDATETIME()))",[sprint,project,session]);
   await db.query("INSERT INTO assignments(id,internId,projectId,sessionId,status,assignedById,assignedAt) VALUES(NEWID(),@0,@1,@2,'active',@0,SYSUTCDATETIME())",[actor,project,session]);
   await db.query("INSERT INTO project_templates(id,code,name,definitionJson,createdById) VALUES(@0,@0,'Review UI','{}',@1)",[template,actor]);
   await db.query("INSERT INTO template_runs(templateId,projectId,sessionId,templateVersion,snapshotJson) VALUES(@0,@1,@2,1,'{}')",[template,project,session]);
   await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,repoId,status,leaseId) VALUES(@0,@1,12345,'fixture','repo',12345,'ready',NEWID())",[session,actor]);
   await db.query('UPDATE tasks SET sprintId=@1 WHERE id=@0',[task,sprint]);await db.query("INSERT INTO task_specs(taskId,specJson) VALUES(@0,'{}')",[task]);
   await db.query('UPDATE task_submissions SET repositoryId=12345 WHERE id=@0',[submission]);
   await db.query("UPDATE submission_code_reviews SET status='failed',requestedById=@1,jobPhase='failed',jobAttempts=1,availabilityChecks=0,taskVersion=1,controlVersion=1 WHERE id=@0",[latest.id,actor]);
   await db.query("INSERT INTO code_review_attempts(id,reviewId,attemptNumber,leaseToken,actorId,status,completedAt,errorCode) SELECT @0,id,1,leaseId,@2,'failed',SYSUTCDATETIME(),'AI_PROVIDER_TIMEOUT' FROM submission_code_reviews WHERE id=@1",[attempt,latest.id,actor]);
   await db.query('INSERT INTO code_review_ai_runs(aiRunId,reviewId,attemptId) VALUES(@0,@1,@2)',[aiRun,latest.id,attempt]);
   for(let n=0;n<62;n++)await db.query("INSERT INTO code_review_events(reviewId,eventType) VALUES(@0,'fixture_observation')",[latest.id]);
   await page.setViewportSize({width:1280,height:900});await panel.getByRole('button',{name:'Mở job '+latest.id,exact:true}).click();
   const detail=page.getByRole('region',{name:'Code review job '+latest.id,exact:true});
   await detail.getByText('62 bản ghi · Trang 1',{exact:false}).waitFor();await detail.getByRole('button',{name:'Timeline code review tiếp',exact:true}).click();await detail.getByRole('button',{name:'Timeline code review tiếp',exact:true}).click();await detail.getByText('Trang 3',{exact:false}).waitFor();expect(await detail.getByRole('listitem').count()).toBe(12);
   await detail.getByLabel('Lý do thao tác code review').fill('Đã đối soát lỗi fixture và cho phép một lượt mới.');await detail.getByRole('checkbox').check();
   await detail.getByRole('button',{name:'Yêu cầu retry code review',exact:true}).click();await detail.getByRole('button',{name:'Xác nhận thao tác code review',exact:true}).click();await detail.getByText('Đã xếp lại code review; điểm chính thức giữ nguyên.',{exact:true}).waitFor();
   await detail.getByLabel('Lý do thao tác code review').fill('Hủy fixture đang chờ worker sau khi kiểm tra.');await detail.getByRole('button',{name:'Yêu cầu hủy code review',exact:true}).click();await detail.getByRole('button',{name:'Xác nhận thao tác code review',exact:true}).click();await detail.getByText('Đã hủy code review; kết quả muộn bị chặn.',{exact:true}).waitFor();
   await detail.screenshot({path:join(dir,'review-job-cancelled.png')});
   await page.reload();await open();await panel.getByRole('button',{name:'Mở job '+latest.id,exact:true}).click();await detail.getByText('Trạng thái: cancelled',{exact:false}).waitFor();
   expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='code_review.command'",[latest.id]))[0].n).toBe(2);
   expect((await db.query('SELECT COUNT(*) n FROM code_review_attempts WHERE reviewId=@0',[latest.id]))[0].n).toBe(1);
   expect((await db.query('SELECT COUNT(*) n FROM code_review_ai_runs WHERE reviewId=@0',[latest.id]))[0].n).toBe(1);
   expect((await db.query('SELECT status,score FROM task_submissions WHERE id=@0',[submission]))[0]).toEqual({status:'submitted',score:null});
   expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='submission.ai_returned'",[submission]))[0].n).toBe(0);expect(errors).toEqual([]);
   writeFileSync(join(evidence,'review-history-result.json'),JSON.stringify({status:'VERIFIED',buildId,total:63,thirdPageRows:13,failedTotal:42,modelCalls:0,
    commandAudits:2,timelineThirdPageRows:12,consoleErrors:errors,scope:'Actual current-build Admin code-review history/timeline paging, explicit retry/cancel, SQL audit, polling/refresh/light/dark/mobile; isolated SQL, no inference or official grade'},null,2));
  }catch(error){writeFileSync(join(evidence,'review-history-result.json'),JSON.stringify({status:'FAILED',buildId,error:error instanceof Error?error.message:'Review history browser failure',consoleErrors:errors},null,2));try{await page.screenshot({path:join(dir,'failure.png'),timeout:5000});}catch{}throw error;}
  finally{await context.close();await browser.close();}
 },150000);
});
