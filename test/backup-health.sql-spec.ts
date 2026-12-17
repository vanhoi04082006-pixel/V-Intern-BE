import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { mkdtempSync,mkdirSync,writeFileSync,appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join,resolve } from 'node:path';
import { hash } from 'bcryptjs';
import { ForbiddenException,INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { BackupHealthService } from '../src/operations/backup-health.service';
import { CreateBackupHealthHistory1796575500000 } from '../src/database/migrations/1796575500000-CreateBackupHealthHistory';

describe('Backup health — real isolated HTTP/SQL/native inspector qualification',()=>{
  const root=resolve(__dirname,'../..'),route='/api/v1/admin/backup-operations',seedSource=randomUUID(),monitorSource=randomUUID(),ids:string[]=[];
  let app:INestApplication,db:DataSource,admin:string,intern:string,actor:string,base:string,bundle:string,configFile:string,manifestHash:string;
  const api=()=>request(app.getHttpServer()),auth=()=>({Authorization:'Bearer '+admin});
  async function start(){const module=await Test.createTestingModule({imports:[AppModule]}).compile();app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');await app.init();}
  function configure(label='Native integrity source'){
    const bytes=JSON.stringify({schemaVersion:1,sources:[{id:monitorSource,label,artifact:{bundle,expectedManifestHash:manifestHash}}]});writeFileSync(configFile,bytes);
    const config=app.get(ConfigService);config.set('PROJECT_STORAGE_ROOT',root);config.set('BACKUP_MONITOR_CONFIG_FILE',configFile);config.set('BACKUP_MONITOR_CONFIG_SHA256',createHash('sha256').update(bytes).digest('hex'));
  }
  beforeAll(async()=>{
    const name=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
    Object.assign(process.env,{NODE_ENV:'test',DB_NAME:name,AI_PROVIDER:'',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',MAIL_WORKER_ENABLED:'false',BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:'',MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),PROJECT_STORAGE_ROOT:root});
    db=new DataSource({...source.options,database:name,logging:false});await db.initialize();await ensureRbac(db);await start();
    for(const role of ['admin','intern']){
      const id=randomUUID(),email=id+'@fixture.invalid',password='Backup-Synthetic-123!';
      await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic backup operator',@2,'active')",[id,email,await hash(password,10)]);
      await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);
      const token=(await api().post('/api/v1/auth/login').send({email,password}).expect(200)).body.accessToken as string;
      if(role==='admin'){admin=token;actor=id;}else intern=token;
    }
    base=mkdtempSync(join(root,'.runtime/backup-health-sql-'));const uploads=join(base,'uploads'),configuration=join(base,'configuration'),keyFile=join(base,'key.bin');
    mkdirSync(uploads);mkdirSync(configuration);writeFileSync(join(uploads,'cv.txt'),'PRIVATE_BACKUP_SQL_CV_CANARY');writeFileSync(join(configuration,'app.json'),'{}');writeFileSync(keyFile,randomBytes(32));bundle=join(base,'bundle');configFile=join(base,'monitor.json');
    const backup=createRequire(__filename)(resolve(__dirname,'../scripts/backup-bundle.cjs')).backup as (input:unknown)=>{manifestHash:string};
    manifestHash=backup({root,uploads,configuration,keyFile,secrets:[],output:bundle}).manifestHash;
    for(let n=0;n<63;n++){
      const id=randomUUID();ids.push(id);await db.query(`INSERT INTO backup_health_observations(id,eventKey,sourceId,sourceLabel,configurationHash,manifestHash,health,integrity,maxAgeMs,alertsJson)
        VALUES(@0,@1,@2,N'Fixture audit source',@3,@4,'failed','FAILED',86400000,N'[{"code":"BACKUP_INTEGRITY_FAILED","severity":"error"}]')`,[id,createHash('sha256').update(id).digest('hex'),seedSource,'a'.repeat(64),'b'.repeat(64)]);
    }
  },120000);
  afterAll(async()=>{await app?.close();if(db?.isInitialized)await db.destroy();});
  it('requires current authentication, Admin role and permission on all routes',async()=>{
    await api().get(route+'/history').expect(401);
    for(const endpoint of [route,route+'/history'])await api().get(endpoint).set('Authorization','Bearer '+intern).expect(403);
    await api().post(route+'/acknowledge').set('Authorization','Bearer '+intern).send({requestId:randomUUID(),observationId:ids[0],reason:'investigating'}).expect(403);
  });
  it('returns all63 SQL observations beyond50 with exact totals, filters and real pagination',async()=>{
    const seen=new Set<string>();for(let page=1;page<=3;page++){
      const response=await api().get(route+'/history').query({page,sourceId:seedSource}).set(auth()).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');expect(response.body).toMatchObject({total:63,page,pageSize:25});
      for(const row of response.body.items as Array<{id:string}>)seen.add(row.id);
      expect(JSON.stringify(response.body)).not.toMatch(/PRIVATE_BACKUP_SQL_CV_CANARY|key.bin|\.runtime/);
    }
    expect(seen.size).toBe(63);
    expect((await api().get(route+'/history').query({search:ids[0]}).set(auth()).expect(200)).body.total).toBe(1);
    expect((await api().get(route+'/history').query({search:"%' OR 1=1 --"}).set(auth()).expect(200)).body.total).toBe(0);
    await api().get(route+'/history').query({pageSize:101}).set(auth()).expect(400);
    await api().get(route+'/history').query({health:['failed','healthy']}).set(auth()).expect(400);
  });
  it('persists actual descriptor-verified native bundle results and deduplicates overlapping scans',async()=>{
    configure();const monitor=app.get(BackupHealthService);await Promise.all([monitor.scan(),monitor.scan()]);await monitor.scan();
    const response=await api().get(route+'/history').query({sourceId:monitorSource}).set(auth()).expect(200);
    expect(response.body.total).toBe(1);expect(response.body.items[0]).toMatchObject({health:'healthy',integrity:'VERIFIED',manifestHash,sqlArtifactIncluded:false,sqlRestore:'NOT VERIFIED',offHostCopy:'NOT VERIFIED'});
    expect(response.body.items[0].verifiedBytes).toBeGreaterThan(0);
  });
  it('records corruption as failed without changing or repairing files, with current-source latest pagination',async()=>{
    const file=join(bundle,'uploads/cv.txt');appendFileSync(file,'corruption');configure('Native integrity source after corruption');await app.get(BackupHealthService).scan();
    const response=await api().get(route+'/history').query({sourceId:monitorSource}).set(auth()).expect(200);
    expect(response.body.total).toBe(2);expect(response.body.items[0]).toMatchObject({health:'failed',integrity:'FAILED'});
    expect(response.body.items[0].alerts).toContainEqual({code:'BACKUP_INTEGRITY_FAILED',severity:'error'});
    const latest=await api().get(route).query({pageSize:10}).set(auth()).expect(200);expect(latest.body.total).toBe(2);
  });
  it('acknowledges exactly once with audit, detects conflicting intent and never changes measured health',async()=>{
    const body={requestId:randomUUID(),observationId:ids[0],reason:'investigating'};
    await Promise.all([api().post(route+'/acknowledge').set(auth()).send(body).expect(201),api().post(route+'/acknowledge').set(auth()).send(body).expect(201)]);
    const [counts]=await db.query("SELECT (SELECT COUNT(*) FROM backup_health_acknowledgements WHERE requestId=@0) acknowledgements,(SELECT COUNT(*) FROM audit_logs WHERE action='backup.health.acknowledge' AND targetId=CONVERT(varchar(36),@1)) audits",[body.requestId,ids[0]]);
    expect(counts).toEqual({acknowledgements:1,audits:1});
    await api().post(route+'/acknowledge').set(auth()).send({...body,reason:'maintenance'}).expect(409);
    const [row]=await db.query('SELECT health FROM backup_health_observations WHERE id=@0',[ids[0]]);expect(row.health).toBe('failed');
  });
  it('rejects locked actors and missing current settings permission even with a previously valid token',async()=>{
    await db.query("UPDATE users SET status='locked' WHERE id=@0",[actor]);
    try{await api().get(route+'/history').set(auth()).expect(401);await expect(app.get(BackupHealthService).acknowledge(actor,{requestId:randomUUID(),observationId:ids[0],reason:'investigating'})).rejects.toBeInstanceOf(ForbiddenException);}
    finally{await db.query("UPDATE users SET status='active' WHERE id=@0",[actor]);}
    const links:Array<{roleId:string;permissionId:string}>=await db.query("SELECT rp.roleId,rp.permissionId FROM role_permissions rp JOIN permissions p ON p.id=rp.permissionId WHERE p.code='settings.read'");
    await db.query("DELETE rp FROM role_permissions rp JOIN permissions p ON p.id=rp.permissionId WHERE p.code='settings.read'");
    try{await api().get(route+'/history').set(auth()).expect(403);}finally{for(const link of links)await db.query('INSERT INTO role_permissions(roleId,permissionId) VALUES(@0,@1)',[link.roleId,link.permissionId]);}
  });
  it('preserves all observations and acknowledgement history across a Backend restart',async()=>{
    const [before]=await db.query('SELECT COUNT(*) n FROM backup_health_observations');await app.close();await start();
    const response=await api().get(route+'/history').set(auth()).expect(200);expect(response.body.total).toBe(before.n);
    const prior=await api().get(route+'/history').query({search:ids[0]}).set(auth()).expect(200);expect(prior.body.items[0].acknowledgementCount).toBe(1);
  });
  it('guards migration rollback against deleting populated operational evidence',async()=>{
    const q=db.createQueryRunner();await q.connect();await q.startTransaction();
    try{await expect(new CreateBackupHealthHistory1796575500000().down(q)).rejects.toThrow('Preserve backup history');}finally{await q.rollbackTransaction();await q.release();}
    const [rows]=await db.query('SELECT COUNT(*) n FROM backup_health_observations');expect(rows.n).toBeGreaterThan(63);
  });
});
