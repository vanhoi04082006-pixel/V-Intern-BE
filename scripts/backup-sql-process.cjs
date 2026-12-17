const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn,execFile}=require('node:child_process');
const {digest}=require('./backup-sql-job.cjs');
function failure(code,pid,closed){const error=Error(code);error.code=code;error.ownedPid=pid??null;error.ownedChildClosed=closed;return error;}
/** Pinned local PowerShell only. Output/time/cancellation bounded; never retries SQL. */
async function executeNativeSql({root,sql,directory,logFile,signal,timeoutMs=(sql.processTimeoutSeconds??600)*1000},restore){
 const label=restore?'SQL_RESTORE':'SQL_BACKUP';
 if(process.platform!=='win32'||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>7200000)throw failure(label+'_START_FAILED',null,true);
 if(signal!==undefined&&!(signal instanceof AbortSignal))throw failure(label+'_START_FAILED',null,true);
 if(typeof root!=='string'||!path.isAbsolute(root))throw failure(label+'_START_FAILED',null,true);
 const {resolveProjectPath:local}=require('./project-storage.cjs');root=fs.realpathSync(root);directory=local(root,directory);logFile=local(root,logFile);
 for(const entry of [sql.powerShell,sql.script,sql.budget,...(restore?[sql.storage]:[])])if(digest(entry.path)!==entry.sha256)throw failure(label+'_START_FAILED',null,true);
 if(signal?.aborted)throw failure(label+'_CANCELLED_BEFORE_SPAWN',null,true);
 const parameters={ServerInstance:sql.serverInstance,Database:sql.database,BackupDirectory:directory,StorageRoot:root,MinimumRemainingBytes:sql.minimumRemainingBytes,MaximumSourceBytes:sql.maximumSourceBytes,SqlCommandTimeoutSeconds:sql.commandTimeoutSeconds??180};
 if(sql.trustServerCertificate)parameters.TrustServerCertificate=true;
 if(restore){Object.assign(parameters,{ExistingBackup:restore.backupFile,RestoreTestDatabase:sql.database,FullCheck:true,ReadOnlyRestore:true,ExpectedBackupSha256:restore.sha256});if(restore.sourceDatabase!==undefined)parameters.ExpectedSourceDatabase=restore.sourceDatabase;}
 const data=Buffer.from(JSON.stringify({script:sql.script.path,parameters})).toString('base64');
 const bootstrap="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;$env:PSModuleAnalysisCachePath=[IO.Path]::Combine([IO.Path]::GetDirectoryName($env:PSModuleAnalysisCachePath),('ModuleAnalysisCache-'+$PSVersionTable.PSVersion.Major));$v=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+data+"'))|ConvertFrom-Json;$p=@{};foreach($property in $v.parameters.PSObject.Properties){$p[$property.Name]=$property.Value};& $v.script @p";
 const encoded=Buffer.from(bootstrap,'utf16le').toString('base64');if(encoded.length>30000)throw failure(label+'_START_FAILED',null,true);
 const args=['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded];
 const temporary=local(root,path.join(root,'.runtime/tmp')),powerShellCache=local(root,path.join(root,'.runtime/powershell'));fs.mkdirSync(temporary,{recursive:true});fs.mkdirSync(powerShellCache,{recursive:true});
 const childEnv={...process.env,PROJECT_STORAGE_ROOT:root,TEMP:temporary,TMP:temporary,TMPDIR:temporary,PSModuleAnalysisCachePath:path.join(powerShellCache,'ModuleAnalysisCache-bootstrap')};
 const fd=fs.openSync(logFile,'wx',0o600);let child;
 try{child=spawn(sql.powerShell.path,args,{windowsHide:true,env:childEnv,stdio:['ignore','pipe','pipe']});}catch{try{fs.closeSync(fd);}catch{}throw failure(label+'_START_FAILED',null,true);}
 const chunks=[];
 let count=0,reason=null,closed=false,launchError=null,stopping=null;const complete=new Promise(resolve=>{child.once('error',error=>{launchError=error;});child.once('close',(code,sig)=>{closed=true;resolve({code,sig});});});
 const stop=code=>{
  if(reason)return;reason=code;
  stopping=(async()=>{
   if(!child.pid||closed)return;
   const systemRoot=process.env.SystemRoot,valid=typeof systemRoot==='string'&&/^[A-Za-z]:[\\/]/.test(systemRoot)&&!/[\x00-\x1f]/.test(systemRoot);
   try{if(valid)await new Promise(resolve=>execFile(path.join(systemRoot,'System32/taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},()=>resolve()));else child.kill();}catch{try{child.kill();}catch{}}
   let closeTimer;try{await Promise.race([complete,new Promise(resolve=>{closeTimer=setTimeout(resolve,5000);})]);}finally{clearTimeout(closeTimer);}
   if(!closed){child.stdout.destroy();child.stderr.destroy();child.unref();}
  })();
 };
 const writeLog=bytes=>{const data=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);let offset=0;while(offset<data.length){const written=fs.writeSync(fd,data,offset,data.length-offset);if(written<1)throw Error('SQL_PROCESS_LOG_WRITE_INCOMPLETE');offset+=written;}};
 const consume=(bytes,stdout)=>{if(reason)return;count+=bytes.length;if(count>65536){stop(label+'_OUTCOME_UNKNOWN');return;}try{writeLog(bytes);if(stdout)chunks.push(bytes);}catch{stop(label+'_OUTCOME_UNKNOWN');}};
 child.stdout.on('data',bytes=>consume(bytes,true));child.stderr.on('data',bytes=>consume(bytes,false));
 const abort=()=>stop(label+'_OUTCOME_UNKNOWN');let timer;
 try{
  timer=setTimeout(abort,timeoutMs);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try{writeLog(JSON.stringify({event:label.toLowerCase()+'_process_started',pid:child.pid??null,at:new Date().toISOString()})+'\n');}catch{stop(label+'_OUTCOME_UNKNOWN');}
  const outcome=await Promise.race([complete,new Promise(resolve=>{const observe=()=>{if(stopping)stopping.then(()=>resolve(null));else if(!closed)setTimeout(observe,25);};observe();})]);
  if(stopping)await stopping;
  if(reason)throw failure(reason,child.pid,closed);
  if(launchError)throw failure(label+'_START_FAILED',child.pid,closed);
  if(!closed||outcome?.code!==0)throw failure(label+'_FAILED',child.pid,closed);
  const lines=Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/);let result;try{result=JSON.parse(lines.at(-1));}catch{throw failure(label+'_FAILED',child.pid,closed);}
  return {result,ownedPid:child.pid};
 }catch(error){
  if(!closed&&!stopping)stop(label+'_OUTCOME_UNKNOWN');if(stopping){try{await stopping;}catch{}}
  if(error?.code?.startsWith(label+'_'))throw error;throw failure(label+'_OUTCOME_UNKNOWN',child.pid,closed);
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);try{fs.closeSync(fd);}catch{throw failure(label+'_OUTCOME_UNKNOWN',child.pid,closed);}}
}
async function runWindowsSqlBackup(options){return (await executeNativeSql(options)).result;}
function restorePath(root,value){const file=require('./project-storage.cjs').resolveProjectPath(root,value);if(path.relative(root,file).split(/[\\/]/).some(part=>/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw failure('SQL_RESTORE_START_FAILED',null,true);return file;}
function pinnedRestoreBytes(root,entry,name,shared=false){
 if(!entry||Object.keys(entry).sort().join(',')!=='path,sha256'||typeof entry.path!=='string'||!path.isAbsolute(entry.path)||!/^([a-f0-9]{64})$/.test(entry.sha256??''))throw failure('SQL_RESTORE_START_FAILED',null,true);
 let file;
 if(shared){
  const system=process.env.SystemRoot;if(typeof system!=='string'||!/^[A-Za-z]:[\\/]Windows[\\/]?$/i.test(system)||!/^[A-Za-z]:[\\/]/.test(entry.path))throw failure('SQL_RESTORE_START_FAILED',null,true);
  file=path.resolve(entry.path);const executable=path.basename(file).toLowerCase(),programs=path.join(path.parse(system).root,'Program Files'),relative=path.relative(programs,file),builtin=path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe');
  if(!(executable==='pwsh.exe'&&relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)||executable==='powershell.exe'&&file.toLowerCase()===builtin.toLowerCase())||file.split(/[\\/]/).slice(1).some(part=>/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)))throw failure('SQL_RESTORE_START_FAILED',null,true);
  let cursor=file;for(;;){if(fs.lstatSync(cursor).isSymbolicLink())throw failure('SQL_RESTORE_START_FAILED',null,true);const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}
 }else{file=restorePath(root,entry.path);if(path.basename(file)!==name)throw failure('SQL_RESTORE_START_FAILED',null,true);}
 const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd),limit=shared?33554432:131072;if(!before.isFile()||before.size>limit)throw failure('SQL_RESTORE_START_FAILED',null,true);const buffer=Buffer.alloc(before.size+1);let bytes=0;for(;;){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,null);if(!count)break;bytes+=count;if(bytes>before.size||bytes>limit)throw failure('SQL_RESTORE_START_FAILED',null,true);}if(bytes!==before.size||fs.fstatSync(fd).size!==bytes)throw failure('SQL_RESTORE_START_FAILED',null,true);const content=buffer.subarray(0,bytes);if(crypto.createHash('sha256').update(content).digest('hex')!==entry.sha256)throw failure('SQL_RESTORE_START_FAILED',null,true);return {file,content,sha256:entry.sha256};}finally{fs.closeSync(fd);}
}
async function restoreInputHash(file,maxBytes,signal){
 const handle=await fs.promises.open(file,'r'),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let bytes=0;
 try{const before=await handle.stat();if(!before.isFile()||before.size<1||before.size>maxBytes)throw failure('SQL_RESTORE_START_FAILED',null,true);for(;;){signal.throwIfAborted();const read=await handle.read(buffer,0,buffer.length,null);if(!read.bytesRead)break;bytes+=read.bytesRead;if(bytes>before.size||bytes>maxBytes)throw failure('SQL_RESTORE_BACKUP_HASH_MISMATCH',null,true);hash.update(buffer.subarray(0,read.bytesRead));}if(bytes!==before.size||(await handle.stat()).size!==bytes)throw failure('SQL_RESTORE_BACKUP_HASH_MISMATCH',null,true);return {sha256:hash.digest('hex'),bytes};}finally{buffer.fill(0);await handle.close();}
}
/** Restore is confined to a fresh synthetic target. No retry/replay or DROP capability. */
async function runWindowsSqlRestore(options){
 let signal;try{
  const raw=options?.sql,root=fs.realpathSync(options.root),timeoutMs=options.timeoutMs??(raw?.processTimeoutSeconds??600)*1000;
  if(options.expectedSourceDatabase!==undefined&&(typeof options.expectedSourceDatabase!=='string'||!options.expectedSourceDatabase.trim()||options.expectedSourceDatabase.length>128||/[\x00-\x1f\x7f]/.test(options.expectedSourceDatabase)||/^(master|model|msdb|tempdb)$/i.test(options.expectedSourceDatabase)))throw failure('SQL_RESTORE_START_FAILED',null,true);
  if(process.env.PROJECT_STORAGE_ROOT&&fs.realpathSync(process.env.PROJECT_STORAGE_ROOT)!==root)throw failure('SQL_RESTORE_START_FAILED',null,true);
  if(process.platform!=='win32'||!raw||!/^VIntern_RestoreTest_[0-9]{10,17}_[0-9]{1,6}$/.test(raw.database??'')||!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(raw.serverInstance??'')||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>7200000||!/^([a-f0-9]{64})$/.test(options.expectedBackupSha256??''))throw failure('SQL_RESTORE_START_FAILED',null,true);
  const minimumRemainingBytes=raw.minimumRemainingBytes??1073741824,maximumSourceBytes=raw.maximumSourceBytes??1099511627776,commandTimeoutSeconds=raw.commandTimeoutSeconds??180;
  if(!Number.isSafeInteger(minimumRemainingBytes)||minimumRemainingBytes<1073741824||!Number.isSafeInteger(maximumSourceBytes)||maximumSourceBytes<1||maximumSourceBytes>1099511627776||!Number.isSafeInteger(commandTimeoutSeconds)||commandTimeoutSeconds<1||commandTimeoutSeconds>1800||raw.trustServerCertificate!==undefined&&typeof raw.trustServerCertificate!=='boolean')throw failure('SQL_RESTORE_START_FAILED',null,true);
  signal=AbortSignal.any([AbortSignal.timeout(timeoutMs),...(options.signal?[options.signal]:[])]);signal.throwIfAborted();
  const directory=restorePath(root,options.directory),logFile=restorePath(root,options.logFile),backupFile=restorePath(root,options.backupFile),logRelative=path.relative(directory,logFile),backupRelative=path.relative(directory,backupFile);
  if(!logRelative||logRelative.startsWith('..')||path.isAbsolute(logRelative)||!backupRelative.startsWith('..')&&!path.isAbsolute(backupRelative)||!/\.bak$/i.test(backupFile)||fs.existsSync(logFile))throw failure('SQL_RESTORE_START_FAILED',null,true);
  const runtime=pinnedRestoreBytes(root,raw.powerShell,null,true),pins=[['script','Backup-VInternSql.ps1'],['budget','SqlBackupBudget.psm1'],['storage','Use-ReleaseStorage.ps1']].map(([key,name])=>({key,name,...pinnedRestoreBytes(root,raw[key],name)}));
  const input=await restoreInputHash(backupFile,maximumSourceBytes,signal);if(input.sha256!==options.expectedBackupSha256)throw failure('SQL_RESTORE_BACKUP_HASH_MISMATCH',null,true);signal.throwIfAborted();
  const snapshot=restorePath(root,path.join(directory,'.sr-'+crypto.randomUUID().replaceAll('-',''))),nativeDirectory=restorePath(root,path.join(snapshot,'io'));
  if([backupFile,logFile,path.join(nativeDirectory,'f'.repeat(32)+'-restore.sql'),path.join(nativeDirectory,raw.database,'data-15.mdf')].some(file=>file.length>240))throw failure('SQL_RESTORE_START_FAILED',null,true);
  fs.mkdirSync(directory,{recursive:true});fs.mkdirSync(snapshot,{mode:0o700});
  const sql={...raw,powerShell:{path:runtime.file,sha256:runtime.sha256},minimumRemainingBytes,maximumSourceBytes,commandTimeoutSeconds};
  for(const pin of pins){const file=restorePath(root,path.join(snapshot,pin.name)),fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,pin.content);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}sql[pin.key]={path:file,sha256:pin.sha256};}
  fs.mkdirSync(nativeDirectory,{mode:0o700});
  const native=await executeNativeSql({...options,root,directory:nativeDirectory,logFile,sql,signal,timeoutMs},{backupFile,sha256:options.expectedBackupSha256,sourceDatabase:options.expectedSourceDatabase}),result=native.result;
  if(result?.status!=='VERIFIED'||result.restoreDatabase!==sql.database||typeof result.sourceDatabase!=='string'||!result.sourceDatabase||result.sourceDatabase.length>128||options.expectedSourceDatabase!==undefined&&result.sourceDatabase!==options.expectedSourceDatabase||result.backup!==backupFile||result.sha256!==options.expectedBackupSha256||result.backupBytes!==input.bytes||result.verifyOnly!=='VERIFIED'||result.sourceHashVerification!=='VERIFIED'||result.restoreCheckDb!=='VERIFIED'||result.checkDbMode!=='FULL')throw failure('SQL_RESTORE_RESULT_REJECTED',native.ownedPid,true);
  if(result.restoreReadOnly!=='VERIFIED')throw failure('SQL_RESTORE_RESULT_REJECTED',native.ownedPid,true);
  return {...result,nativeOutputDirectory:nativeDirectory};
 }catch(error){if(typeof error.code==='string'&&error.code.startsWith('SQL_RESTORE_'))throw error;throw failure(signal?.aborted?'SQL_RESTORE_CANCELLED_BEFORE_SPAWN':'SQL_RESTORE_START_FAILED',null,true);}
}
module.exports={runWindowsSqlBackup,runWindowsSqlRestore};
