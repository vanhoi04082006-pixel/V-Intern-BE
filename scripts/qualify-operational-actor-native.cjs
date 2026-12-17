/* Real SQL cases shared with Jest. Seeds only an empty, verified disposable CI fixture after full backup. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const {validateTarget,sameDatabaseName}=require('./qualify-operational-actor.cjs'),{validateFiles}=require('./archive-owned-sql-fixtures.cjs');
function checkEmptyFixture(config,metadata){
 if(config.fixtureMode!=='empty-owned-ci')throw Error('Explicit synthetic fixture seeding mode required');
 if(metadata.users!==0||metadata.activeSessions!==0)throw Error('Empty inactive owned fixture required');
 if(!Number.isFinite(metadata.dataFreeBytes)||metadata.dataFreeBytes<1048576||!Number.isFinite(metadata.logFreeBytes)||metadata.logFreeBytes<1048576)throw Error('SAFE_STOP_FIXTURE_SQL_SPACE');
}
function checkActualTarget(original,operator,actual,files){
 for(const value of [original,operator,actual])assert.ok(['machine','instance','brokerGuid'].every(key=>typeof value[key]==='string'&&value[key].length>0)&&Number.isSafeInteger(value.databaseId)&&value.databaseId>0,'Complete SQL target identity required');
 const identity=value=>[value.machine?.toLowerCase(),value.instance?.toLowerCase(),value.databaseId,value.brokerGuid?.toLowerCase()];
 const layout=rows=>rows.map(row=>[path.resolve(row.physical_name).toLowerCase(),row.type,row.bytes]).sort((a,b)=>a[0].localeCompare(b[0]));
 assert.deepEqual(identity(operator),identity(original),'Operator target changed after preflight');
 assert.deepEqual(identity(actual),identity(original),'Application connection must use the exact verified SQL instance/database');
 const expected=Array.isArray(original.files)?original.files:JSON.parse(original.files);
 assert.deepEqual(layout(files),layout(expected),'Application connection must use the exact backed fixture file set');
 assert.deepEqual(layout(Array.isArray(operator.files)?operator.files:JSON.parse(operator.files)),layout(expected),'Operator fixture files changed');
 assert.ok(Number.isSafeInteger(operator.ownedSessions)&&operator.ownedSessions>=1&&operator.ownedSessions<=2,'Operator must observe the actual app pool nonce on this database');
}
async function qualifyNative(config){
 const target=validateTarget(config),report={scope:'Five exact shared SQL authority cases; real committed synthetic fixtures and SQL contention; not full Backend/SQL/E2E qualification',status:'NOT VERIFIED',database:config.database,originalOwnership:target.owned,originalBackup:target.preserved,startedAt:new Date().toISOString(),cases:[],fixtureDisposition:'retained',primaryMutations:0,fixtureSeedingMayHaveCommitted:false};
 let db;const save=()=>fs.writeFileSync(target.output,JSON.stringify(report,null,2));fs.mkdirSync(path.dirname(target.output),{recursive:true});save();
 try{
  const applicationName='VIntern.NativeAuthority.'+randomUUID();
  const readMetadata=()=>{const raw=execFileSync('sqlcmd',['-S',config.instance,'-E','-C','-d',config.database,'-b','-l','5','-t','5','-y','0','-w','65535','-Q',`SET NOCOUNT ON; SELECT
   CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) machine,
   COALESCE(CONVERT(nvarchar(128),SERVERPROPERTY('InstanceName')),N'MSSQLSERVER') instance,
   DB_ID() databaseId,CONVERT(nvarchar(36),(SELECT service_broker_guid FROM sys.databases WHERE database_id=DB_ID())) brokerGuid,
   (SELECT COUNT(*) FROM users) users,
   (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE database_id=DB_ID() AND session_id<>@@SPID AND is_user_process=1 AND (program_name IS NULL OR program_name<>N'${applicationName}')) activeSessions,
   (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE database_id=DB_ID() AND is_user_process=1 AND program_name=N'${applicationName}') ownedSessions,
   (SELECT SUM(CASE WHEN type=0 THEN (size-CONVERT(bigint,FILEPROPERTY(name,'SpaceUsed')))*8192 ELSE 0 END) FROM sys.database_files) dataFreeBytes,
   (SELECT total_log_size_in_bytes-used_log_space_in_bytes FROM sys.dm_db_log_space_usage) logFreeBytes,
   (SELECT physical_name,type,CONVERT(float,size)*8192 bytes FROM sys.database_files FOR JSON PATH) files FOR JSON PATH;`],{encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:32768});return JSON.parse(raw.slice(raw.indexOf('[')).split(/\r?\n/).join('').trim())[0];};
  const metadata=readMetadata();checkEmptyFixture(config,metadata);validateFiles(target.root,config.database,Array.isArray(metadata.files)?metadata.files:JSON.parse(metadata.files));report.preflight={users:metadata.users,activeSessions:metadata.activeSessions,dataFreeBytes:metadata.dataFreeBytes,logFreeBytes:metadata.logFreeBytes};
  require('ts-node/register/transpile-only');require('dotenv/config');
  const {DataSource}=require('typeorm'),{databaseConfig}=require('../src/config/configuration'),{operationalActorCases,OPERATIONAL_ACTOR_ENTITIES}=require('../test/fixtures/operational-actor-cases');
  const {name,encrypt,trustServerCertificate,...connection}=databaseConfig(process.env);
  if(sameDatabaseName(name,config.database)||!['127.0.0.1','localhost','::1'].includes(connection.host))throw Error('Primary/remote connection forbidden');
  db=new DataSource({...connection,host:'127.0.0.1',type:'mssql',database:config.database,options:{useUTC:true,encrypt,trustServerCertificate,appName:applicationName},entities:OPERATIONAL_ACTOR_ENTITIES,migrations:[],synchronize:false,dropSchema:false,migrationsRun:false,logging:false,requestTimeout:5000,pool:{max:2,min:0,acquireTimeoutMillis:1000}});await db.initialize();
  const [actual]=await db.query("SELECT DB_NAME() name,CONVERT(nvarchar(128),SERVERPROPERTY('MachineName')) machine,COALESCE(CONVERT(nvarchar(128),SERVERPROPERTY('InstanceName')),N'MSSQLSERVER') instance,DB_ID() databaseId,CONVERT(nvarchar(36),(SELECT service_broker_guid FROM sys.databases WHERE database_id=DB_ID())) brokerGuid");
  assert.equal(actual.name,config.database);assert.notEqual((await db.query('SELECT DB_ID(@0) id',[name]))[0].id,actual.databaseId,'Primary database aliases/collation matches are forbidden');
  const files=await db.query('SELECT physical_name,type,CONVERT(float,size)*8192 bytes FROM sys.database_files');validateFiles(target.root,config.database,files);
  for(const file of files)assert.ok(fs.statSync(file.physical_name).isFile()&&fs.statSync(file.physical_name).size>=file.bytes,'Real owned SQL files must exist under project storage');
  const fresh=readMetadata();checkEmptyFixture(config,fresh);checkActualTarget(metadata,fresh,actual,files);report.actualTargetVerified={serverDatabaseIdentity:true,exactPhysicalFileSet:true,poolNonceObservedByOperator:true};
  assert.equal((await db.query('SELECT COUNT(*) n FROM users'))[0].n,0);
  report.fixtureSeedingMayHaveCommitted=true;save();
  const cases=await operationalActorCases(db);assert.equal(cases.length,5);
  for(const entry of cases){const record={name:entry.name,status:'NOT VERIFIED',startedAt:new Date().toISOString()};report.cases.push(record);save();try{await entry.run();record.status='VERIFIED';}catch(error){record.status='FAILED';throw error;}finally{record.completedAt=new Date().toISOString();save();}}
  report.status='VERIFIED';report.passed=report.cases.length;
 }catch(error){report.status=String(error.message).startsWith('SAFE_STOP')?'SAFE_STOP':'FAILED';report.errorCode=error.code??'NATIVE_SQL_CASE_FAILED';report.sqlErrorNumber=error.driverError?.number??null;throw error;}
 finally{if(db?.isInitialized)await db.destroy();report.completedAt=new Date().toISOString();save();}
 return report;
}
module.exports={checkEmptyFixture,checkActualTarget,qualifyNative};
if(require.main===module){const root=path.resolve(__dirname,'../..'),file=require('./project-storage.cjs').resolveProjectPath(root,process.argv[2]??'');if(fs.statSync(file).size>65536)throw Error('Bounded explicit native fixture configuration required');qualifyNative({...JSON.parse(fs.readFileSync(file,'utf8')),root}).then(report=>console.log(JSON.stringify({status:report.status,passed:report.passed,database:report.database,scope:report.scope}))).catch(error=>{console.error(error.code??error.message);process.exitCode=1;});}
