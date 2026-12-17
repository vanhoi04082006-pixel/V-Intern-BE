/* Preserve full failed-fixture evidence in verified SQL backups before releasing owned MDF/LDF storage. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {resolveProjectPath}=require('./project-storage.cjs');
const hash=file=>{const sha=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;sha.update(buffer.subarray(0,n));}return sha.digest('hex');}finally{fs.closeSync(fd);}};
const literal=value=>"N'"+value.replaceAll("'","''")+"'";
const identifier=/^VIntern_E2E_CI_\d+_\d+$/;
function command(instance,query){return execFileSync('sqlcmd',['-S',instance,'-E','-C','-d','master','-b','-l','10','-t','120','-y','0','-w','65535','-Q',query],{encoding:'utf8',windowsHide:true,maxBuffer:262144});}
function jsonResult(text){const at=text.search(/\[\s*(?:\{|\])/);if(at<0)throw Error('SQL fixture metadata unavailable');return JSON.parse(text.slice(at).split(/\r?\n/).join('').trim());}
function candidates(root,reports){
 const found=new Map();
 for(const reportPath of reports){
  const file=resolveProjectPath(root,reportPath);if(fs.statSync(file).size>1048576)throw Error('Bounded suite report required');
  const report=JSON.parse(fs.readFileSync(file,'utf8'));if(!report.completedAt||!report.scope?.startsWith('Fresh real SQL database per selected'))throw Error('Completed owned-suite report required');
  const suites=[...(report.suites??[])];
  if(report.activeFixture){
   const active=report.activeFixture,identity=String(active.database).match(/^VIntern_E2E_CI_(\d+)_(\d+)$/),began=Date.parse(report.startedAt);
   if(report.status!=='FAILED'||active.ownership!=='New synthetic fixture allocated by this process'||!['created','migrating','testing'].includes(active.stage)||
    !identity||!Number.isFinite(began)||Math.abs(began-Number(identity[1]))>1000||Number(identity[2])<1||Number(identity[2])>report.totalSuites||
    typeof active.file!=='string'||!/^[-a-zA-Z0-9]+[.](sql|e2e)-spec[.]ts$/.test(active.file)||
    Array.isArray(report.requestedFiles)&&!report.requestedFiles.includes(active.file)||
    resolveProjectPath(root,active.directory).toLowerCase()!==path.join(root,'.runtime','sql',active.database).toLowerCase())throw Error('Unverified active fixture allocation is never an archive target');
   if(!suites.some(suite=>suite.database===active.database))suites.push({database:active.database,success:false,fixtureDisposition:'retained'});
  }
  for(const suite of suites)if(suite.success===false&&suite.fixtureDisposition==='retained'){
   if(!identifier.test(suite.database))throw Error('Primary/unknown database is never an archive target');
   const entry=found.get(suite.database)??{database:suite.database,reports:[]};entry.reports.push({path:path.relative(root,file),sha256:hash(file)});found.set(suite.database,entry);
  }
 }
 return [...found.values()];
}
function validateFiles(root,database,files){
 if(!identifier.test(database)||files.length<2||files.length>16)throw Error('Owned SQL layout required');
 const expected=path.join(root,'.runtime','sql',database)+path.sep;
 for(const file of files){const full=resolveProjectPath(root,file.physical_name);if(!full.toLowerCase().startsWith(expected.toLowerCase())||![0,1].includes(file.type)||!Number.isSafeInteger(file.bytes)||file.bytes<0)throw Error('SQL file outside exact owned fixture directory');}
 return expected;
}
function verifiedBackup(root,directory,database,backed){
 if(!backed||backed.sourceDatabase!==database||backed.status!=='VERIFIED'||backed.verifyOnly!=='VERIFIED'||typeof backed.backup!=='string'||!/^[a-f0-9]{64}$/.test(backed.sha256??''))throw Error('Verified byte-exact backup required before any fixture disposal');
 const file=resolveProjectPath(root,backed.backup);
 if(!file.startsWith(directory+path.sep)||hash(file)!==backed.sha256)throw Error('Verified byte-exact backup required before any fixture disposal');
 return {path:path.relative(root,file),sha256:backed.sha256,bytes:fs.statSync(file).size};
}
async function archiveOwnedFixtures(config){
 const root=fs.realpathSync(config.root),output=resolveProjectPath(root,config.output);
 if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(config.instance??'')||fs.existsSync(output)||!output.startsWith(path.join(root,'.runtime')+path.sep)||!Array.isArray(config.reports)||typeof config.apply!=='boolean')throw Error('Fresh project-local archive output, reports and local Windows instance required');
 const reserve=805306368;
 const targets=candidates(root,config.reports),report={scope:'Owned disposable failed SQL fixtures only; original PASS/FAIL reports and full verified backups are retained; primary databases are excluded',minimumRemainingDiskBytes:reserve,apply:config.apply,startedAt:new Date().toISOString(),status:'NOT VERIFIED',targets:[]};
 fs.mkdirSync(output,{recursive:true});const reportFile=path.join(output,'archive-index.json'),save=()=>fs.writeFileSync(reportFile,JSON.stringify(report,null,2));save();
 const sql=config.sql??(query=>command(config.instance,query));
 try{
  const inspected=[];
  for(const target of targets){
   const [metadata]=jsonResult(sql(`SET NOCOUNT ON; SELECT CASE WHEN DB_ID(${literal(target.database)}) IS NULL THEN 0 ELSE 1 END dbExists,
    COALESCE((SELECT physical_name,type,CONVERT(bigint,size)*8192 bytes FROM sys.master_files WHERE database_id=DB_ID(${literal(target.database)}) FOR JSON PATH),N'[]') filesJson FOR JSON PATH;`));
   if(!metadata||![0,1].includes(metadata.dbExists)||typeof metadata.filesJson!=='string')throw Error('SQL fixture metadata unavailable');
   const files=JSON.parse(metadata.filesJson);
   if(metadata.dbExists===0&&Array.isArray(files)&&files.length===0){report.targets.push({...target,status:'NOT VERIFIED',disposition:'already_absent'});continue;}
   if(metadata.dbExists!==1||!Array.isArray(files))throw Error('SQL fixture ownership unavailable');
   const prefix=validateFiles(root,target.database,files);inspected.push({...target,prefix,physicalBytes:files.reduce((n,f)=>n+f.bytes,0)});
  }
  for(const target of inspected.sort((a,b)=>a.physicalBytes-b.physicalBytes)){
   const row={...target,status:'NOT VERIFIED',disposition:'retained'};report.targets.push(row);save();
   if(!config.apply){row.disposition='plan_only';continue;}
   const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<target.physicalBytes+reserve){row.status='SAFE_STOP';row.reason='BACKUP_DISK_BUDGET';continue;}
   const active=JSON.parse(sql(`SET NOCOUNT ON; SELECT COUNT(*) activeUsers FROM sys.dm_exec_sessions WHERE is_user_process=1 AND database_id=DB_ID(${literal(target.database)}) FOR JSON PATH;`).trim().replace(/^[^\[]*/,''));
   if(active[0].activeUsers!==0){row.reason='ACTIVE_FIXTURE_SESSIONS';continue;}
   const directory=path.join(output,target.database);fs.mkdirSync(directory);
   const run=config.backup??(database=>{
    const text=execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'../deploy/windows/Backup-VInternSql.ps1'),'-ServerInstance',config.instance,'-Database',database,'-BackupDirectory',directory,'-TrustServerCertificate','-StorageRoot',root],{encoding:'utf8',windowsHide:true,maxBuffer:262144,timeout:180000});
    return JSON.parse(text.trim().split(/\r?\n/).at(-1));
   });
   const backed=await run(target.database,directory);
   row.backup=verifiedBackup(root,directory,target.database,backed);save();
   sql(`SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM sys.dm_exec_sessions WHERE is_user_process=1 AND database_id=DB_ID(${literal(target.database)})) THROW 51000,'Fixture still in use',1; IF EXISTS(SELECT 1 FROM sys.master_files WHERE database_id=DB_ID(${literal(target.database)}) AND LEFT(physical_name,LEN(${literal(target.prefix)}))<>${literal(target.prefix)}) THROW 51000,'Fixture file ownership changed',1; DROP DATABASE [${target.database}];`);
   row.status='VERIFIED';row.disposition='archived_owned_synthetic_only';save();
  }
  report.status=!config.apply?'NOT VERIFIED':report.targets.some(t=>t.status==='SAFE_STOP')?'SAFE_STOP':report.targets.every(t=>t.status==='VERIFIED'||t.disposition==='already_absent')?'VERIFIED':'NOT VERIFIED';
 }catch(error){report.status='FAILED';report.error=error.message;throw error;}
 finally{report.completedAt=new Date().toISOString();report.availableDiskAfterBytes=fs.statfsSync(root).bavail*fs.statfsSync(root).bsize;save();}
 return report;
}
module.exports={archiveOwnedFixtures,candidates,validateFiles,verifiedBackup};
if(require.main===module){const root=path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=resolveProjectPath(root,process.argv[2]??'');if(fs.statSync(file).size>1048576)throw Error('Bounded archive configuration required');archiveOwnedFixtures({...JSON.parse(fs.readFileSync(file,'utf8')),root}).then(report=>console.log(JSON.stringify({status:report.status,targets:report.targets.length,apply:report.apply}))).catch(error=>{console.error(error.message);process.exitCode=1;});}
