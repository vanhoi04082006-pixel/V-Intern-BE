/* Immutable encrypted-object publication. Real SMB requires a pre-provisioned secure session. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{pipeline}=require('node:stream/promises'),{execFileSync,fork,execFile}=require('node:child_process');
const {resolveProjectPath:local}=require('./project-storage.cjs'),{digest}=require('./backup-envelope.cjs');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const inside=(base,file)=>{const relative=path.relative(base,file);return !relative||!relative.startsWith('..')&&!path.isAbsolute(relative);};
function fail(code){const error=Error(code);error.code=code;return error;}
function read(file,expectedHash){
 const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65537);let bytes=0;
 try{const before=fs.fstatSync(fd);if(!before.isFile()||before.size>65536)throw fail('OFFHOST_METADATA_LIMIT');for(;;){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,null);if(!count)break;bytes+=count;if(bytes>65536||bytes>before.size)throw fail('OFFHOST_METADATA_LIMIT');}if(bytes!==before.size||fs.fstatSync(fd).size!==bytes)throw fail('OFFHOST_METADATA_CHANGED');const content=buffer.subarray(0,bytes);if(expectedHash&&crypto.createHash('sha256').update(content).digest('hex')!==expectedHash)throw fail('TRUSTED_EXPORT_RECEIPT_CHANGED');return JSON.parse(content.toString('utf8'));}finally{fs.closeSync(fd);}
}
function record(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function replace(root,file,value,expectedHash){const lock=local(root,file+'.state.lock');let held;try{held=fs.openSync(lock,'wx',0o600);}catch{throw fail('OFFHOST_STATE_FENCED');}try{if(digest(file)!==expectedHash)throw fail('OFFHOST_STATE_FENCED');const temporary=local(root,file+'.state-'+crypto.randomUUID());record(temporary,value);fs.renameSync(temporary,file);return digest(file);}finally{fs.closeSync(held);fs.unlinkSync(lock);}}
function pinnedPowerShell(entry){
 if(!entry||typeof entry.path!=='string'||!path.isAbsolute(entry.path)||!/^[A-Za-z]:[\\/]/.test(entry.path)||/["\x00-\x1f]/.test(entry.path)||path.basename(entry.path).toLowerCase()!=='pwsh.exe'||!hex(entry.sha256))throw fail('OFFHOST_NATIVE_RUNTIME_REQUIRED');
 // Only the existing Windows boot-volume installation is approved. Reject mapped/SUBST
 // alternative drives by text before any filesystem query or executable hashing.
 const system=process.env.SystemRoot;if(typeof system!=='string'||!/^[A-Za-z]:[\\/]Windows[\\/]?$/i.test(system))throw fail('OFFHOST_BOOT_RUNTIME_REQUIRED');
 const approved=path.join(path.parse(system).root,'Program Files');
 if(!inside(approved,entry.path)||path.relative(approved,entry.path).split(/[\\/]/).some(part=>/[. ]$/.test(part)||/[<>:"|?*]/.test(part)))throw fail('OFFHOST_BOOT_RUNTIME_REQUIRED');
 let cursor=entry.path;for(;;){if(fs.lstatSync(cursor).isSymbolicLink())throw fail('OFFHOST_REPARSE_RUNTIME');const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}if(digest(entry.path)!==entry.sha256)throw fail('OFFHOST_NATIVE_RUNTIME_CHANGED');return entry;
}
function hostIdentity(){if(process.platform!=='win32')throw fail('WINDOWS_HOST_IDENTITY_REQUIRED');const system=process.env.SystemRoot;if(typeof system!=='string'||!/^[A-Za-z]:[\\/]/.test(system)||/[\x00-\x1f]/.test(system))throw fail('WINDOWS_HOST_IDENTITY_REQUIRED');const output=execFileSync(path.join(system,'System32/reg.exe'),['query','HKLM\\SOFTWARE\\Microsoft\\Cryptography','/v','MachineGuid'],{encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:4096}),value=output.match(/MachineGuid\s+REG_SZ\s+([a-f0-9-]{32,36})/i)?.[1];if(!value)throw fail('WINDOWS_HOST_IDENTITY_UNAVAILABLE');return crypto.createHash('sha256').update('VIntern-backup-host-v1:'+value.toLowerCase()).digest('hex');}
function initializeBackupTarget(options){
 const root=fs.realpathSync(options.root),directory=local(root,options.directory),mode=options.mode??'smb-target';if(!uuid(options.targetId)||!['project-fixture','smb-target'].includes(mode)||mode==='project-fixture'&&process.env.NODE_ENV==='production')throw fail('INVALID_BACKUP_TARGET_CONFIGURATION');
 const marker=local(root,path.join(directory,'.vintern-backup-target.json'));if(fs.existsSync(marker)){const prior=read(marker);if(prior.schemaVersion!==1||prior.targetId!==options.targetId.toLowerCase()||prior.mode!==mode||mode==='smb-target'&&prior.hostId!==hostIdentity())throw fail('BACKUP_TARGET_ALREADY_OWNED');return {marker,markerSha256:digest(marker),targetId:prior.targetId,mode};}
 if(fs.existsSync(directory)&&fs.readdirSync(directory).length)throw fail('BACKUP_TARGET_MUST_BE_FRESH');fs.mkdirSync(directory,{recursive:true});record(marker,{schemaVersion:1,targetId:options.targetId.toLowerCase(),mode,hostName:mode==='smb-target'?os.hostname():'project-fixture',hostId:mode==='smb-target'?hostIdentity():crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex'),createdAt:new Date().toISOString(),purpose:'vintern-encrypted-archive'});return {marker,markerSha256:digest(marker),targetId:options.targetId.toLowerCase(),mode};
}
function uncTarget(value,allowed){
 if(typeof value!=='string'||value.length>1024||/[\x00-\x1f/:*?"<>|]/.test(value)||!/^\\\\[A-Za-z0-9][A-Za-z0-9.-]*\\/.test(value))throw fail('EXPLICIT_TRUSTED_UNC_REQUIRED');const parts=value.replace(/\\+$/,'').slice(2).split('\\'),server=parts[0].toLowerCase(),share=parts[1];
 if(!share||server.length>253||server.split('.').some(label=>!label||label.length>63||!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))||parts.slice(1).some(part=>!part||part==='.'||part==='..'||/[. ]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))||/^(?:[A-Za-z]\$|admin\$|ipc\$)$/i.test(share)||!Array.isArray(allowed)||allowed.length<1||allowed.length>16||allowed.some(name=>typeof name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(name))||!allowed.map(name=>name.toLowerCase()).includes(server)||['localhost',os.hostname().toLowerCase(),'0.0.0.0'].includes(server)||/^127\./.test(server))throw fail('UNTRUSTED_OR_LOCAL_SMB_TARGET');return {directory:'\\\\'+parts.join('\\'),server,share};
}
function validateSmbProof(proof,target){
 if(proof?.server?.toLowerCase()!==target.server||proof.share?.toLowerCase()!==target.share.toLowerCase()||proof.encrypted!==true||proof.signed!==true||proof.redirected!==false||!/^3(?:\.|$)/.test(proof.dialect??'')||!/^S-\d-(?:\d+-){1,14}\d+$/.test(proof.actorSid??''))throw fail('OFFHOST_SECURE_SMB3_REQUIRED');return {encrypted:true,signed:true,dialect:proof.dialect,redirected:false,actorSid:proof.actorSid};
}
function secureSmb(target,powerShell){
 const input=Buffer.from(JSON.stringify({server:target.server,share:target.share})).toString('base64'),script=`$ErrorActionPreference='Stop';$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}'))|ConvertFrom-Json;$rows=@(Get-SmbConnection -ServerName $value.server -ErrorAction Stop|Where-Object {$_.ShareName -ieq $value.share});if($rows.Count -ne 1){throw 'Existing unambiguous SMB session required'};$row=$rows[0];@{server=[string]$row.ServerName;share=[string]$row.ShareName;dialect=[string]$row.Dialect;encrypted=$row.Encrypted;signed=$row.Signed;redirected=$row.Redirected;actorSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress`;
 let proof;try{proof=JSON.parse(execFileSync(powerShell.path,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:8192,stdio:['ignore','pipe','pipe']}).trim());}catch{throw fail('OFFHOST_SECURITY_UNAVAILABLE');}
 return validateSmbProof(proof,target);
}
function noReparse(directory,native){let cursor=directory;for(;;){if(fs.lstatSync(cursor).isSymbolicLink())throw fail('OFFHOST_REPARSE_TARGET');const parent=native?path.win32.dirname(cursor):path.dirname(cursor);if(parent===cursor)break;cursor=parent;if(native&&cursor===path.win32.parse(directory).root){if(fs.lstatSync(cursor).isSymbolicLink())throw fail('OFFHOST_REPARSE_TARGET');break;}}}
function moveWithoutReplace(source,target,powerShell){const value=Buffer.from(JSON.stringify({source,target})).toString('base64'),script=`$ErrorActionPreference='Stop';$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${value}'))|ConvertFrom-Json;[IO.File]::Move($value.source,$value.target)`;execFileSync(powerShell.path,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,stdio:'ignore'});}
async function fileHash(file,maxBytes,signal){let bytes=0;const hash=crypto.createHash('sha256'),stream=fs.createReadStream(file,{highWaterMark:65536});const abort=()=>stream.destroy(fail('OFFHOST_CANCELLED'));signal?.addEventListener('abort',abort,{once:true});try{for await(const chunk of stream){signal?.throwIfAborted();bytes+=chunk.length;if(bytes>maxBytes)throw fail('OFFHOST_BYTE_BUDGET');hash.update(chunk);}return {sha256:hash.digest('hex'),bytes};}finally{signal?.removeEventListener('abort',abort);stream.destroy();}}
async function executeTransfer(options,dependencies={}){
 const root=fs.realpathSync(options.root),mode=options.mode,maxBytes=options.maxCiphertextBytes??269549568,timeout=options.timeoutMs??600000;
 if(!uuid(options.transferId)||!['smb3','project-fixture'].includes(mode)||mode==='project-fixture'&&process.env.NODE_ENV==='production'||!Number.isSafeInteger(maxBytes)||maxBytes<80||maxBytes>1099511627776||!Number.isSafeInteger(timeout)||timeout<100||timeout>7200000||!hex(options.target?.markerSha256))throw fail('INVALID_OFFHOST_TRANSFER');
 const signal=AbortSignal.any([AbortSignal.timeout(timeout),...(dependencies.signal?[dependencies.signal]:[])]);signal.throwIfAborted();
 if(!hex(options.expectedExportReceiptHash))throw fail('TRUSTED_EXPORT_RECEIPT_REQUIRED');
 const exportReceipt=local(root,options.exportReceipt),exported=read(exportReceipt,options.expectedExportReceiptHash),envelope=local(root,exported.envelope??''),receiptDirectory=local(root,options.receiptDirectory),transferId=options.transferId.toLowerCase(),receiptFile=local(root,path.join(receiptDirectory,transferId+'.transfer.json'));
 if(exported.status!=='VERIFIED'||exported.format!=='VIX1'||!uuid(exported.exportId)||!hex(exported.sha256)||!hex(exported.sourceManifestHash)||path.dirname(envelope)!==path.dirname(exportReceipt)||path.basename(envelope)!==exported.exportId+'.vix')throw fail('VERIFIED_ENCRYPTED_EXPORT_REQUIRED');
 const source=await fileHash(envelope,maxBytes,signal);if(source.sha256!==exported.sha256||source.bytes!==exported.bytes||source.bytes<80)throw fail('ENCRYPTED_EXPORT_CHANGED');const header=Buffer.alloc(64),sourceFd=fs.openSync(envelope,'r');try{if(fs.readSync(sourceFd,header,0,64,0)!==64||header.subarray(0,4).toString()!=='VIX1'||header.subarray(32,64).toString('hex')!==exported.sourceManifestHash)throw fail('AUTHENTICATED_EXPORT_FORMAT_REQUIRED');}finally{fs.closeSync(sourceFd);}
 const native=mode==='smb3',target=native?uncTarget(options.target.directory,options.target.allowedServers):{directory:local(root,options.target.directory)};
 if(!native&&(inside(target.directory,envelope)||inside(path.dirname(envelope),target.directory)||inside(target.directory,receiptDirectory)||inside(receiptDirectory,target.directory)))throw fail('OFFHOST_SOURCE_TARGET_OVERLAP');
 const powerShell=native?pinnedPowerShell(options.powerShell):null,requestHash=crypto.createHash('sha256').update(JSON.stringify({mode,envelope,sha256:source.sha256,exportReceiptHash:options.expectedExportReceiptHash,target:options.target,maxBytes,timeout,powerShell})).digest('hex');
 let receipt=null,newIntent=false;if(fs.existsSync(receiptFile)){receipt=read(receiptFile);if(receipt.requestHash!==requestHash)throw fail('OFFHOST_INTENT_CONFLICT');if(receipt.schemaVersion!==1||receipt.transferId!==transferId||!['PROCESSING','VERIFIED','UNKNOWN','FAILED'].includes(receipt.status))throw fail('OFFHOST_OUTCOME_UNKNOWN');}
 else{fs.mkdirSync(receiptDirectory,{recursive:true});receipt={schemaVersion:1,transferId,requestHash,status:'PROCESSING',mode,ownerPid:process.pid,startedAt:new Date().toISOString(),completedAt:null,exportId:exported.exportId,envelopeSha256:source.sha256,offHostCopy:'NOT VERIFIED',scope:native?'Encrypted immutable file transfer over pre-provisioned signed/encrypted SMB3; not a DR/topology/RPO/RTO claim':'Project-local transport fixture only; not actual off-host placement'};record(receiptFile,receipt);newIntent=true;}
 let stateHash=digest(receiptFile);const save=()=>{stateHash=replace(root,receiptFile,receipt,stateHash);};
 let published=false;
 try{
  const security=native?secureSmb(target,powerShell):{scope:'project-fixture',actualOffHost:false};noReparse(target.directory,native);
  const markerFile=path.join(target.directory,'.vintern-backup-target.json');if(digest(markerFile)!==options.target.markerSha256)throw fail('OFFHOST_TARGET_IDENTITY_CHANGED');const marker=read(markerFile);if(marker.schemaVersion!==1||!uuid(marker.targetId)||marker.purpose!=='vintern-encrypted-archive'||marker.mode!==(native?'smb-target':'project-fixture')||native&&(marker.hostId===hostIdentity()||marker.hostName?.toLowerCase().split('.')[0]!==target.server.split('.')[0]))throw fail('OFFHOST_TARGET_IDENTITY_INVALID');
  const filename=exported.exportId+'-'+source.sha256+'.vix',remote=path.join(target.directory,filename),ready=remote+'.ready.json',partial=path.join(target.directory,'.'+transferId+'.upload');
  async function removeVerifiedStaging(file,sha256,bytes){
   if(!file||!fs.existsSync(file))return;
   const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw fail('OFFHOST_STAGING_CONFLICT');
   const actual=await fileHash(file,Math.max(bytes,1),signal);if(actual.bytes!==bytes||actual.sha256!==sha256)throw fail('OFFHOST_STAGING_CONFLICT');fs.unlinkSync(file);
  }
  async function finish(recovered,injectAcknowledgmentLoss=false){
   const data=await fileHash(remote,maxBytes,signal);if(data.sha256!==source.sha256||data.bytes!==source.bytes)throw fail('OFFHOST_REMOTE_CONTENT_CONFLICT');
   const completion={schemaVersion:1,exportId:exported.exportId,envelopeSha256:source.sha256,manifestHash:exported.sourceManifestHash,bytes:source.bytes,filename};let pending=null,pendingHash,pendingBytes;
   if(!fs.existsSync(ready)){
    pending=ready+'.pending-'+crypto.randomUUID();record(pending,completion);pendingHash=digest(pending);pendingBytes=fs.statSync(pending).size;
    try{if(native)moveWithoutReplace(pending,ready,powerShell);else{fs.linkSync(pending,ready);fs.unlinkSync(pending);}}catch{if(!fs.existsSync(ready))throw fail('OFFHOST_OUTCOME_UNKNOWN');}
   }
   const prior=read(ready);if(Object.keys(completion).some(key=>prior[key]!==completion[key]))throw fail('OFFHOST_COMPLETION_CONFLICT');if(native)secureSmb(target,powerShell);
   await removeVerifiedStaging(pending,pendingHash,pendingBytes);await removeVerifiedStaging(partial,source.sha256,source.bytes);
   if(injectAcknowledgmentLoss)await dependencies.afterPublish?.();
   Object.assign(receipt,{status:'VERIFIED',errorCode:null,completedAt:receipt.status==='VERIFIED'?receipt.completedAt:new Date().toISOString(),remoteEnvelope:remote,completionMarker:ready,bytes:data.bytes,security,offHostCopy:native?'VERIFIED':'NOT VERIFIED',...(native?{actorSid:security.actorSid}:{}),...(recovered&&receipt.status!=='VERIFIED'?{recoveredByReadback:true}:{})});save();return receipt;
  }
  if(fs.existsSync(remote))return await finish(receipt.status!=='VERIFIED');
  if(!newIntent||receipt.status!=='PROCESSING'||receipt.completedAt)throw fail('OFFHOST_OUTCOME_UNKNOWN');
  // A prior unfinished intent is read back only. Never repeat an ambiguous upload.
  if(fs.existsSync(partial))throw fail('OFFHOST_OUTCOME_UNKNOWN');
  const stat=fs.statfsSync(target.directory);if(stat.bavail*stat.bsize<source.bytes+1073741824)throw fail('OFFHOST_TARGET_STORAGE_BUDGET');
  await pipeline(fs.createReadStream(envelope,{highWaterMark:65536}),fs.createWriteStream(partial,{flags:'wx',mode:0o600}),{signal});const copied=await fileHash(partial,maxBytes,signal);if(copied.sha256!==source.sha256||copied.bytes!==source.bytes)throw fail('OFFHOST_COPY_INTEGRITY');signal.throwIfAborted();
  if(native){try{moveWithoutReplace(partial,remote,powerShell);published=true;}catch{if(!fs.existsSync(remote))throw fail('OFFHOST_OUTCOME_UNKNOWN');}}
  else{try{fs.linkSync(partial,remote);fs.unlinkSync(partial);published=true;}catch(error){if(error.code!=='EEXIST'||!fs.existsSync(remote))throw error;}}
  return await finish(!published,published);
 }catch(error){if(error.code==='OFFHOST_STATE_FENCED')throw error;receipt.status=published||error.code==='OFFHOST_OUTCOME_UNKNOWN'?'UNKNOWN':'FAILED';receipt.errorCode=receipt.status==='UNKNOWN'?'OFFHOST_OUTCOME_UNKNOWN':error.code??'OFFHOST_TRANSFER_FAILED';receipt.completedAt=new Date().toISOString();save();throw error;}
}
async function publishEncryptedBackup(options,dependencies={}){
 if(options.mode!=='smb3'||dependencies.runInProcess)return executeTransfer(options,dependencies);
 const root=fs.realpathSync(options.root),timeout=options.timeoutMs??600000;if(!Number.isSafeInteger(timeout)||timeout<100||timeout>7200000)throw fail('INVALID_OFFHOST_TRANSFER');if(dependencies.signal?.aborted)throw fail('OFFHOST_CANCELLED');
 return new Promise((resolve,reject)=>{const child=fork(path.join(__dirname,'backup-offhost-worker.cjs'),[],{execArgv:['--max-old-space-size=192'],env:{...process.env,PROJECT_STORAGE_ROOT:root,NODE_DISABLE_COMPILE_CACHE:'1'},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});let result=null,finished=false,stopping=false,stopFallback;
  const stop=()=>{if(stopping||finished||child.exitCode!==null||child.signalCode!==null)return;stopping=true;const system=process.env.SystemRoot;if(process.platform==='win32'&&/^[A-Za-z]:[\\/]/.test(system??''))execFile(path.join(system,'System32/taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},()=>{});else child.kill();stopFallback=setTimeout(()=>{if(finished)return;finished=true;if(child.connected)child.disconnect();child.unref();clearTimeout(timer);dependencies.signal?.removeEventListener('abort',abort);reject(fail('OFFHOST_OUTCOME_UNKNOWN'));},12000);};
  const timer=setTimeout(stop,timeout),abort=()=>stop();dependencies.signal?.addEventListener('abort',abort,{once:true});child.once('error',()=>{result={error:'OFFHOST_WORKER_START_FAILED'};});child.on('message',message=>{result=message;});child.once('close',code=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(stopFallback);dependencies.signal?.removeEventListener('abort',abort);if(stopping)return reject(fail('OFFHOST_OUTCOME_UNKNOWN'));if(code===0&&result?.result)return resolve(result.result);reject(fail(result?.error??'OFFHOST_OUTCOME_UNKNOWN'));});child.send({options:{...options,root}});
 });
}
/** Readback only: missing metadata is an error, never repaired or republished. */
async function verifyPublishedBackup(options,dependencies={}){
 const root=fs.realpathSync(options.root),mode=options.mode,maxBytes=options.maxCiphertextBytes??269549568,timeout=options.timeoutMs??600000;
 if(!uuid(options.transferId)||!['smb3','project-fixture'].includes(mode)||mode==='project-fixture'&&process.env.NODE_ENV==='production'||!Number.isSafeInteger(maxBytes)||maxBytes<80||maxBytes>68719476736||!Number.isSafeInteger(timeout)||timeout<1||timeout>3600000||!hex(options.target?.markerSha256)||!hex(options.expectedExportReceiptHash)||!hex(options.expectedTransferReceiptHash))throw fail('OFFHOST_READBACK_CONFIGURATION');
 const signal=AbortSignal.any([AbortSignal.timeout(timeout),...(dependencies.signal?[dependencies.signal]:[])]);signal.throwIfAborted();
 const exportReceipt=local(root,options.exportReceipt),exported=read(exportReceipt,options.expectedExportReceiptHash),envelope=local(root,exported.envelope??'');
 const transferReceipt=local(root,path.join(options.receiptDirectory,options.transferId.toLowerCase()+'.transfer.json'));
 const receipt=read(transferReceipt,options.expectedTransferReceiptHash);
 if(exported.schemaVersion!==1||exported.status!=='VERIFIED'||exported.format!=='VIX1'||!uuid(exported.exportId)||!hex(exported.sha256)||!hex(exported.sourceManifestHash)||path.dirname(envelope)!==path.dirname(exportReceipt)||path.basename(envelope)!==exported.exportId+'.vix'||!Number.isSafeInteger(exported.bytes)||exported.bytes<80||exported.bytes>maxBytes)throw fail('OFFHOST_EXPORT_AUTHORITY_INVALID');
 const native=mode==='smb3',target=native?uncTarget(options.target.directory,options.target.allowedServers):{directory:local(root,options.target.directory)};
 if(!native&&(inside(target.directory,envelope)||inside(path.dirname(envelope),target.directory)||inside(target.directory,options.receiptDirectory)||inside(options.receiptDirectory,target.directory)))throw fail('OFFHOST_SOURCE_TARGET_OVERLAP');
 const powerShell=native?pinnedPowerShell(options.powerShell):null;
 const requestHash=crypto.createHash('sha256').update(JSON.stringify({mode,envelope,sha256:exported.sha256,exportReceiptHash:options.expectedExportReceiptHash,target:options.target,maxBytes,timeout,powerShell})).digest('hex');
 const filename=exported.exportId+'-'+exported.sha256+'.vix',remote=path.join(target.directory,filename),ready=remote+'.ready.json';
 if(receipt.schemaVersion!==1||receipt.status!=='VERIFIED'||receipt.transferId!==options.transferId.toLowerCase()||receipt.requestHash!==requestHash||receipt.exportId!==exported.exportId||receipt.mode!==mode||receipt.remoteEnvelope!==remote||receipt.completionMarker!==ready||receipt.bytes!==exported.bytes||native&&receipt.offHostCopy!=='VERIFIED')throw fail('OFFHOST_TRANSFER_AUTHORITY_INVALID');
 noReparse(target.directory,native);
 const markerFile=path.join(target.directory,'.vintern-backup-target.json'),marker=read(markerFile,options.target.markerSha256);
 if(marker.schemaVersion!==1||!uuid(marker.targetId)||marker.purpose!=='vintern-encrypted-archive'||marker.mode!==(native?'smb-target':'project-fixture')||native&&(marker.hostId===hostIdentity()||marker.hostName?.toLowerCase().split('.')[0]!==target.server.split('.')[0]))throw fail('OFFHOST_TARGET_IDENTITY_INVALID');
 const security=native?secureSmb(target,powerShell):null;
 const identities=new Map();
 const identity=file=>{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw fail('OFFHOST_READBACK_NOT_REGULAR');if(stat.nlink!==1)throw fail('OFFHOST_READBACK_HARDLINK');return [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');};
 for(const file of [envelope,remote,ready])identities.set(file,identity(file));
 const header=Buffer.alloc(64),fd=fs.openSync(envelope,'r');try{if(fs.readSync(fd,header,0,64,0)!==64||header.subarray(0,4).toString()!=='VIX1'||header.subarray(32,64).toString('hex')!==exported.sourceManifestHash)throw fail('OFFHOST_EXPORT_FORMAT_INVALID');}finally{fs.closeSync(fd);}
 const source=await fileHash(envelope,maxBytes,signal),data=await fileHash(remote,maxBytes,signal),completion=read(ready);
 const expected={schemaVersion:1,exportId:exported.exportId,envelopeSha256:exported.sha256,manifestHash:exported.sourceManifestHash,bytes:exported.bytes,filename};
 if(source.sha256!==exported.sha256||source.bytes!==exported.bytes)throw fail('OFFHOST_SOURCE_CHANGED');
 if(data.sha256!==exported.sha256||data.bytes!==exported.bytes||Object.keys(expected).some(key=>completion[key]!==expected[key]))throw fail('OFFHOST_REMOTE_CONTENT_CONFLICT');
 // Pin the authority again after potentially slow network hashing.
 read(exportReceipt,options.expectedExportReceiptHash);read(transferReceipt,options.expectedTransferReceiptHash);read(markerFile,options.target.markerSha256);
 for(const [file,before] of identities)if(identity(file)!==before)throw fail('OFFHOST_READBACK_IDENTITY_CHANGED');
 if(native)secureSmb(target,powerShell);
 return {status:native?'VERIFIED':'MOCK VERIFIED',exportId:exported.exportId,envelope,remoteEnvelope:remote,sha256:source.sha256,bytes:source.bytes,completedAt:exported.completedAt,sourceManifestHash:exported.sourceManifestHash,targetId:marker.targetId,security};
}
module.exports={initializeBackupTarget,publishEncryptedBackup,executeTransfer,verifyPublishedBackup,uncTarget,secureSmb,pinnedPowerShell,validateSmbProof};
if(require.main===module){require('./project-storage.cjs')();const controller=new AbortController(),abort=()=>controller.abort();process.once('SIGINT',abort);process.once('SIGTERM',abort);(async()=>{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[3]??'');if(process.argv.length!==4||!['initialize','publish'].includes(process.argv[2])||fs.statSync(file).size>65536)throw Error('CONFIGURATION');const config=read(file);if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');console.log(JSON.stringify(await (process.argv[2]==='initialize'?initializeBackupTarget:publishEncryptedBackup)({...config,root},{signal:controller.signal})));})().catch(()=>{console.error('BACKUP_OFFHOST_REJECTED_OR_REQUIRES_INSPECTION');process.exitCode=1;}).finally(()=>{process.removeListener('SIGINT',abort);process.removeListener('SIGTERM',abort);});}
