import { randomBytes,randomUUID,createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
const {backup,verify,restore}=createRequire(__filename)('../scripts/backup-bundle.cjs');

describe('SQL + uploads + configuration + encrypted secrets isolated restore',()=>{
 let db:DataSource;
 const storage=resolve(__dirname,'../..'),fixture=mkdtempSync(join(storage,'.runtime','dr-qualification-'));
 const uploads=join(fixture,'uploads'),configuration=join(fixture,'configuration'),keyFile=join(fixture,'offline-key.bin'),secretFile=join(fixture,'private.env');
 beforeAll(async()=>{
  const name=process.env.E2E_DB_NAME??'';
  if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||source.options.type!=='mssql')throw Error('Fresh isolated SQL required');
  db=new DataSource({...source.options,database:name,logging:false});await db.initialize();
 });
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it('takes CHECKSUM SQL backup, fully checks isolated restored SQL, then verifies file/hash/secrets consistency',async()=>{
  const instance=process.env.LOCAL_AI_E2E_OPERATOR_INSTANCE;
  if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(instance??''))throw Error('Explicit local SQL operator required');
  mkdirSync(uploads);mkdirSync(configuration);writeFileSync(keyFile,randomBytes(32));writeFileSync(secretFile,'DR_FIXTURE_SECRET=synthetic-only');writeFileSync(join(configuration,'release.json'),'{"synthetic":true}');
  const actor=randomUUID(),round=randomUUID(),application=randomUUID(),fileId=randomUUID(),bytes=Buffer.from('Synthetic private CV used for hash consistency only'),sha=createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(uploads,fileId),bytes);
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'DR fixture','not-a-login-hash','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'DR fixture','draft',SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[round,actor]);
  await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,fileId,fileSha256) VALUES(@0,@1,@2,N'DR fixture','cv-consent-v1',SYSUTCDATETIME(),@3,@4)",[application,round,application+'@fixture.invalid',fileId,sha]);
  const restoreName='VIntern_RestoreTest_'+Date.now(),sqlFolder=join(fixture,'sql');
  const began=Date.now();
  const output=execFileSync('pwsh',['-NoProfile','-File',join(__dirname,'../deploy/windows/Backup-VInternSql.ps1'),'-ServerInstance',instance!,'-Database',process.env.E2E_DB_NAME!,'-BackupDirectory',sqlFolder,'-RestoreTestDatabase',restoreName,'-FullCheck','-TrustServerCertificate'],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:65536});
  const sqlReport=JSON.parse(output.trim());
  expect(sqlReport).toMatchObject({status:'VERIFIED',restoreCheckDb:'VERIFIED',checkDbMode:'FULL'});
  const bundle=join(fixture,'bundle'),result=backup({root:storage,output:bundle,uploads,configuration,secrets:[secretFile],keyFile,sqlBackup:sqlReport.backup});
  expect(verify({root:storage,bundle,expectedManifestHash:result.manifestHash}).sqlIncluded).toBe(true);
  const target=join(fixture,'restore-files');restore({root:storage,bundle,target,keyFile,expectedManifestHash:result.manifestHash});
  const [reference]=await db.query(`SELECT fileId,fileSha256 FROM [${restoreName}].dbo.cv_applications WHERE id=@0`,[application]);
  expect(reference.fileId.toLowerCase()).toBe(fileId);
  expect(createHash('sha256').update(readFileSync(join(target,'uploads',reference.fileId.toLowerCase()))).digest('hex')).toBe(reference.fileSha256);
  expect(createHash('sha256').update(readFileSync(join(target,'database','database.bak'))).digest('hex')).toBe(sqlReport.sha256);
  expect(readFileSync(join(target,'secrets','0','private.env'),'utf8')).toBe('DR_FIXTURE_SECRET=synthetic-only');
  writeFileSync(join(fixture,'qualification.json'),JSON.stringify({status:'VERIFIED',scope:'Synthetic SQL FULL CHECKDB restore and CV file hash consistency; local only, not off-host/RPO/RTO acceptance',sourceDatabase:process.env.E2E_DB_NAME,restoreDatabase:restoreName,elapsedMs:Date.now()-began,manifestHash:result.manifestHash,sqlReport},null,2));
  // Retain this restored fixture and its evidence; never reuse/drop an existing database.
 },200000);
});
