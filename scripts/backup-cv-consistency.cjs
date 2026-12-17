/* Read-only SQL/file qualification on an explicitly isolated restored database. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),{execFile}=require('node:child_process');
const {resolveProjectPath}=require('./project-storage.cjs'),{pinnedPowerShell}=require('./backup-offhost.cjs');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fault=code=>Object.assign(Error(code),{code});
function boundedBytes(file,limit){
 const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(limit+1);let bytes=0;
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>limit)throw fault('CV_RESTORE_METADATA_LIMIT');for(;;){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,null);if(!count)break;bytes+=count;if(bytes>limit||bytes>stat.size)throw fault('CV_RESTORE_METADATA_LIMIT');}if(bytes!==stat.size||fs.fstatSync(fd).size!==bytes)throw fault('CV_RESTORE_METADATA_CHANGED');return buffer.subarray(0,bytes);}finally{fs.closeSync(fd);}
}
function local(root,value){const file=resolveProjectPath(root,value);if(path.relative(root,file).split(/[\\/]/).some(part=>/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)))throw fault('CV_RESTORE_PATH');return file;}
function cursor(value){return typeof value==='string'&&/^[AI]\|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\|[0-9]{10}$/.test(value)&&(value[0]==='A'?value.endsWith('|0000000000'):Number(value.slice(-10))>=1&&Number(value.slice(-10))<=2147483647);}
async function nativePage(options,page){
 const runtime=pinnedPowerShell(options.sql.powerShell),script=local(options.root,path.join(__dirname,'../deploy/windows/Read-VInternRestoreCvReferences.ps1'));
 const bytes=boundedBytes(script,8192);if(!hex(options.sql.readerScriptSha256)||crypto.createHash('sha256').update(bytes).digest('hex')!==options.sql.readerScriptSha256)throw fault('CV_REFERENCE_READER_PIN');
 // Execute the verified bytes, never reopen an independently replaceable script path.
 const values=Buffer.from(JSON.stringify({server:options.sql.serverInstance,database:options.sql.database,after:page.after,take:page.take,trust:options.sql.trustServerCertificate===true})).toString('base64');
 const command="$v=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+values+"'))|ConvertFrom-Json; $s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+bytes.toString('base64')+"')); & ([ScriptBlock]::Create($s)) -ServerInstance $v.server -Database $v.database -After $v.after -Take $v.take -TrustServerCertificate:([bool]$v.trust)";
 const encoded=Buffer.from(command,'utf16le').toString('base64');if(encoded.length>30000)throw fault('CV_REFERENCE_READER_LIMIT');const args=['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded];
 return new Promise((resolve,reject)=>execFile(runtime.path,args,{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:262144,signal:page.signal},(error,stdout)=>{if(error)return reject(fault(page.signal.aborted?'CANCELLED_OR_TIMEOUT':'CV_REFERENCE_SQL_UNAVAILABLE'));try{resolve(JSON.parse(stdout.trim()));}catch{reject(fault('CV_REFERENCE_PROTOCOL'));}}));
}
async function checkCvStorageConsistency(raw,dependencies={}){
 const root=fs.realpathSync(raw.root),cvDirectory=local(root,raw.cvDirectory),pageSize=raw.pageSize??250,maxReferences=raw.maxReferences??100000,maxFileBytes=raw.maxFileBytes??5242880,maxTotalFileBytes=raw.maxTotalFileBytes??268435456,timeoutMs=raw.timeoutMs??600000,reserve=raw.minimumRemainingBytes??1073741824;
 if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(raw.sql?.serverInstance??'')||!/^VIntern_RestoreTest_[0-9]{10,17}_[0-9]{1,6}$/.test(raw.sql?.database??'')||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxReferences)||maxReferences<1||maxReferences>1000000||!Number.isSafeInteger(maxFileBytes)||maxFileBytes<10||maxFileBytes>5242880||!Number.isSafeInteger(maxTotalFileBytes)||maxTotalFileBytes<1||maxTotalFileBytes>1099511627776||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>7200000||!Number.isSafeInteger(reserve)||reserve<1073741824)throw fault('CV_RESTORE_CONFIGURATION');
 if(!fs.statSync(cvDirectory).isDirectory()||raw.sql.trustServerCertificate!==undefined&&typeof raw.sql.trustServerCertificate!=='boolean')throw fault('CV_RESTORE_CONFIGURATION');
 const signal=AbortSignal.any([AbortSignal.timeout(timeoutMs),...(dependencies.signal?[dependencies.signal]:[])]),started=performance.now(),cache=new Map();
 const report={schemaVersion:1,status:'NOT VERIFIED',scope:'Current CV and historical interview-admission file references in an isolated restored database only',source:dependencies.readPage?'INJECTED TEST FIXTURE':'SQL SERVER',sqlSnapshot:dependencies.readPage?'TEST FIXTURE':'LOCAL SHARED MEMORY; RESTORED DATABASE READ ONLY EACH PAGE',complete:false,references:0,uniqueFiles:0,sqlHashVerifiedReferences:0,presentHistoricalReferencesWithoutSqlHash:0,bytesHashed:0,failures:0,failureCodes:{},pages:0};
 const guard=()=>{if(signal.aborted)throw fault('CANCELLED_OR_TIMEOUT');const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<reserve||os.freemem()<805306368)throw fault('RESOURCE_GUARD');};
 const readPage=dependencies.readPage??(page=>nativePage({...raw,root},page));let after='';
 async function page(){let abort;try{return await Promise.race([readPage({after,take:pageSize,signal}),new Promise((resolve,reject)=>{abort=()=>reject(fault('CANCELLED_OR_TIMEOUT'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}finally{if(abort)signal.removeEventListener('abort',abort);}}
 async function hashFile(fileId){
  if(cache.has(fileId))return cache.get(fileId);guard();const file=local(root,path.join(cvDirectory,fileId));let handle;
  try{
   handle=await fs.promises.open(file,'r');const stat=await handle.stat();if(!stat.isFile()||stat.size<10||stat.size>maxFileBytes){const result={code:'FILE_INVALID_SIZE'};cache.set(fileId,result);report.uniqueFiles=cache.size;return result;}
   if(report.bytesHashed+stat.size>maxTotalFileBytes)throw fault('BYTE_BUDGET');
   const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let bytes=0;
   for(;;){guard();const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;bytes+=bytesRead;report.bytesHashed+=bytesRead;if(bytes>stat.size||bytes>maxFileBytes||report.bytesHashed>maxTotalFileBytes)throw fault('BYTE_BUDGET');hash.update(buffer.subarray(0,bytesRead));}
   const result=bytes===stat.size&&(await handle.stat()).size===bytes?{sha256:hash.digest('hex')}:{code:'FILE_CHANGED'};cache.set(fileId,result);report.uniqueFiles=cache.size;return result;
  }catch(error){if(['BYTE_BUDGET','RESOURCE_GUARD','CANCELLED_OR_TIMEOUT'].includes(error.code))throw error;const result={code:error.code==='ENOENT'?'FILE_MISSING':'FILE_UNREADABLE'};cache.set(fileId,result);report.uniqueFiles=cache.size;return result;}finally{await handle?.close();}
 }
 try{
  for(;;){
   guard();const rows=await page();guard();report.pages++;
   if(!Array.isArray(rows)||rows.length>pageSize)throw fault('CV_REFERENCE_PROTOCOL');
   for(const row of rows){
    if(!row||!cursor(row.refKey)||row.refKey<=after||!uuid(row.fileId)||row.sha256!==null&&!hex(row.sha256))throw fault('CV_REFERENCE_PROTOCOL');
    if(report.references>=maxReferences)throw fault('REFERENCE_BUDGET');after=row.refKey;report.references++;
    const actual=await hashFile(row.fileId.toLowerCase()),code=actual.code??(row.sha256?actual.sha256!==row.sha256?'FILE_HASH_MISMATCH':null:row.refKey[0]==='A'?'APPLICATION_HASH_MISSING':null);
    if(code){report.failures++;report.failureCodes[code]=(report.failureCodes[code]??0)+1;}else if(row.sha256)report.sqlHashVerifiedReferences++;else report.presentHistoricalReferencesWithoutSqlHash++;
   }
   if(rows.length<pageSize)break;
  }
  guard();report.complete=true;report.status=report.failures?'FAILED':report.presentHistoricalReferencesWithoutSqlHash?'PARTIAL IMPLEMENTATION':dependencies.readPage?'MOCK VERIFIED':'VERIFIED';
 }catch(error){if(['BYTE_BUDGET','REFERENCE_BUDGET','RESOURCE_GUARD','CANCELLED_OR_TIMEOUT'].includes(error.code)){report.status='SAFE_STOP';report.reason=error.code;}else throw error;}
 report.elapsedMs=performance.now()-started;return report;
}
module.exports={checkCvStorageConsistency};
if(require.main===module){require('./project-storage.cjs')();const controller=new AbortController();process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());(async()=>{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[2]??'');if(process.argv.length!==3)throw fault('CV_RESTORE_CONFIGURATION');const report=await checkCvStorageConsistency({...JSON.parse(boundedBytes(file,65536).toString('utf8').replace(/^\uFEFF/,'')),root},{signal:controller.signal});console.log(JSON.stringify(report));if(report.status!=='VERIFIED')process.exitCode=1;})().catch(()=>{console.error('CV_RESTORE_QUALIFICATION_REJECTED');process.exitCode=1;});}
