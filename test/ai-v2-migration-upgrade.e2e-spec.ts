import {randomUUID}from'node:crypto';
import {DataSource}from'typeorm';
import source from'../src/database/data-source';
import {AddMentorGenerationOrdering1795996800200}from'../src/database/migrations/1795996800200-AddMentorGenerationOrdering';

/** Runs separately on a fresh synthetic DB; validates old rows before V2 expansion. */
describe('V2 additive migration and previous-client rollback compatibility',()=>{
 let db:DataSource;
 const actor=randomUUID(),conversation=randomUUID(),message=randomUUID();
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_HOST!=='127.0.0.1'||source.options.type!=='mssql')throw Error('Disposable SQL only');
  const migrations=source.options.migrations as Array<{new():object;readonly name:string}>,before=migrations.filter(x=>!/(?:1795996800[1-4]00)$/.test(x.name));
  db=new DataSource({...source.options,database:name,migrations:before,synchronize:false,logging:false});await db.initialize();
  if((await db.query("SELECT COUNT(*) n FROM sys.tables WHERE name='ai_executions'"))[0].n!==0)throw Error('Fresh pre-V2 fixture required. Run this suite alone.');
  await db.runMigrations({transaction:'all'});
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Legacy synthetic',N'not-an-authentication-hash','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO ai_mentor_conversations(id,userId,title,status) VALUES(@0,@1,N'Legacy title','active')",[conversation,actor]);
  await db.query("INSERT INTO ai_mentor_messages(id,conversationId,role,content) VALUES(@0,@1,'user',N'Legacy synthetic content')",[message,conversation]);
  await db.destroy();db=new DataSource({...source.options,database:name,synchronize:false,logging:false});await db.initialize();
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it('upgrades retained rows, preserves old SQL clients and supports flag-off rollback without losing identities',async()=>{
  expect(await db.runMigrations({transaction:'all'})).toHaveLength(4);
  expect((await db.query('SELECT role,content,messageSeq FROM ai_mentor_messages WHERE id=@0',[message]))[0]).toMatchObject({role:'user',content:'Legacy synthetic content',messageSeq:null});
  const later=randomUUID();await db.query("INSERT INTO ai_mentor_messages(id,conversationId,role,content) VALUES(@0,@1,'assistant',N'Old client remains compatible')",[later,conversation]);
  const q=db.createQueryRunner();await q.connect();try{await expect(new AddMentorGenerationOrdering1795996800200().down(q)).rejects.toThrow('disable AI_MENTOR_ORDERING_ENABLED');}finally{await q.release();}
  expect((await db.query('SELECT COUNT(*) n FROM ai_mentor_messages WHERE conversationId=@0',[conversation]))[0].n).toBe(2);
  expect((await db.showMigrations())).toBe(false);
 });
});
