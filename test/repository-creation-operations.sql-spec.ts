import { randomUUID } from 'node:crypto';
import { INestApplication,ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import request from 'supertest';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { GithubApiError,GithubClient } from '../src/github/github-client';
import { sealToken } from '../src/github/github-security';
import { TrackRepositoryCreationOutcome1796376000000 } from '../src/database/migrations/1796376000000-TrackRepositoryCreationOutcome';
import { confirmRepositoryCreation } from '../src/github/repository-creation-state';
import { ConfigService } from '@nestjs/config';
import { GithubRepositorySyncService } from '../src/github/github-repository-sync.service';
import { GithubRepositoriesService } from '../src/github/github-repositories.service';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { DomainWorkerOperations } from '../src/operations/domain-worker-operations.service';

describe('Explicit Admin repository creation resolution: SQL CAS/audit, readback only',()=>{
 let app:INestApplication,db:DataSource,actor:string,admin:string,intern:string;
 const key=Buffer.alloc(32,23).toString('base64');let mode:'absent'|'found'|'offline'='absent';
 const calls:Array<{path:string;method:string}>=[];
 const fake={call:jest.fn(async(path:string,_token:string,method='GET')=>{calls.push({path,method});if(method!=='GET')throw Error('Real or fake mutation forbidden in resolution');if(mode==='offline')throw new GithubApiError(503);if(mode==='absent')throw new GithubApiError(404);return {id:123,owner:{id:1,login:'fixture-owner'}};})};
 beforeAll(async()=>{
  if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME??''))throw Error('Owned isolated SQL required');
  process.env.GITHUB_TOKEN_ENCRYPTION_KEY=key;
  const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(GithubClient).useValue(fake).compile();app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
  db=app.get(DataSource);await ensureRbac(db);
  const tokens:string[]=[];for(const role of ['admin','intern']){const id=randomUUID();if(role==='admin')actor=id;await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Creation operator fixture','not-a-login','active')",[id,id+'@fixture.invalid']);await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1',[id,role]);tokens.push(app.get(JwtService).sign({sub:id,av:0}));}[admin,intern]=tokens;
  await db.query("INSERT INTO github_connections(userId,githubUserId,login,tokenCiphertext,scopes) VALUES(@0,1,'fixture-owner',@1,'read:user public_repo')",[actor,sealToken('synthetic-not-live-token',key,actor.toLowerCase())]);
 },120000);
 afterAll(async()=>{await app?.close();});
 beforeEach(()=>{mode='absent';calls.length=0;fake.call.mockClear();});
 async function repository(){const id=randomUUID();await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Creation fixture','active',@1,SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[id,actor]);await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,status,leaseId) VALUES(@0,@1,1,'fixture-owner',@2,'failed',NEWID())",[id,actor,'fixture-'+id]);return id;}
 const route=(id:string)=>'/api/v1/admin/repository-creation/'+id;
 const read=(id:string)=>request(app.getHttpServer()).get(route(id)).auth(admin,{type:'bearer'});
 async function intent(id:string){const detail=await read(id).expect(200);return {action:'authorize_new_attempt',requestId:randomUUID(),version:detail.body.repository.version,reason:'Đã kiểm tra trạng thái ngoài hệ thống và chấp nhận nguy cơ còn lại.',acknowledgeUnknownOutcome:true};}
 const authorize=(id:string,body:object)=>request(app.getHttpServer()).post(route(id)+'/authorize').auth(admin,{type:'bearer'}).send(body);
 it('round-trips unused metadata with guarded rollback before any history is created',async()=>{
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();try{const migration=new TrackRepositoryCreationOutcome1796376000000();await migration.down(runner);await migration.up(runner);await runner.commitTransaction();}catch(error){await runner.rollbackTransaction();throw error;}finally{await runner.release();}
 });
 it('requires authentication, current Admin authority and explicit strict acknowledged intent before readback',async()=>{
  const id=await repository(),body=await intent(id);
  await request(app.getHttpServer()).get(route(id)).expect(401);await request(app.getHttpServer()).get(route(id)).auth(intern,{type:'bearer'}).expect(403);
  await request(app.getHttpServer()).post(route(id)+'/authorize').auth(intern,{type:'bearer'}).send(body).expect(403);
  await authorize(id,{...body,acknowledgeUnknownOutcome:false}).expect(400);await authorize(id,{...body,payload:{replay:true}}).expect(400);expect(calls).toHaveLength(0);
  const detail=await read(id).expect(200);expect(detail.body.repository).toMatchObject({creationState:'legacy_unknown',canAuthorize:true});expect(detail.body.attempts.total).toBe(0);expect(JSON.stringify(detail.body)).not.toMatch(/leaseId|tokenCiphertext|synthetic-not-live-token/);expect(detail.headers['cache-control']).toBe('no-store');
  const registry=await request(app.getHttpServer()).get('/api/v1/admin/ai-operations/jobs').query({source:'repository_creation',id}).auth(admin,{type:'bearer'}).expect(200);expect(registry.body.total).toBe(1);expect(registry.body.items[0]).toMatchObject({source:'repository_creation',status:'legacy_unknown',createdAt:null});expect(registry.body.items[0].id.toLowerCase()).toBe(id.toLowerCase());
 });
 it('replays one concurrent exact command and one audit, fences the previous worker, and never performs POST',async()=>{
  const id=await repository(),body=await intent(id),[before]=await db.query('SELECT leaseId FROM session_repositories WHERE sessionId=@0',[id]);
  const replies=await Promise.all([authorize(id,body),authorize(id,body)]);expect(replies.map(reply=>reply.status)).toEqual([201,201]);expect(replies[0].body).toEqual(replies[1].body);expect(replies[0].body).toMatchObject({authorizedNextAttempt:true,automaticDispatchPerformed:false});
  const count=calls.length;await authorize(id,body).expect(201);expect(calls).toHaveLength(count);await authorize(id,{...body,reason:'Một ý định khác không được dùng lại mã.'}).expect(409);
  const [after]=await db.query('SELECT creationState,creationRetryCount,leaseId FROM session_repositories WHERE sessionId=@0',[id]);expect(after.creationState).toBe('unattempted');expect(after.creationRetryCount).toBe(0);expect(after.leaseId).not.toBe(before.leaseId);expect(calls.every(call=>call.method==='GET')).toBe(true);
  await expect(confirmRepositoryCreation(db,id,before.leaseId,{id:123,owner:{login:'fixture-owner'},name:'fixture-'+id,default_branch:'main'})).rejects.toMatchObject({status:409});
  const [audit]=await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='github.repository_creation.authorized' AND targetId=@0",[id]);expect(audit.n).toBe(1);await authorize(id,{...body,requestId:randomUUID()}).expect(409);
 });
 it('refuses visible repositories, unavailable readback and an active creation lease',async()=>{
  const id=await repository(),body=await intent(id);mode='found';await authorize(id,body).expect(409);mode='offline';await authorize(id,body).expect(503);
  await db.query("UPDATE session_repositories SET status='provisioning',creationState='dispatching',updatedAt=SYSUTCDATETIME() WHERE sessionId=@0",[id]);const current=await intent(id);mode='absent';calls.length=0;await authorize(id,current).expect(409);expect(calls).toHaveLength(0);
 });
 it('rolls authorization, fencing and command receipt back when atomic audit fails',async()=>{
  const id=await repository(),body=await intent(id),[before]=await db.query('SELECT leaseId FROM session_repositories WHERE sessionId=@0',[id]);
  await db.query("CREATE TRIGGER dbo.creation_authorization_audit_failure ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='github.repository_creation.authorized') THROW 51000,'Synthetic creation audit failure',1; END");
  try{await authorize(id,body).expect(500);}finally{await db.query('DROP TRIGGER dbo.creation_authorization_audit_failure');}
  const [after]=await db.query('SELECT creationState,leaseId FROM session_repositories WHERE sessionId=@0',[id]);expect(after).toEqual({creationState:'legacy_unknown',leaseId:before.leaseId});expect((await db.query('SELECT COUNT(*) n FROM repository_creation_commands WHERE requestId=@0',[body.requestId]))[0].n).toBe(0);
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();try{await expect(new TrackRepositoryCreationOutcome1796376000000().down(runner)).rejects.toThrow('Preserve repository creation history');}finally{await runner.rollbackTransaction();await runner.release();}
 });
 it('persists repository-sync queue and worker controls across restart without replaying legacy creation', async () => {
  const id = await repository();
  await db.query("UPDATE internship_sessions SET status='completed' WHERE id<>@0", [id]);
  await db.query('INSERT INTO github_repository_account(id,userId,githubUserId,configuredBy) VALUES(1,@0,1,@0)', [actor]);
  const operations = app.get(DomainWorkerOperations), config = app.get(ConfigService);
  await operations.command(actor, { action: 'pause', queue: 'repository_sync', version: 0, requestId: randomUUID() });
  await app.get(GithubRepositorySyncService).tick(); expect(calls).toHaveLength(0);
  const controls = new DomainWorkers(db, config);
  const replacement = new GithubRepositorySyncService(db, app.get(GithubRepositoriesService), config, controls);
  try {
   await replacement.tick(); expect(calls).toHaveLength(0);
   await operations.command(actor, { action: 'resume', queue: 'repository_sync', version: 1, requestId: randomUUID() });
   const [worker] = await db.query("SELECT id,version FROM domain_workers WHERE instanceId=@0 AND queueKey='repository_sync'", [controls.instanceId]);
   await operations.command(actor, { action: 'suspend_worker', queue: 'repository_sync', workerId: worker.id, version: worker.version, requestId: randomUUID() });
   await replacement.tick(); expect(calls).toHaveLength(0);
   await operations.command(actor, { action: 'resume_worker', queue: 'repository_sync', workerId: worker.id, version: worker.version + 1, requestId: randomUUID() });
   await replacement.tick(); expect(calls.length).toBeGreaterThan(0); expect(calls.every(call => call.method === 'GET')).toBe(true);
   expect((await db.query('SELECT creationState FROM session_repositories WHERE sessionId=@0', [id]))[0].creationState).toBe('legacy_unknown');
   expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='domain.worker.control' AND targetId='repository_sync'"))[0].n).toBe(4);
  } finally { await replacement.onModuleDestroy(); }
 });
});
