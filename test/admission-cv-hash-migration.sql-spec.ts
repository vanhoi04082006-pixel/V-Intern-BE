import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { SnapshotAdmissionCvHash1796530800000 } from '../src/database/migrations/1796530800000-SnapshotAdmissionCvHash';

describe('Admission CV hash snapshot — isolated migration/data preservation', () => {
 let db:DataSource,actor:string,round:string,slot:string,baseline:string;
 const admissions:string[]=[],known='a'.repeat(64);
 const identities=async()=>createHash('sha256').update(JSON.stringify(await db.query('SELECT id,email,username,passwordHash,status,authVersion FROM users ORDER BY id'))).digest('hex');
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'',registry=source.options.migrations;
  if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql'||!Array.isArray(registry))throw Error('Fresh isolated SQL required');
  const index=registry.indexOf(SnapshotAdmissionCvHash1796530800000);if(index<0)throw Error('Snapshot migration must be registered');
  db=new DataSource({...source.options,database,migrations:registry.slice(0,index),logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
  actor=randomUUID();round=randomUUID();slot=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Protected snapshot fixture','unchanged-snapshot-hash','active')",[actor,actor+'@fixture.invalid']);
  baseline=await identities();
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,opensAt,closesAt) VALUES(@0,@1,N'Hash migration fixture',SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
  await db.query("INSERT INTO interview_slots(id,roundId,roleCode,startsAt,endsAt,timezone,capacity,minimumPreparationMinutes,credentialsLeadMinutes) VALUES(@0,@1,'frontend',SYSUTCDATETIME(),DATEADD(minute,30,SYSUTCDATETIME()),'UTC',10,60,30)",[slot,round]);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it('round-trips unused additive metadata without changing existing accounts',async()=>{
  const q=db.createQueryRunner();await q.connect();await q.startTransaction();try{const migration=new SnapshotAdmissionCvHash1796530800000();await migration.up(q);await migration.down(q);await q.commitTransaction();}catch(error){await q.rollbackTransaction();throw error;}finally{await q.release();}
  expect((await db.query("SELECT COL_LENGTH('dbo.interview_admissions','cvFileSha256') n"))[0].n).toBeNull();expect(await identities()).toBe(baseline);
 });
 it('backfills only an exact retained file identity and never invents a historical hash',async()=>{
  for(const kind of ['matching','replaced','unknown','no_file']){
   const application=randomUUID(),fileId=randomUUID(),booking=randomUUID(),admittedFile=kind==='replaced'?randomUUID():kind==='no_file'?null:fileId;admissions.push(booking);
   await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,userId,fileId,fileSha256) VALUES(@0,@1,@2,N'Hash fixture','cv-consent-v1',SYSUTCDATETIME(),@3,@4,@5)",[application,round,application+'@fixture.invalid',actor,fileId,kind==='unknown'?null:known.toUpperCase()]);
   await db.query('INSERT INTO interview_bookings(id,applicationId,slotId) VALUES(@0,@1,@2)',[booking,application,slot]);
   await db.query("INSERT INTO interview_admissions(bookingId,bookingVersion,applicationId,userId,slotId,roleCode,startsAt,endsAt,noShowAt,cvRevision,cvFileId,cvFileFormat) VALUES(@0,1,@1,@2,@3,'frontend',SYSUTCDATETIME(),DATEADD(minute,30,SYSUTCDATETIME()),SYSUTCDATETIME(),1,@4,'pdf')",[booking,application,actor,slot,admittedFile]);
  }
  const before=await db.query('SELECT bookingId,bookingVersion,applicationId,cvRevision,cvFileId,noShowAt FROM interview_admissions ORDER BY bookingId');
  const q=db.createQueryRunner();await q.connect();await q.startTransaction();try{await new SnapshotAdmissionCvHash1796530800000().up(q);await q.commitTransaction();}catch(error){await q.rollbackTransaction();throw error;}finally{await q.release();}
  const values=await Promise.all(admissions.map(async id=>(await db.query('SELECT cvFileSha256 value FROM interview_admissions WHERE bookingId=@0',[id]))[0].value));
  expect(values).toEqual([known,null,null,null]);expect(await db.query('SELECT bookingId,bookingVersion,applicationId,cvRevision,cvFileId,noShowAt FROM interview_admissions ORDER BY bookingId')).toEqual(before);expect(await identities()).toBe(baseline);
 });
 it.each(['short','G'.repeat(64),'A'.repeat(64)])('rejects malformed snapshot hash %s',async bad=>{
  await expect(db.query('UPDATE interview_admissions SET cvFileSha256=@1 WHERE bookingId=@0',[admissions[1],bad])).rejects.toThrow();expect((await db.query('SELECT cvFileSha256 value FROM interview_admissions WHERE bookingId=@0',[admissions[1]]))[0].value).toBeNull();
 });
 it('retains the admitted hash after the application file/revision changes and denies destructive rollback',async()=>{
  await db.query('UPDATE a SET fileId=NEWID(),fileSha256=@1,revision=revision+1 FROM cv_applications a JOIN interview_admissions i ON i.applicationId=a.id WHERE i.bookingId=@0',[admissions[0],'b'.repeat(64)]);
  expect((await db.query('SELECT cvFileSha256 value FROM interview_admissions WHERE bookingId=@0',[admissions[0]]))[0].value).toBe(known);
  const q=db.createQueryRunner();await q.connect();await q.startTransaction();try{await expect(new SnapshotAdmissionCvHash1796530800000().down(q)).rejects.toThrow('Preserve admitted CV hash snapshots');}finally{await q.rollbackTransaction();await q.release();}expect(await identities()).toBe(baseline);
 });
});
