/* Explicit local encrypted-cache retention. No SQL, bundle, key or remote deletion. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const { resolveProjectPath: local } = require('./project-storage.cjs');
const { digest } = require('./backup-envelope.cjs');
const { verifyPublishedBackup, pinnedPowerShell } = require('./backup-offhost.cjs');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const inside = (base, file) => { const rel=path.relative(base,file); return !rel || !rel.startsWith('..')&&!path.isAbsolute(rel); };
const fault = code => Object.assign(Error(code), {code});
const clock = deps => deps.now ? deps.now() : Date.now();
function actorSid() {
  const system=process.env.SystemRoot;if(typeof system!=='string'||!/^[A-Za-z]:[\\/]Windows[\\/]?$/i.test(system))throw fault('RETENTION_OS_AUTHORITY');
  const output=execFileSync(path.join(system,'System32/whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:4096});
  const sid=output.match(/S-1-\d+(?:-\d+)+/)?.[0];if(!sid)throw fault('RETENTION_OS_AUTHORITY');return sid;
}
function read(file, expected) {
  const stat=fs.lstatSync(file); if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>1048576)throw fault('RETENTION_METADATA_INVALID');
  const bytes=fs.readFileSync(file); if(expected&&crypto.createHash('sha256').update(bytes).digest('hex')!==expected)throw fault('RETENTION_AUTHORITY_CHANGED');
  return JSON.parse(bytes.toString('utf8'));
}
function record(file, value, replace=false) {
  const bytes=Buffer.from(JSON.stringify(value,null,2));if(bytes.length>1048576)throw fault('RETENTION_METADATA_BUDGET');
  const temporary=file+'.pending-'+crypto.randomUUID(),fd=fs.openSync(temporary,'wx',0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if(replace)fs.renameSync(temporary,file);else {fs.linkSync(temporary,file);fs.unlinkSync(temporary);}
}
function resources(root, deadline, signal) {
  signal?.throwIfAborted();
  if(Date.now()>deadline)throw fault('SAFE_STOP_RETENTION_TIME');
  if(os.freemem()<805306368)throw fault('SAFE_STOP_RETENTION_RAM');
  const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<1073741824)throw fault('SAFE_STOP_RETENTION_DISK');
}
function initializeRetentionCache(options) {
  const root=fs.realpathSync(options.root),directory=local(root,options.directory);
  if(!uuid(options.cacheId))throw fault('RETENTION_CONFIGURATION');
  const marker=local(root,path.join(directory,'.vintern-retention-cache.json'));
  if(fs.existsSync(marker)) {
    const prior=read(marker);
    if(prior.schemaVersion!==1||prior.cacheId!==options.cacheId.toLowerCase()||prior.purpose!=='disposable-encrypted-backup-cache')throw fault('RETENTION_CACHE_IDENTITY');
  } else {
    if(fs.existsSync(directory)&&fs.readdirSync(directory).length)throw fault('RETENTION_FRESH_CACHE_REQUIRED');
    fs.mkdirSync(directory,{recursive:true});record(marker,{schemaVersion:1,cacheId:options.cacheId.toLowerCase(),purpose:'disposable-encrypted-backup-cache'});
  }
  return {directory,marker,markerSha256:digest(marker),cacheId:options.cacheId.toLowerCase()};
}
function cache(root, directory, expected) {
  directory=local(root,directory);const marker=local(root,path.join(directory,'.vintern-retention-cache.json'));
  if(!hex(expected))throw fault('RETENTION_CONFIGURATION');
  const value=read(marker,expected);
  if(value.schemaVersion!==1||!uuid(value.cacheId)||value.purpose!=='disposable-encrypted-backup-cache')throw fault('RETENTION_CACHE_IDENTITY');
  return {directory,marker,markerSha256:expected,cacheId:value.cacheId};
}
function fixturePolicy(entries, deps) {
  if(entries.some(entry=>entry.transfer.mode==='project-fixture')&&(process.env.NODE_ENV==='production'||deps.allowProjectFixture!==true))throw fault('RETENTION_PRODUCTION_OFFHOST_PROOF_REQUIRED');
}
function identity(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink())throw fault('RETENTION_FILE_CHANGED');
  if(stat.nlink!==1)throw fault('RETENTION_HARDLINK');
  return [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
}
function fileId(file) {const stat=fs.lstatSync(file,{bigint:true});return stat.dev.toString()+':'+stat.ino.toString();}
function catalog(root, managed, rows, receiptDirectory, deps) {
  const expected=new Set(['.vintern-retention-cache.json','.retention.lock']);
  for(const row of rows) {
    const receipt=path.basename(row.transfer.exportReceipt).toLowerCase();
    expected.add(receipt);expected.add(receipt.replace(/\.export\.json$/,'.vix'));
  }
  const actual=fs.readdirSync(local(root,managed.directory),{withFileTypes:true});
  if(actual.length>10000)throw fault('RETENTION_CATALOG_BUDGET');
  // Retired metadata remains valuable. Require its immutable native acknowledgement.
  for(const entry of actual.filter(entry=>entry.name.endsWith('.retired.json'))) {
    const file=local(root,path.join(managed.directory,entry.name)),tombstone=read(file);
    if(tombstone.schemaVersion!==1||!uuid(tombstone.exportId)||!uuid(tombstone.commandId)||!['smb3','project-fixture'].includes(tombstone.mode)||entry.name!==tombstone.exportId+'.retired.json'||!hex(tombstone.auditHash)||!hex(tombstone.exportReceiptHash))throw fault('RETENTION_CATALOG_CHANGED');
    if(tombstone.mode==='project-fixture'&&(process.env.NODE_ENV==='production'||deps.allowProjectFixture!==true))throw fault('RETENTION_PRODUCTION_OFFHOST_PROOF_REQUIRED');
    const receipt=local(root,path.join(managed.directory,tombstone.exportId+'.export.json'));
    const exported=read(receipt,tombstone.exportReceiptHash);
    const auditFile=local(root,tombstone.auditFile),auditRoot=path.join(receiptDirectory,tombstone.commandId+'.audit');
    if(path.dirname(auditFile)!==auditRoot||!/^\d{4}\.json$/.test(path.basename(auditFile)))throw fault('RETENTION_CATALOG_CHANGED');
    const acknowledged=read(auditFile,tombstone.auditHash);
    if(acknowledged.event!=='DELETED'||acknowledged.commandId!==tombstone.commandId||acknowledged.mode!==tombstone.mode||acknowledged.exportId!==tombstone.exportId||acknowledged.sha256!==exported.sha256||acknowledged.bytes!==exported.bytes||acknowledged.exportReceiptHash!==tombstone.exportReceiptHash||acknowledged.fileId!==tombstone.fileId||fs.existsSync(local(root,path.join(managed.directory,tombstone.exportId+'.vix'))))throw fault('RETENTION_CATALOG_CHANGED');
    expected.add(entry.name);expected.add(tombstone.exportId+'.export.json');
  }
  const seen=new Set();
  for(const entry of actual) {
    const name=entry.name.toLowerCase();
    if(!entry.isFile()||seen.has(name)||!expected.has(name))throw fault('RETENTION_CATALOG_CHANGED');
    seen.add(name);
  }
  if([...expected].some(name=>name!=='.retention.lock'&&!seen.has(name)))throw fault('RETENTION_CATALOG_CHANGED');
}
async function prove(root, entry, managed, signal) {
  if(!entry||Object.keys(entry).some(key=>!['transfer','transferReceiptHash'].includes(key))||!entry.transfer||!hex(entry.transferReceiptHash))throw fault('RETENTION_CONFIGURATION');
  const transfer={...entry.transfer,root};
  if(entry.transfer.root&&fs.realpathSync(entry.transfer.root)!==root)throw fault('RETENTION_ROOT_MISMATCH');
  const exportReceipt=local(root,transfer.exportReceipt);
  if(path.dirname(exportReceipt).toLowerCase()!==managed.directory.toLowerCase())throw fault('RETENTION_UNMANAGED_EXPORT');
  const proof=await verifyPublishedBackup({...transfer,expectedTransferReceiptHash:entry.transferReceiptHash},{signal});
  const envelope=local(root,proof.envelope);
  if(path.dirname(envelope).toLowerCase()!==managed.directory.toLowerCase()||path.basename(exportReceipt)!==proof.exportId+'.export.json')throw fault('RETENTION_UNMANAGED_EXPORT');
  return {...proof,identity:identity(envelope),fileId:fileId(envelope),transfer,transferReceiptHash:entry.transferReceiptHash};
}
async function planRetention(config, deps={}) {
  const allowed=['root','seriesId','planId','entries','cacheDirectory','expectedCacheMarkerHash','planDirectory','receiptDirectory','keepNewest','minimumAgeMs','maxDeletionBytes','maxVerificationBytes','budgetMs','powerShell'];
  if(!config||Object.keys(config).some(key=>!allowed.includes(key))||!uuid(config.seriesId)||!uuid(config.planId)||!Array.isArray(config.entries)||!integer(config.entries.length,1,500))throw fault('RETENTION_CONFIGURATION');
  const root=fs.realpathSync(config.root),keepNewest=config.keepNewest??3,minimumAgeMs=config.minimumAgeMs??30*86400000;
  const maxDeletionBytes=config.maxDeletionBytes??1073741824,maxVerificationBytes=config.maxVerificationBytes??536870912,budgetMs=config.budgetMs??60000,now=clock(deps);
  if(!integer(keepNewest,1,500)||!integer(minimumAgeMs,86400000,10*366*86400000)||!integer(maxDeletionBytes,1,68719476736)||!integer(maxVerificationBytes,80,2147483648)||!integer(budgetMs,1000,600000)||!integer(now,0,8640000000000000))throw fault('RETENTION_CONFIGURATION');
  fixturePolicy(config.entries,deps);
  const managed=cache(root,config.cacheDirectory,config.expectedCacheMarkerHash),planDirectory=local(root,config.planDirectory),receiptDirectory=local(root,config.receiptDirectory);
  if(config.seriesId.toLowerCase()!==managed.cacheId)throw fault('RETENTION_CACHE_IDENTITY');
  if([planDirectory,receiptDirectory].some(dir=>inside(managed.directory,dir)||inside(dir,managed.directory))||inside(planDirectory,receiptDirectory)||inside(receiptDirectory,planDirectory))throw fault('RETENTION_PATH_OVERLAP');
  const powerShell=pinnedPowerShell(config.powerShell),script=local(root,path.resolve(__dirname,'../deploy/windows/Remove-VInternEncryptedExport.ps1'));
  const storage=local(root,path.resolve(__dirname,'../deploy/windows/Use-ReleaseStorage.ps1'));
  const native={powerShell,script:{path:script,sha256:digest(script)},storage:{path:storage,sha256:digest(storage)}};
  const deadline=Date.now()+budgetMs,signal=AbortSignal.any([AbortSignal.timeout(budgetMs),...(deps.signal?[deps.signal]:[])]);
  const rows=[],seen=new Set();let verificationBytes=0;
  // Reject duplicate authorities and budgets before any expensive readback.
  for(const entry of config.entries) {
    if(!entry?.transfer||!hex(entry.transfer.expectedExportReceiptHash))throw fault('RETENTION_CONFIGURATION');
    const file=local(root,entry.transfer.exportReceipt),exported=read(file,entry.transfer.expectedExportReceiptHash);
    if(!uuid(exported.exportId)||seen.has(exported.exportId))throw fault('RETENTION_DUPLICATE_EXPORT');seen.add(exported.exportId);
    if(!integer(exported.bytes,80,maxVerificationBytes)||!Number.isSafeInteger(verificationBytes+exported.bytes))throw fault('RETENTION_VERIFICATION_BUDGET');
    verificationBytes+=exported.bytes;if(verificationBytes>maxVerificationBytes)throw fault('RETENTION_VERIFICATION_BUDGET');
  }
  catalog(root,managed,config.entries,receiptDirectory,deps);
  for(const entry of config.entries) {
    resources(root,deadline,signal);const proof=await prove(root,entry,managed,signal),completed=Date.parse(proof.completedAt);
    if(!Number.isFinite(completed)||completed>now)throw fault('RETENTION_TIMESTAMP_INVALID');rows.push(proof);
  }
  catalog(root,managed,rows,receiptDirectory,deps);
  rows.sort((a,b)=>Date.parse(b.completedAt)-Date.parse(a.completedAt)||a.exportId.localeCompare(b.exportId));
  const candidates=[],retained=[];let deletionBytes=0;
  rows.forEach((row,index)=>{if(index<keepNewest||now-Date.parse(row.completedAt)<minimumAgeMs)retained.push(row);else {candidates.push(row);deletionBytes+=row.bytes;}});
  if(deletionBytes>maxDeletionBytes)throw fault('RETENTION_DELETION_BUDGET');
  const planFile=local(root,path.join(planDirectory,config.planId.toLowerCase()+'.plan.json'));
  const plan={schemaVersion:1,root,seriesId:config.seriesId.toLowerCase(),planId:config.planId.toLowerCase(),planFile,receiptDirectory,cache:managed,native,actorSid:actorSid(),
    createdAt:new Date(now).toISOString(),expiresAt:new Date(now+3600000).toISOString(),keepNewest,minimumAgeMs,maxDeletionBytes,maxVerificationBytes,budgetMs,deletionBytes,candidates,retained,
    scope:'Local disposable encrypted cache only; preserve bundles, raw SQL, keys, receipts and remote copies. Not key escrow or production DR acceptance.'};
  fs.mkdirSync(planDirectory,{recursive:true});record(planFile,plan);return plan;
}
function nativeRemove(plan,row,timeout) {
  if(plan.native.script.path!==local(plan.root,path.resolve(__dirname,'../deploy/windows/Remove-VInternEncryptedExport.ps1')))throw fault('RETENTION_NATIVE_PATH_INVALID');
  if(digest(plan.native.script.path)!==plan.native.script.sha256)throw fault('RETENTION_NATIVE_CHANGED');
  if(plan.native.storage.path!==local(plan.root,path.resolve(__dirname,'../deploy/windows/Use-ReleaseStorage.ps1'))||digest(plan.native.storage.path)!==plan.native.storage.sha256)throw fault('RETENTION_NATIVE_CHANGED');
  pinnedPowerShell(plan.native.powerShell);
  const payload=Buffer.from(JSON.stringify({schemaVersion:1,root:plan.root,file:row.envelope,sha256:row.sha256,bytes:row.bytes,fileId:row.fileId})).toString('base64');
  const value=JSON.parse(execFileSync(plan.native.powerShell.path,['-NoLogo','-NoProfile','-NonInteractive','-File',plan.native.script.path,'-EncodedRequest',payload],{encoding:'utf8',windowsHide:true,timeout,maxBuffer:16384,stdio:['ignore','pipe','pipe']}).trim());
  if(value.schemaVersion!==1||value.status!=='DELETED'||value.sha256!==row.sha256||value.bytes!==row.bytes||value.fileId!==row.fileId||!/^S-1-\d+(?:-\d+)+$/.test(value.actorSid))throw fault('RETENTION_DELETE_ACK_UNKNOWN');
  return value;
}
async function applyRetention(input,deps={}) {
  if(!input||Object.keys(input).some(key=>!['root','plan','expectedPlanHash','commandId'].includes(key))||!uuid(input.commandId)||!hex(input.expectedPlanHash))throw fault('RETENTION_CONFIGURATION');
  const root=fs.realpathSync(input.root),planFile=local(root,input.plan),plan=read(planFile,input.expectedPlanHash),now=clock(deps);
  if(plan.schemaVersion!==1||plan.root!==root||plan.planFile!==planFile||!uuid(plan.planId)||!Array.isArray(plan.candidates)||!Array.isArray(plan.retained)||!plan.retained.length||plan.candidates.length+plan.retained.length>500)throw fault('RETENTION_PLAN_INVALID');
  const receiptDirectory=local(root,plan.receiptDirectory),receiptFile=local(root,path.join(receiptDirectory,input.commandId.toLowerCase()+'.retention.json'));
  const requestHash=crypto.createHash('sha256').update(JSON.stringify({planFile,planHash:input.expectedPlanHash})).digest('hex');
  if(fs.existsSync(receiptFile)) {
    const prior=read(receiptFile);if(prior.schemaVersion!==1||prior.commandId!==input.commandId.toLowerCase()||prior.planId!==plan.planId||prior.requestHash!==requestHash)throw fault('RETENTION_INTENT_CONFLICT');
    if(!['VERIFIED','MOCK VERIFIED','FAILED'].includes(prior.status))throw fault('RETENTION_OUTCOME_UNKNOWN');return prior;
  }
  const rows=[...plan.candidates,...plan.retained],created=Date.parse(plan.createdAt),expires=Date.parse(plan.expiresAt);
  if(!integer(plan.keepNewest,1,500)||!integer(plan.minimumAgeMs,86400000,10*366*86400000)||!integer(plan.maxDeletionBytes,1,68719476736)||!integer(plan.maxVerificationBytes,80,2147483648)||!integer(plan.budgetMs,1000,600000)||!Number.isFinite(created)||!Number.isFinite(expires)||expires-created!==3600000||!integer(now,0,8640000000000000))throw fault('RETENTION_PLAN_INVALID');
  const ids=new Set(),paths=new Set();let total=0;
  for(const row of rows) {
    const file=local(root,row.envelope).toLowerCase(),completed=Date.parse(row.completedAt);
    if(!uuid(row.exportId)||ids.has(row.exportId)||paths.has(file)||!hex(row.sha256)||!integer(row.bytes,80,plan.maxVerificationBytes)||!/^\d+:\d+$/.test(row.fileId)||!Number.isFinite(completed)||completed>created||!['VERIFIED','MOCK VERIFIED'].includes(row.status))throw fault('RETENTION_PLAN_INVALID');
    ids.add(row.exportId);paths.add(file);total+=row.bytes;
  }
  const sorted=[...rows].sort((a,b)=>Date.parse(b.completedAt)-Date.parse(a.completedAt)||a.exportId.localeCompare(b.exportId));
  const expected=sorted.filter((row,index)=>index>=plan.keepNewest&&created-Date.parse(row.completedAt)>=plan.minimumAgeMs);
  const deletionBytes=expected.reduce((sum,row)=>sum+row.bytes,0);
  if(total>plan.maxVerificationBytes||deletionBytes>plan.maxDeletionBytes||deletionBytes!==plan.deletionBytes||JSON.stringify(expected.map(row=>row.exportId))!==JSON.stringify(plan.candidates.map(row=>row.exportId)))throw fault('RETENTION_PLAN_INVALID');
  fixturePolicy([...plan.candidates,...plan.retained],deps);
  if(!plan.native||plan.native.script?.path!==local(root,path.resolve(__dirname,'../deploy/windows/Remove-VInternEncryptedExport.ps1'))||!hex(plan.native.script.sha256)||digest(plan.native.script.path)!==plan.native.script.sha256)throw fault('RETENTION_NATIVE_PATH_INVALID');
  if(plan.native.storage?.path!==local(root,path.resolve(__dirname,'../deploy/windows/Use-ReleaseStorage.ps1'))||!hex(plan.native.storage.sha256)||digest(plan.native.storage.path)!==plan.native.storage.sha256)throw fault('RETENTION_NATIVE_PATH_INVALID');
  pinnedPowerShell(plan.native.powerShell);
  if(now>=expires||now<created)throw fault('RETENTION_PLAN_EXPIRED');
  deps.signal?.throwIfAborted();
  const actor=actorSid(),managed=cache(root,plan.cache.directory,plan.cache.markerSha256),lock=local(root,path.join(managed.directory,'.retention.lock'));
  if(plan.seriesId!==managed.cacheId||inside(managed.directory,receiptDirectory)||inside(receiptDirectory,managed.directory)||inside(managed.directory,planFile)||inside(path.dirname(planFile),managed.directory))throw fault('RETENTION_PATH_OVERLAP');
  let lockFd;try{lockFd=fs.openSync(lock,'wx',0o600);}catch{throw fault('RETENTION_LOCKED');}
  fs.writeFileSync(lockFd,JSON.stringify({commandId:input.commandId,planHash:input.expectedPlanHash,ownerPid:process.pid}));fs.fsyncSync(lockFd);
  fs.mkdirSync(receiptDirectory,{recursive:true});
  const auditDirectory=local(root,path.join(receiptDirectory,input.commandId.toLowerCase()+'.audit'));fs.mkdirSync(auditDirectory);
  const state={schemaVersion:1,commandId:input.commandId.toLowerCase(),planId:plan.planId,requestHash,status:'PROCESSING',actorSid:actor,ownerPid:process.pid,startedAt:new Date(now).toISOString(),completedAt:null,deleted:[],current:null,auditEvents:0};
  record(receiptFile,state);
  const audit=(event,extra={})=>{const file=local(root,path.join(auditDirectory,String(state.auditEvents).padStart(4,'0')+'.json'));record(file,{event,commandId:state.commandId,actorSid:state.actorSid,planHash:input.expectedPlanHash,at:new Date(clock(deps)).toISOString(),...extra});state.auditEvents++;return {file,sha256:digest(file)};};
  const save=()=>record(receiptFile,state,true);let uncertain=false;
  const remaining=Math.min(plan.budgetMs,expires-now),deadline=Date.now()+remaining,signal=AbortSignal.any([AbortSignal.timeout(remaining),...(deps.signal?[deps.signal]:[])]);
  try {
    audit('CREATED');save();
    // All retained/candidate proofs must pass before any destructive action.
    for(const row of [...plan.retained,...plan.candidates]) {
      resources(root,deadline,signal);local(root,row.envelope);
      if(identity(row.envelope)!==row.identity)throw fault('RETENTION_FILE_CHANGED');
      const proof=await prove(root,{transfer:row.transfer,transferReceiptHash:row.transferReceiptHash},managed,signal);
      if(['exportId','status','sha256','bytes','identity','fileId','remoteEnvelope','completedAt','sourceManifestHash','targetId'].some(key=>proof[key]!==row[key]))throw fault('RETENTION_AUTHORITY_CHANGED');
    }
    catalog(root,managed,[...plan.retained,...plan.candidates],receiptDirectory,deps);
    for(const row of plan.candidates) {
      resources(root,deadline,signal);if(clock(deps)>=expires)throw fault('RETENTION_PLAN_EXPIRED');cache(root,managed.directory,managed.markerSha256);local(root,row.envelope);
      if(identity(row.envelope)!==row.identity)throw fault('RETENTION_FILE_CHANGED');
      state.current={exportId:row.exportId,envelope:row.envelope,sha256:row.sha256,phase:'DELETING'};uncertain=true;audit('DELETING',state.current);save();
      await deps.beforeUnlink?.(row);resources(root,deadline,signal);if(clock(deps)>=expires)throw fault('RETENTION_PLAN_EXPIRED');
      const ack=nativeRemove(plan,row,Math.max(1,Math.min(30000,deadline-Date.now())));
      if(ack.actorSid!==actor)throw fault('RETENTION_ACTOR_CHANGED');
      state.deleted.push({exportId:row.exportId,sha256:row.sha256,bytes:row.bytes,fileId:ack.fileId,mode:row.transfer.mode,exportReceiptHash:row.transfer.expectedExportReceiptHash,actorSid:ack.actorSid});state.current=null;
      const event=audit('DELETED',state.deleted.at(-1));
      record(local(root,path.join(managed.directory,row.exportId+'.retired.json')),{schemaVersion:1,exportId:row.exportId,commandId:state.commandId,mode:row.transfer.mode,fileId:ack.fileId,exportReceiptHash:row.transfer.expectedExportReceiptHash,auditFile:event.file,auditHash:event.sha256});
      save();uncertain=false;
    }
    state.status=plan.candidates.concat(plan.retained).some(row=>row.status==='MOCK VERIFIED')?'MOCK VERIFIED':'VERIFIED';
    state.completedAt=new Date(clock(deps)).toISOString();audit('COMPLETED');save();return state;
  } catch(error) {
    state.status=uncertain?'OUTCOME_UNKNOWN':'FAILED';state.errorCode=error.code??'RETENTION_FAILED';state.completedAt=new Date(clock(deps)).toISOString();save();throw error;
  } finally {
    fs.closeSync(lockFd);if(!uncertain)fs.unlinkSync(lock);
  }
}
module.exports={initializeRetentionCache,planRetention,applyRetention};
if(require.main===module) {
  require('./project-storage.cjs')();const abort=new AbortController();process.once('SIGINT',()=>abort.abort());process.once('SIGTERM',()=>abort.abort());
  (async()=>{const mode=process.argv[2],root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'));
    if(process.argv.length!==4||!['init','plan','apply'].includes(mode))throw fault('RETENTION_CONFIGURATION');
    const config=read(local(root,process.argv[3]));if(config.root&&fs.realpathSync(config.root)!==root)throw fault('RETENTION_ROOT_MISMATCH');
    const result=await ({init:initializeRetentionCache,plan:planRetention,apply:applyRetention}[mode])({...config,root},{signal:abort.signal});console.log(JSON.stringify(result));
  })().catch(error=>{console.error(error.code??'RETENTION_REJECTED');process.exitCode=1;});
}
