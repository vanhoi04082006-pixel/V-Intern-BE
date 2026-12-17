/* Windows artifact-backup scheduling preparation. No Task Scheduler registration here. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath:local}=require('./project-storage.cjs');
const names={node:'node.exe',powerShell:'pwsh.exe',runner:'Invoke-VInternScheduledBackup.ps1',authority:'BackupScheduleAuthority.psm1',storage:'Use-ReleaseStorage.ps1',job:'backup-job.cjs',bundle:'backup-bundle.cjs',projectStorage:'project-storage.cjs',configuration:null};
const sqlNames={...names,job:'backup-sql-job.cjs',artifactJob:'backup-job.cjs',sqlProcess:'backup-sql-process.cjs',sqlBackup:'Backup-VInternSql.ps1',sqlBudget:'SqlBackupBudget.psm1'};
function digest(file){const sha=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{let bytes;while((bytes=fs.readSync(fd,buffer,0,buffer.length,null))>0)sha.update(buffer.subarray(0,bytes));return sha.digest('hex');}finally{fs.closeSync(fd);}}
function pinned(root,key,entry,inventory=names){
 if(!entry||Object.keys(entry).sort().join(',')!=='path,sha256'||typeof entry.path!=='string'||!path.isAbsolute(entry.path)||/["\x00-\x1f]/.test(entry.path)||!/^[a-f0-9]{64}$/.test(entry.sha256??''))throw Error('Pinned absolute schedule artifact required');
 if(key==='powerShell'&&!/^[A-Za-z]:[\\/]/.test(entry.path))throw Error('Local drive executable required');
 const file=key==='powerShell'?path.resolve(entry.path):local(root,entry.path);
 let cursor=file;for(;;){if(fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse schedule paths forbidden');const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}
 if(!fs.statSync(file).isFile()||inventory[key]&&path.basename(file).toLowerCase()!==inventory[key].toLowerCase()||digest(file)!==entry.sha256)throw Error('Schedule artifact integrity mismatch');
 return {path:file,sha256:entry.sha256};
}
const overlaps=(a,b)=>{const relative=path.relative(a,b);return !relative||!relative.startsWith('..')&&!path.isAbsolute(relative);};
function validStart(value){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value)))return false;
 const [year,month,day,hour,minute,second]=value.slice(0,19).split(/[-T:]/).map(Number);
 return year>=2000&&year<=9999&&month>=1&&month<=12&&day>=1&&day<=new Date(Date.UTC(year,month,0)).getUTCDate()&&hour<24&&minute<60&&second<60&&(value.endsWith('Z')||Number(value.slice(20,22))<=14&&Number(value.slice(23,25))<60&&(Number(value.slice(20,22))!==14||Number(value.slice(23,25))===0));
}
function planBackupSchedule(rawRoot,config){
 const root=fs.realpathSync(rawRoot),allowed=['scheduleId','files','startBoundary','intervalMinutes','executionMinutes','output','kind'],kind=config?.kind??'artifacts',inventory=kind==='sql-artifacts'?sqlNames:names;
 if(!config||typeof config!=='object'||Array.isArray(config)||!['artifacts','sql-artifacts'].includes(kind)||Object.keys(config).some(key=>!allowed.includes(key))||!/^[a-z][a-z0-9-]{2,40}$/.test(config.scheduleId??'')||!config.files||Object.keys(config.files).sort().join(',')!==Object.keys(inventory).sort().join(','))throw Error('Invalid backup schedule configuration');
 if(!validStart(config.startBoundary)||!Number.isSafeInteger(config.intervalMinutes)||config.intervalMinutes<60||config.intervalMinutes>10080||!Number.isSafeInteger(config.executionMinutes)||config.executionMinutes<1||config.executionMinutes>120||config.executionMinutes>=config.intervalMinutes)throw Error('Explicit timezone and bounded schedule required');
 const files=Object.fromEntries(Object.entries(config.files).map(([key,value])=>[key,pinned(root,key,value,inventory)]));
 if([files.storage.path,files.authority.path].some(file=>path.dirname(file)!==path.dirname(files.runner.path))||[files.bundle.path,files.projectStorage.path].some(file=>path.dirname(file)!==path.dirname(files.job.path)))throw Error('Paired backup runtime files required');
 if(fs.statSync(files.configuration.path).size>65536)throw Error('Bounded backup configuration required');
 const job=JSON.parse(fs.readFileSync(files.configuration.path,'utf8').replace(/^\uFEFF/,''));
 const jobKeys=['root','uploads','configuration','keyFile','secrets','outputDirectory','receiptDirectory','maxBytes',...(kind==='sql-artifacts'?['sql']:[])];let sqlDirectory=null;
 if(!job||typeof job!=='object'||Array.isArray(job)||Object.keys(job).some(key=>!jobKeys.includes(key))||!Array.isArray(job.secrets)||job.secrets.length>64)throw Error('Scheduled jobs require fresh generated job IDs and the selected pinned runtime');
 if(kind==='sql-artifacts'){
  const planned=require('./backup-sql-job.cjs').planSqlBackupJob({...job,root,jobId:'00000000-0000-4000-8000-000000000001'});
  sqlDirectory=planned.sql.directory;
  if(planned.sql.processTimeoutSeconds+60>config.executionMinutes*60)throw Error('Schedule must leave time for SQL shutdown and artifact packaging');
  for(const [key,entry]of [['powerShell',planned.sql.powerShell],['sqlBackup',planned.sql.script],['sqlBudget',planned.sql.budget]])if(files[key].path!==entry.path||files[key].sha256!==entry.sha256)throw Error('SQL driver must match schedule inventory');
  if([files.artifactJob.path,files.sqlProcess.path].some(file=>path.dirname(file)!==path.dirname(files.job.path))||[files.sqlBackup.path,files.sqlBudget.path].some(file=>path.dirname(file)!==path.dirname(files.runner.path)))throw Error('Paired SQL schedule runtime required');
 }
 if(job.root&&fs.realpathSync(job.root)!==root)throw Error('Backup root mismatch');
 const sourcePaths=['uploads','configuration','keyFile','outputDirectory','receiptDirectory'].map(key=>{if(typeof job[key]!=='string'||!path.isAbsolute(job[key]))throw Error('Absolute backup paths required');return local(root,job[key]);});for(const secret of job.secrets){if(typeof secret!=='string'||!path.isAbsolute(secret))throw Error('Absolute secret paths required');local(root,secret);}
 if(job.maxBytes!==undefined&&(!Number.isSafeInteger(job.maxBytes)||job.maxBytes<1||job.maxBytes>1099511627776))throw Error('Invalid backup byte budget');
 const [uploads,configuration,,outputDirectory,receiptDirectory]=sourcePaths;
 if(sqlDirectory)sourcePaths.push(sqlDirectory);
 if([uploads,configuration].some(source=>[outputDirectory,receiptDirectory].some(target=>overlaps(source,target)||overlaps(target,source)))||overlaps(outputDirectory,receiptDirectory)||overlaps(receiptDirectory,outputDirectory))throw Error('Disjoint backup source/output/receipt directories required');
 const output=local(root,config.output);
 if(fs.existsSync(output)||sourcePaths.some(source=>overlaps(source,output)||overlaps(output,source))||Object.values(files).some(file=>overlaps(output,file.path)))throw Error('Fresh schedule output outside source trees required');
 const rootHash=crypto.createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,16);
 const manifest={schemaVersion:kind==='sql-artifacts'?2:1,...(kind==='sql-artifacts'?{jobKind:kind}:{}),projectRoot:root,scheduleId:config.scheduleId,taskName:(kind==='sql-artifacts'?'VIntern-SqlArtifactBackup-':'VIntern-ArtifactBackup-')+rootHash+'-'+config.scheduleId,taskPath:'\\',files,startBoundary:config.startBoundary,intervalMinutes:config.intervalMinutes,executionMinutes:config.executionMinutes,policy:{principal:'S-1-5-19',logonType:'ServiceAccount',runLevel:'Limited',multipleInstances:'IgnoreNew',restartCount:0,startWhenAvailable:true},scope:kind==='sql-artifacts'?'SQL verification then artifact bundle; atomic consistency/off-host/full DR acceptance separate':'Artifact backup only; SQL/off-host/full DR acceptance separate'};
 return {output,manifest};
}
function createBackupSchedule(root,config){
 const plan=planBackupSchedule(root,config);fs.mkdirSync(plan.output,{recursive:true});const manifest=path.join(plan.output,'schedule.json');fs.writeFileSync(manifest,JSON.stringify(plan.manifest,null,2),{flag:'wx',mode:0o600});
 return {status:'VERIFIED',taskInstalled:false,manifest,manifestSha256:digest(manifest),scope:'Manifest preparation/integrity only; native registration and real task lifecycle separate'};
}
module.exports={planBackupSchedule,createBackupSchedule};
if(require.main===module){require('./project-storage.cjs')();try{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[2]);if(fs.statSync(file).size>65536)throw Error('CONFIGURATION_BUDGET');const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));console.log(JSON.stringify(createBackupSchedule(root,config)));}catch{console.error('BACKUP_SCHEDULE_CONFIGURATION_OR_INTEGRITY_ERROR');process.exitCode=1;}}
