/* Narrow native SQL probe. Never migrates, commits, resets or disposes a database. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {candidates,validateFiles,verifiedBackup}=require('./archive-owned-sql-fixtures.cjs');
const {resolveProjectPath}=require('./project-storage.cjs');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function sameDatabaseName(left,right){if(typeof left!=='string'||typeof right!=='string'||!left.trim()||!right.trim())throw Error('Explicit database identities required');return left.trim().toLowerCase()===right.trim().toLowerCase();}
function validateTarget(config){
 const root=fs.realpathSync(config.root),report=resolveProjectPath(root,path.resolve(root,config.ownershipReport)),backupReport=resolveProjectPath(root,path.resolve(root,config.backupReport));
 if(!/^VIntern_E2E_CI_\d+_\d+$/.test(config.database??''))throw Error('Owned CI database required');
 if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(config.instance??''))throw Error('Explicit local Windows SQL instance required');
 const owned=candidates(root,[report]).find(item=>item.database===config.database);if(!owned)throw Error('Retained failed-fixture ownership required');
 if(fs.statSync(backupReport).size>65536)throw Error('Bounded verified-backup report required');
 const backup=JSON.parse(fs.readFileSync(backupReport,'utf8'));
 const preserved=verifiedBackup(root,path.dirname(backupReport),config.database,backup);
 const output=resolveProjectPath(root,path.resolve(root,config.output));
 if(!output.startsWith(path.join(root,'.runtime')+path.sep)||fs.existsSync(output))throw Error('Fresh private project evidence output required');
 return {root,owned,preserved,output};
}
async function qualify(config){
 const target=validateTarget(config),report={scope:'Narrow rollback-only native SQL authorization probe on a verified retained CI fixture; not the full SQL/E2E or migration gate',database:config.database,ownership:target.owned,originalBackup:target.preserved,startedAt:new Date().toISOString(),status:'NOT VERIFIED',checks:[],committedMutations:0};
 let db,writer,main;
 const save=()=>fs.writeFileSync(target.output,JSON.stringify(report,null,2));
 fs.mkdirSync(path.dirname(target.output),{recursive:true});save();
 try{
  require('ts-node/register/transpile-only');
  require('dotenv/config');
  const {databaseConfig}=require('../src/config/configuration'),{DataSource}=require('typeorm');
  const {lockActiveAdmin}=require('../src/rbac/active-admin'),{PermissionsService}=require('../src/rbac/permissions.service');
  const {name,encrypt,trustServerCertificate,...connection}=databaseConfig(process.env);
  if(!['127.0.0.1','localhost','::1'].includes(connection.host)||sameDatabaseName(name,config.database))throw Error('Local isolated database boundary required');
  const options={...connection,type:'mssql',options:{useUTC:true,encrypt,trustServerCertificate},database:config.database,entities:[],migrations:[],subscribers:[],synchronize:false,dropSchema:false,migrationsRun:false,logging:false,requestTimeout:5000,pool:{max:1,min:0,acquireTimeoutMillis:1000}};
  report.stage='layout-and-capacity';
  const text=execFileSync('sqlcmd',['-S',config.instance,'-E','-C','-d',config.database,'-b','-l','5','-t','5','-y','0','-w','65535','-Q',`SET NOCOUNT ON; SELECT
   (SELECT physical_name,type,CONVERT(float,size)*8192 bytes FROM sys.database_files FOR JSON PATH) files,
   (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE database_id=DB_ID() AND session_id<>@@SPID AND is_user_process=1) activeSessions,
   (SELECT SUM(CASE WHEN type=0 THEN (size-CONVERT(bigint,FILEPROPERTY(name,'SpaceUsed')))*8192 ELSE 0 END) FROM sys.database_files) dataFreeBytes,
   (SELECT total_log_size_in_bytes-used_log_space_in_bytes FROM sys.dm_db_log_space_usage) logFreeBytes FOR JSON PATH;`],{encoding:'utf8',windowsHide:true,maxBuffer:32768});
  const metadata=JSON.parse(text.slice(text.indexOf('[')).split(/\r?\n/).join('').trim())[0];
  validateFiles(target.root,config.database,Array.isArray(metadata.files)?metadata.files:JSON.parse(metadata.files));
  if(metadata.activeSessions!==0)throw Error('Fixture has another active session');
  if(Number(metadata.dataFreeBytes)<262144)throw Error('SAFE_STOP_FIXTURE_DATA_SPACE');
  if(Number(metadata.logFreeBytes)<1048576)throw Error('SAFE_STOP_FIXTURE_LOG_SPACE');
  report.operatorMetadataSource='Local Windows-authenticated read-only sqlcmd; no application permission changes';
  report.stage='connection';db=new DataSource(options);writer=new DataSource(options);await db.initialize();
  // Validate the application's actual port/instance as well as the operator metadata connection.
  assert.equal((await db.query('SELECT DB_NAME() name'))[0].name,config.database);
  assert.notEqual((await db.query('SELECT DB_ID(@0) id',[name]))[0].id,(await db.query('SELECT DB_ID() id'))[0].id,'Primary database is never a qualification target');
  validateFiles(target.root,config.database,await db.query('SELECT physical_name,type,CONVERT(float,size)*8192 bytes FROM sys.database_files'));
  await writer.initialize();
  const snapshot=async()=>digest(JSON.stringify(await db.query(`SELECT
   (SELECT id,status FROM users ORDER BY id FOR JSON PATH) users,
   (SELECT userId,roleId FROM user_roles ORDER BY userId,roleId FOR JSON PATH) directRoles,
   (SELECT id,code,name FROM user_groups ORDER BY id FOR JSON PATH) groups,
   (SELECT groupId,userId FROM group_members ORDER BY groupId,userId FOR JSON PATH) members,
   (SELECT groupId,roleId FROM group_roles ORDER BY groupId,roleId FOR JSON PATH) groupRoles,
   (SELECT roleId,permissionId FROM role_permissions ORDER BY roleId,permissionId FOR JSON PATH) grants`)));
  report.stage='original-logical-snapshot';report.logicalMetadataHashBefore=await snapshot();
  const [actor]=await db.query("SELECT TOP(1) u.id FROM users u JOIN user_roles ur ON ur.userId=u.id JOIN roles r ON r.id=ur.roleId JOIN role_permissions rp ON rp.roleId=r.id JOIN permissions p ON p.id=rp.permissionId WHERE u.status='active' AND r.code='admin' AND p.code='settings.update' ORDER BY u.id");
  if(!actor)throw Error('Committed synthetic Admin with required permission unavailable');
  await assert.rejects(lockActiveAdmin(db.manager,actor.id),/must be transactional/);report.checks.push({name:'outside-transaction refused',status:'VERIFIED'});
  report.stage='transactional-checks';main=db.createQueryRunner();await main.connect();await main.startTransaction();
  await lockActiveAdmin(main.manager,actor.id,'settings.update');
  const forbiddenGlobal={query(){throw Error('SECOND_POOL_CONNECTION_FORBIDDEN');}},permissions=new PermissionsService(...Array(6).fill(forbiddenGlobal));
  const access=await permissions.accessSnapshot(actor.id,main.manager);assert(access.roles.has('admin'));assert(access.permissions.has('settings.update'));assert.equal(await permissions.hasRole(actor.id,'admin',main.manager),true);
  report.checks.push({name:'effective permissions and role reads on real pool max=1',status:'VERIFIED'});
  for(const [name,query,args] of [
   ['account status lock',"UPDATE users SET status='locked' WHERE id=@0",[actor.id]],
   ['direct Admin grant lock','DELETE FROM user_roles WHERE userId=@0',[actor.id]],
   ['required permission grant lock',"DELETE rp FROM role_permissions rp JOIN roles r ON r.id=rp.roleId JOIN permissions p ON p.id=rp.permissionId WHERE r.code='admin' AND p.code='settings.update'",[]],
  ]){
   const competing=writer.createQueryRunner();await competing.connect();await competing.startTransaction();
   try{await assert.rejects(competing.query('SET LOCK_TIMEOUT 0; '+query,args),error=>{const number=error.number??error.driverError?.number;report.lastContention={name,errorCode:error.code??error.driverError?.code??null,sqlErrorNumber:number??null};assert.equal(number,1222,'Competing mutation must fail with SQL lock timeout 1222');return true;});report.checks.push({name,status:'VERIFIED'});}
   finally{if(competing.isTransactionActive)await competing.rollbackTransaction();await competing.query('SET LOCK_TIMEOUT -1');await competing.release();}
  }
  const member=crypto.randomUUID(),ordinary=crypto.randomUUID(),group=crypto.randomUUID();
  for(const id of [member,ordinary])await main.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,'Rollback-only authority fixture','not-a-login','active')",[id,id+'@fixture.invalid']);
  await main.query("INSERT INTO user_groups(id,code,name) VALUES(@0,@0,'Rollback-only inherited Admin')",[group]);
  await main.query('INSERT INTO group_members(groupId,userId) VALUES(@0,@1)',[group,member]);
  await main.query("INSERT INTO group_roles(groupId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[group]);
  await lockActiveAdmin(main.manager,member,'settings.update');report.checks.push({name:'group-inherited Admin and required permission',status:'VERIFIED',limitation:'New uncommitted rows do not prove group-grant concurrency locks'});
  for(const id of [ordinary,crypto.randomUUID()])await assert.rejects(lockActiveAdmin(main.manager,id,'settings.update'),error=>error.status===403);
  await main.query("UPDATE users SET status='locked' WHERE id=@0",[member]);await assert.rejects(lockActiveAdmin(main.manager,member,'settings.update'),error=>error.status===403);
  report.checks.push({name:'active non-Admin, absent and locked actor refused',status:'VERIFIED'});
  await main.query("DELETE rp FROM role_permissions rp JOIN permissions p ON p.id=rp.permissionId WHERE p.code='settings.update'");
  await assert.rejects(lockActiveAdmin(main.manager,actor.id,'settings.update'),error=>error.status===403);report.checks.push({name:'required permission revocation refused',status:'VERIFIED'});
  await main.rollbackTransaction();await main.release();main=null;
  report.logicalMetadataHashAfter=await snapshot();assert.equal(report.logicalMetadataHashAfter,report.logicalMetadataHashBefore);report.checks.push({name:'rollback preserves logical RBAC fixture metadata',status:'VERIFIED'});
  report.status='VERIFIED';
 }catch(error){report.status=String(error.message).startsWith('SAFE_STOP')?'SAFE_STOP':'FAILED';report.errorCode=error.code??'PROBE_ASSERTION_OR_SQL_FAILURE';report.sqlErrorNumber=error.number??error.driverError?.number??null;throw error;}
 finally{
  try{if(main){if(main.isTransactionActive)await main.rollbackTransaction();await main.release();}report.transactionClosed=true;}
  catch{report.status='FAILED';report.transactionClosed=false;}
  for(const connection of [writer,db])if(connection?.isInitialized)await connection.destroy();
  report.completedAt=new Date().toISOString();save();
 }
 return report;
}
module.exports={validateTarget,sameDatabaseName,qualify};
if(require.main===module){const root=path.resolve(__dirname,'../..'),file=resolveProjectPath(root,process.argv[2]??'');if(fs.statSync(file).size>65536)throw Error('Bounded explicit probe configuration required');qualify({...JSON.parse(fs.readFileSync(file,'utf8')),root}).then(report=>console.log(JSON.stringify({status:report.status,checks:report.checks.length,committedMutations:report.committedMutations}))).catch(error=>{console.error(error.code??error.message);process.exitCode=1;});}
