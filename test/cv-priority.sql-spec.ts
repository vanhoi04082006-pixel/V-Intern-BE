import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { resolve } from 'node:path';
import PDFDocument from 'pdfkit';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { ApplicationWorkflow } from '../src/applications/application-workflow.service';
import { ApplicationsService, CandidateApplication } from '../src/applications/applications.service';
import { AddCvProcessingPriority1796371500000 } from '../src/database/migrations/1796371500000-AddCvProcessingPriority';

describe('CV priority on existing SQL domain authority', () => {
  let db: DataSource, app: INestApplication, actor: string, admin: string, intern: string, round: string;
  const cvs: string[] = [];
  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(database) || source.options.type !== 'mssql') throw Error('Fresh isolated SQL required');
    Object.assign(process.env, { NODE_ENV: 'test', AI_PROVIDER: 'mock', AI_MOCK_ENABLED: 'true', AI_MOCK_RESPONSES_JSON: '{}', AI_EXECUTION_MODE: 'off', APPLICATION_WORKER_ENABLED: 'false', OLLAMA_GLOBAL_CONCURRENCY: '1', OLLAMA_MODEL_CONCURRENCY: '1', OLLAMA_FEATURE_CONCURRENCY: '1', OLLAMA_QUEUE_LIMIT: '25', OLLAMA_ADMISSION_TIMEOUT_MS: '5000' });
    process.env.CV_STORAGE_DIR=resolve(__dirname,'../../.runtime/domain-operations-20261204/priority-uploads-'+Date.now());
    process.env.PROJECT_STORAGE_ROOT=resolve(__dirname,'../..');
    db = new DataSource({ ...source.options, database, logging: false }); await db.initialize(); await ensureRbac(db);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile(); app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init();
    const tokens: string[] = [], password = 'Synthetic-Priority-123!';
    for (const role of ['admin', 'intern']) {
      const id = randomUUID(), email = id + '@fixture.invalid'; if (role === 'admin') actor = id;
      await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Priority fixture',@2,'active')", [id, email, await hash(password, 10)]);
      await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1', [id, role]);
      const response = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password }).expect(200); tokens.push(response.body.accessToken);
    }
    [admin, intern] = tokens;
  }, 120000);
  afterAll(async () => { await app?.close(); if (db?.isInitialized) await db.destroy(); });
  it('round-trips the unused metadata with transactional guards and no domain deletion', async () => {
    const runner = db.createQueryRunner(); await runner.connect(); await runner.startTransaction();
    try {
      const migration = new AddCvProcessingPriority1796371500000(); await migration.down(runner); await migration.up(runner);
      const [owner] = await runner.query('SELECT COUNT(*) n FROM users WHERE id=@0', [actor]); expect(owner.n).toBe(1); await runner.commitTransaction();
    } catch (error) { await runner.rollbackTransaction(); throw error; } finally { await runner.release(); }
  });
  it('claims through the real worker by readiness/aged priority/FIFO while leaving business scores untouched', async () => {
    round = randomUUID(); await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'Priority SQL round','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))", [round, actor]);
    for (const [priority, minutes, waiting] of [[-10, 120, 0], [10, 0, 0], [0, 0, 0], [10, 180, 1], [0, 2, 0]]) {
      const id = randomUUID(); cvs.push(id);
      await db.query(`INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verifiedAt,processingPriority,createdAt,updatedAt,lastCode)
        VALUES(@0,@1,@2,N'Priority CV fixture','fixture',SYSUTCDATETIME(),'queued',SYSUTCDATETIME(),@3,DATEADD(minute,-@4,SYSUTCDATETIME()),DATEADD(minute,-@4,SYSUTCDATETIME()),CASE WHEN @5=1 THEN 'WAITING_FOR_AI' ELSE NULL END)`, [id, round, id + '@fixture.invalid', priority, minutes, waiting]);
    }
    for (const id of [cvs[0], cvs[1], cvs[4], cvs[2], cvs[3]]) {
      expect(await app.get(ApplicationWorkflow).tick()).toBe(1);
      const [claimed] = await db.query('SELECT status,workerAttempts FROM cv_applications WHERE id=@0', [id]); expect(claimed).toEqual({ status: 'waitlisted', workerAttempts: 1 });
    }
    const [scores] = await db.query('SELECT COUNT(*) n FROM cv_screening_reports'); expect(scores.n).toBe(0);
  });
  it('authorizes and revision-fences an audited priority command rather than accepting a target business state', async () => {
    const id = cvs[0]; await db.query("UPDATE cv_applications SET status='queued',workerAttempts=0 WHERE id=@0", [id]);
    const [row] = await db.query('SELECT revision,CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0', [id]);
    const intent = { requestId: randomUUID(), version: row.version, revision: row.revision, priority: 5 }, path = '/api/v1/admin/cv-processing/' + id + '/priority';
    await request(app.getHttpServer()).post(path).set('Authorization', 'Bearer ' + intern).send(intent).expect(403);
    await request(app.getHttpServer()).post(path).set('Authorization', 'Bearer ' + admin).send({ ...intent, status: 'booked' }).expect(400);
    const replies = await Promise.all([0, 1].map(() => request(app.getHttpServer()).post(path).set('Authorization', 'Bearer ' + admin).send(intent)));
    expect(replies.map(reply => reply.status)).toEqual([201, 201]); expect(replies[0].body).toEqual(replies[1].body);
    const [saved] = await db.query('SELECT processingPriority,workerAttempts,status FROM cv_applications WHERE id=@0', [id]); expect(saved).toEqual({ processingPriority: 5, workerAttempts: 0, status: 'queued' });
    const [audit] = await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='cv.processing.priority' AND targetId=@0", [id]); expect(audit.n).toBe(1);
    await request(app.getHttpServer()).post(path).set('Authorization','Bearer '+admin).send({...intent,priority:6}).expect(409);
    await request(app.getHttpServer()).post(path).set('Authorization','Bearer '+admin).send({...intent,requestId:randomUUID()}).expect(409);
    const detail=await request(app.getHttpServer()).get('/api/v1/admin/cv-processing/'+id).set('Authorization','Bearer '+admin).expect(200);
    expect(detail.body.application).toMatchObject({revision:1,processingPriority:5,canAdjustPriority:true});
    expect(detail.body.links.timeline.items[0]).toMatchObject({kind:'admin_priority',processingPriority:5});
  });
  it('rejects stale revisions and races with cancellation without mutating a cancelled or leased CV',async()=>{
    const id=cvs[0],path='/api/v1/admin/cv-processing/'+id;
    let [row]=await db.query('SELECT revision,CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0',[id]);
    await request(app.getHttpServer()).post(path+'/priority').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version,revision:row.revision+1,priority:8}).expect(409);
    const results=await Promise.all([
      request(app.getHttpServer()).post(path+'/priority').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version,revision:row.revision,priority:7}),
      request(app.getHttpServer()).post(path+'/cancel').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version}),
    ]);expect(results.map(r=>r.status).sort()).toEqual([201,409]);
    if(results[1].status===409){[row]=await db.query('SELECT CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0',[id]);await request(app.getHttpServer()).post(path+'/cancel').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version}).expect(201);}
    [row]=await db.query('SELECT revision,CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0',[id]);
    await request(app.getHttpServer()).post(path+'/priority').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version,revision:row.revision,priority:9}).expect(409);
    await db.query("UPDATE cv_applications SET status='analyzing',leaseToken=NEWID(),leaseUntil=DATEADD(minute,1,SYSUTCDATETIME()) WHERE id=@0",[id]);
    [row]=await db.query('SELECT revision,CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0',[id]);
    await request(app.getHttpServer()).post(path+'/priority').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:row.version,revision:row.revision,priority:9}).expect(409);
  });
  it('resets scheduling priority through actual CV replacement and fences intent from the prior revision',async()=>{
    const id=cvs[0];await db.query("UPDATE cv_applications SET status='failed',leaseToken=NULL,leaseUntil=NULL,processingPriority=9 WHERE id=@0",[id]);
    const [row]:CandidateApplication[]=await db.query('SELECT * FROM cv_applications WHERE id=@0',[id]);
    const [version]=await db.query('SELECT CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WHERE id=@0',[id]);
    const pdf=await new Promise<Buffer>(resolve=>{const doc=new PDFDocument(),chunks:Buffer[]=[];doc.on('data',(chunk:Buffer)=>chunks.push(chunk));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.text('Synthetic replacement CV: React TypeScript API validation unit tests SQL and Git project evidence.');doc.end();});
    await app.get(ApplicationsService).supplement(row,{buffer:pdf,mimetype:'application/pdf',originalname:'synthetic-cv.pdf'});
    const [next]=await db.query('SELECT revision,processingPriority,status FROM cv_applications WHERE id=@0',[id]);expect(next).toEqual({revision:row.revision+1,processingPriority:0,status:'queued'});
    await request(app.getHttpServer()).post('/api/v1/admin/cv-processing/'+id+'/priority').set('Authorization','Bearer '+admin).send({requestId:randomUUID(),version:version.version,revision:row.revision,priority:10}).expect(409);
    const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();try{await expect(new AddCvProcessingPriority1796371500000().down(runner)).rejects.toThrow('Preserve CV priority history');}finally{await runner.rollbackTransaction();await runner.release();}
  });
});
