import { randomUUID } from 'node:crypto';
import { createServer, Socket } from 'node:net';
import { hash } from 'bcryptjs';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { CommunicationsService } from '../src/communications/communications.service';
import { MailTransport } from '../src/communications/mail-transport';
import { DomainWorkers } from '../src/operations/domain-workers.service';

describe('Mail operational control retains outbox authority and unknown SMTP outcomes',()=>{
 let db:DataSource,app:INestApplication,admin:string,actor:string,mail:CommunicationsService,workers:DomainWorkers;
 let send:jest.SpyInstance;
 const key=Buffer.alloc(32,17).toString('base64');
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql')throw Error('Owned isolated SQL required');
  Object.assign(process.env,{NODE_ENV:'test',AI_PROVIDER:'mock',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{}',AI_EXECUTION_MODE:'off',APPLICATION_WORKER_ENABLED:'false',MAIL_WORKER_ENABLED:'false',MAIL_ENCRYPTION_KEY:key,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004',SMTP_HOST:'',SMTP_FROM:'',SMTP_USER:'',SMTP_PASSWORD:'',OLLAMA_GLOBAL_CONCURRENCY:'1',OLLAMA_MODEL_CONCURRENCY:'1',OLLAMA_FEATURE_CONCURRENCY:'1',OLLAMA_QUEUE_LIMIT:'25',OLLAMA_ADMISSION_TIMEOUT_MS:'5000'});
  db=new DataSource({...source.options,database,logging:false});await db.initialize();await ensureRbac(db);
  const module=await Test.createTestingModule({imports:[AppModule]}).compile();app=module.createNestApplication({logger:false});app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
  actor=randomUUID();const email=actor+'@fixture.invalid',password='Mail-Worker-Fixture-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Mail worker operator',@2,'active')",[actor,email,await hash(password,10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
  const login=await request(app.getHttpServer()).post('/api/v1/auth/login').send({email,password}).expect(200);admin=login.body.accessToken;
  mail=app.get(CommunicationsService);workers=app.get(DomainWorkers);await workers.heartbeat();
  jest.spyOn(app.get(MailTransport),'configured').mockReturnValue(true);send=jest.spyOn(app.get(MailTransport),'send').mockResolvedValue({status:'accepted',code:'SMTP_ACCEPTED'});
 },120000);
 afterAll(async()=>{jest.restoreAllMocks();await app?.close();if(db?.isInitialized)await db.destroy();});
 const row=async(id:string)=>(await db.query('SELECT * FROM mail_outbox WHERE id=@0',[id]))[0];
 async function enqueue(service=mail){const [clock]=await db.query('SELECT SYSUTCDATETIME() now');return service.enqueue({eventKey:randomUUID(),to:'synthetic@fixture.invalid',content:{kind:'schedule',name:'Synthetic candidate',role:'Backend',when:'Fixture time',ctaPath:'/login'},availableAt:new Date(clock.now.getTime()-1000),expiresAt:new Date(clock.now.getTime()+3600000)});}
 async function command(action:'pause'|'resume'|'suspend_worker'|'resume_worker',workerId?:string){
  const [state]=await db.query(workerId?'SELECT version FROM domain_workers WHERE id=@0':"SELECT version FROM domain_queue_controls WHERE queueKey='mail'",workerId?[workerId]:[]);
  return request(app.getHttpServer()).post('/api/v1/admin/domain-operations/control').set('Authorization','Bearer '+admin).send({action,queue:'mail',requestId:randomUUID(),version:state.version,...(workerId?{workerId}:{})}).expect(201);
 }
 it('pauses new sends while retaining privacy expiry and marking crashed sends uncertain; restart preserves pause',async()=>{
  const pending=await enqueue(),crashed=await enqueue(),expired=await enqueue();
  await db.query("UPDATE mail_outbox SET status='sending',leaseToken=NEWID(),leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0",[crashed]);
  await db.query('UPDATE mail_outbox SET expiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[expired]);
  await command('pause');expect(await mail.tick()).toBe(0);expect(send).not.toHaveBeenCalled();
  expect(await row(pending)).toMatchObject({status:'pending',attempts:0});expect(await row(crashed)).toMatchObject({status:'uncertain',lastCode:'LEASE_EXPIRED',attempts:0});expect(await row(expired)).toMatchObject({status:'expired',sealedPayload:null});
  const restarted=new CommunicationsService(db,app.get(ConfigService),app.get(MailTransport));expect(await restarted.tick()).toBe(0);await restarted.onModuleDestroy();
  await command('resume');expect(await mail.tick()).toBe(1);expect(send).toHaveBeenCalledTimes(1);expect(await row(crashed)).toHaveProperty('status','uncertain');
 });
 it('suspends one mail worker without enabling disabled polling or offering an unsupported global limit',async()=>{
  const workerId=workers.register('mail',false,1),id=await enqueue();await command('suspend_worker',workerId);await workers.heartbeat();
  expect(await mail.tick()).toBe(0);expect(await row(id)).toMatchObject({status:'pending',attempts:0});
  const [observation]=await db.query('SELECT enabled,suspended FROM domain_workers WHERE id=@0',[workerId]);expect(observation).toEqual({enabled:false,suspended:true});
  const [control]=await db.query("SELECT version FROM domain_queue_controls WHERE queueKey='mail'");
  await request(app.getHttpServer()).post('/api/v1/admin/domain-operations/control').set('Authorization','Bearer '+admin).send({action:'concurrency',queue:'mail',requestId:randomUUID(),version:control.version,limit:2}).expect(409);
  await command('resume_worker',workerId);expect(await mail.tick()).toBe(1);expect(await row(id)).toHaveProperty('status','accepted');
 });
 it('drains an already claimed send during shutdown and never claims another after stopping',async()=>{
  const transport=app.get(MailTransport),peer=new DomainWorkers(db,app.get(ConfigService)),service=new CommunicationsService(db,app.get(ConfigService),transport,peer),id=await enqueue(service);
  let entered!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
  send.mockImplementationOnce(async()=>{entered();await hold;return {status:'accepted',code:'SMTP_ACCEPTED'};});
  const running=service.tick();let stopped=false,shutdown:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try{
   await Promise.race([started,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Send not reached')),5000);})]);
   await command('pause');shutdown=service.onModuleDestroy().then(()=>{stopped=true;});await new Promise<void>(resolve=>setImmediate(resolve));expect(stopped).toBe(false);expect(await service.tick()).toBe(0);
   release();expect(await running).toBe(1);await shutdown;expect(await row(id)).toMatchObject({status:'accepted',leaseToken:null});
   const receipts=await db.query('SELECT outcome FROM mail_receipts WHERE mailId=@0',[id]);expect(receipts).toEqual([{outcome:'accepted'}]);
  }finally{release();if(timer)clearTimeout(timer);await running;await shutdown;await peer.onModuleDestroy();await command('resume');}
 });
 it('preserves actual SMTP DATA interruption as uncertain across worker restart without another transmission',async()=>{
  const sockets=new Set<Socket>();let deliveries=0;
  const server=createServer(socket=>{
   sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>undefined);socket.write('220 local qualification SMTP\r\n');let buffer='',data=false;
   socket.on('data',bytes=>{buffer+=bytes.toString();let at:number;while((at=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+2);if(data){if(line==='.'){deliveries++;socket.destroy();return;}}else if(line.startsWith('EHLO'))socket.write('250-localhost\r\n250 8BITMIME\r\n');else if(line==='DATA'){data=true;socket.write('354 fixture data\r\n');}else socket.write('250 ok\r\n');}});
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const config=new ConfigService({NODE_ENV:'test',MAIL_WORKER_ENABLED:'false',MAIL_ENCRYPTION_KEY:key,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004',SMTP_HOST:'127.0.0.1',SMTP_PORT:(server.address() as {port:number}).port,SMTP_FROM:'fixture@fixture.invalid',SMTP_USER:'',SMTP_PASSWORD:'',SMTP_SECURE:'false',SMTP_DEV_ALLOW_PLAIN:'true'});
  const transport=new MailTransport(config),service=new CommunicationsService(db,config,transport),id=await enqueue(service);
  try{
   expect(await service.tick()).toBe(1);expect(await row(id)).toMatchObject({status:'uncertain',lastCode:'SMTP_ACCEPTANCE_UNKNOWN',attempts:1});expect(deliveries).toBe(1);
   expect(await service.tick()).toBe(0);const restarted=new CommunicationsService(db,config,new MailTransport(config));expect(await restarted.tick()).toBe(0);await restarted.onModuleDestroy();expect(deliveries).toBe(1);await expect(service.resend(id)).rejects.toThrow();
   const receipts=await db.query('SELECT outcome,code FROM mail_receipts WHERE mailId=@0',[id]);expect(receipts).toEqual([{outcome:'uncertain',code:'SMTP_ACCEPTANCE_UNKNOWN'}]);
  }finally{await service.onModuleDestroy();for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });
 it('recovers an actual refused pre-connection endpoint with bounded backoff and exactly one accepted transmission',async()=>{
  const sockets=new Set<Socket>();let deliveries=0;
  const server=createServer(socket=>{
   sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>undefined);socket.write('220 local qualification SMTP\r\n');let buffer='',data=false;
   socket.on('data',bytes=>{buffer+=bytes.toString();let at:number;while((at=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+2);if(data){if(line==='.'){deliveries++;data=false;socket.write('250 accepted locally\r\n');}}else if(line.startsWith('EHLO'))socket.write('250-localhost\r\n250 8BITMIME\r\n');else if(line==='DATA'){data=true;socket.write('354 fixture data\r\n');}else if(line==='QUIT')socket.end('221 bye\r\n');else socket.write('250 ok\r\n');}});
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;await new Promise<void>(resolve=>server.close(()=>resolve()));
  const config=new ConfigService({NODE_ENV:'test',MAIL_WORKER_ENABLED:'false',MAIL_ENCRYPTION_KEY:key,PUBLIC_WEB_ORIGIN:'http://127.0.0.1:3004',SMTP_HOST:'127.0.0.1',SMTP_PORT:port,SMTP_FROM:'fixture@fixture.invalid',SMTP_USER:'',SMTP_PASSWORD:'',SMTP_SECURE:'false',SMTP_DEV_ALLOW_PLAIN:'true'});
  const service=new CommunicationsService(db,config,new MailTransport(config)),id=await enqueue(service);
  try{
   expect(await service.tick()).toBe(1);expect(await row(id)).toMatchObject({status:'pending',attempts:1,lastCode:'SMTP_CONNECT_FAILED'});expect(deliveries).toBe(0);
   expect(await service.tick()).toBe(0);expect(await row(id)).toHaveProperty('attempts',1);
   await new Promise<void>(resolve=>server.listen(port,'127.0.0.1',resolve));const [clock]=await db.query('SELECT SYSUTCDATETIME() now');
   expect(await service.tick(new Date(clock.now.getTime()+61000))).toBe(1);expect(await row(id)).toMatchObject({status:'accepted',attempts:2});expect(deliveries).toBe(1);
   const receipts=await db.query('SELECT outcome FROM mail_receipts WHERE mailId=@0 ORDER BY attempt',[id]);expect(receipts).toEqual([{outcome:'pending'},{outcome:'accepted'}]);
  }finally{await service.onModuleDestroy();for(const socket of sockets)socket.destroy();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });
});
