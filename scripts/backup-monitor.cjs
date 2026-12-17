/* Read-only integrity/freshness monitor. Never creates backups, restores SQL, deletes or sends alerts. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath:local}=require('./project-storage.cjs'),{verify}=require('./backup-bundle.cjs');
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const timestamp=value=>typeof value==='string'?Date.parse(value):NaN;
function boundedBytes(file,maximum){
 const fd=fs.openSync(file,'r');try{
  const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>maximum)throw Error('INVALID_METADATA');
  const buffer=Buffer.alloc(maximum+1);let used=0;
  while(used<buffer.length){const count=fs.readSync(fd,buffer,used,buffer.length-used,null);if(!count)break;used+=count;}
  if(used>maximum)throw Error('INVALID_METADATA');return buffer.subarray(0,used);
 }finally{fs.closeSync(fd);}
}
function inspectBackup(options){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>!['root','bundle','expectedManifestHash','lastAttemptReceipt','maxAgeMs','maxVerificationBytes','maxEntries','now'].includes(key)))throw Error('Invalid backup monitor configuration');
 const {root:rawRoot,bundle:rawBundle,expectedManifestHash,lastAttemptReceipt}=options;
 const maxAgeMs=options.maxAgeMs??86400000,maxVerificationBytes=options.maxVerificationBytes??268435456,maxEntries=options.maxEntries??10000,now=options.now??Date.now();
 if(!integer(maxAgeMs,1,2678400000)||!integer(maxVerificationBytes,1,68719476736)||!integer(maxEntries,1,100000)||!integer(now,0,8640000000000000)||!/^[a-f0-9]{64}$/.test(expectedManifestHash??'')||typeof rawBundle!=='string'||!path.isAbsolute(rawBundle)||lastAttemptReceipt!==undefined&&(typeof lastAttemptReceipt!=='string'||!lastAttemptReceipt||!path.isAbsolute(lastAttemptReceipt)))throw Error('Invalid backup monitor configuration');
 const root=fs.realpathSync(rawRoot),bundle=local(root,rawBundle),manifestFile=local(root,path.join(bundle,'manifest.json'));
 const attemptFile=lastAttemptReceipt?local(root,lastAttemptReceipt):null;
 const report={schemaVersion:1,checkedAt:new Date(now).toISOString(),health:'unknown',bundleIntegrity:'NOT VERIFIED',bundleCreatedAt:null,ageMs:null,maxAgeMs,verifiedBytes:null,sqlArtifactIncluded:null,sqlRestore:'NOT VERIFIED',offHostCopy:'NOT VERIFIED',alerts:[],scope:'Artifact bundle integrity and freshness only; no SQL restore, cross-store consistency, key escrow or production DR acceptance'};
 const alert=(code,severity='error')=>report.alerts.push({code,severity});
 const finish=()=>{
  if(attemptFile){try{
   const attempt=JSON.parse(boundedBytes(attemptFile,65536).toString('utf8').replace(/^\uFEFF/,'')),completed=timestamp(attempt.completedAt);
   if(!['VERIFIED','FAILED','SAFE_STOP'].includes(attempt.status)||!Number.isFinite(completed)||completed>now+60000)throw Error('INVALID_ATTEMPT');
   if(attempt.status!=='VERIFIED'&&(report.bundleCreatedAt===null||completed>=timestamp(report.bundleCreatedAt))){report.health='failed';alert('BACKUP_LAST_ATTEMPT_FAILED');}
  }catch{if(report.health==='healthy')report.health='unknown';alert('BACKUP_ATTEMPT_UNAVAILABLE','warning');}}
  return report;
 };
 try{
  const stat=fs.statSync(manifestFile);
  if(!stat.isFile())throw Error('INVALID_MANIFEST');
  if(stat.size>1048576){alert('BACKUP_VERIFICATION_BUDGET','warning');return finish();}
  const manifestBytes=boundedBytes(manifestFile,1048576);
  if(crypto.createHash('sha256').update(manifestBytes).digest('hex')!==expectedManifestHash)throw Error('HASH_MISMATCH');
  const manifest=JSON.parse(manifestBytes.toString('utf8'));
  if(manifest.schemaVersion!==1||!Array.isArray(manifest.entries))throw Error('INVALID_MANIFEST');
  const created=timestamp(manifest.createdAt);
  if(!Number.isFinite(created)||created>now+60000)throw Error('INVALID_TIMESTAMP');
  let bytes=0;
  for(const entry of manifest.entries){if(!entry||!integer(entry.bytes,0,Number.MAX_SAFE_INTEGER)||!Number.isSafeInteger(bytes+entry.bytes))throw Error('INVALID_MANIFEST');bytes+=entry.bytes;}
  report.bundleCreatedAt=manifest.createdAt;report.ageMs=Math.max(0,now-created);
  if(manifest.entries.length>maxEntries||bytes>maxVerificationBytes){alert('BACKUP_VERIFICATION_BUDGET','warning');return finish();}
  verify({root,bundle,expectedManifestHash,maxEntries,maxVerificationBytes});
  report.bundleIntegrity='VERIFIED';report.verifiedBytes=bytes;report.sqlArtifactIncluded=manifest.sqlIncluded;
  report.health=report.ageMs>maxAgeMs?'stale':'healthy';
  if(report.health==='stale')alert('BACKUP_STALE');
 }catch(error){if(error.code==='BACKUP_VERIFICATION_BUDGET')alert('BACKUP_VERIFICATION_BUDGET','warning');else{report.health='failed';report.bundleIntegrity='FAILED';alert(error.code==='ENOENT'?'BACKUP_MISSING':'BACKUP_INTEGRITY_FAILED');}}
 return finish();
}
module.exports={inspectBackup};
if(require.main===module){
 require('./project-storage.cjs')();
 try{
  const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),configFile=local(root,process.argv[2]);
  if(!fs.statSync(configFile).isFile()||fs.statSync(configFile).size>65536)throw Error('INVALID_CONFIGURATION');
  const config=JSON.parse(fs.readFileSync(configFile,'utf8').replace(/^\uFEFF/,''));
  if(Object.hasOwn(config,'now'))throw Error('CLOCK_OVERRIDE_FORBIDDEN');
  if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');
  const report=inspectBackup({...config,root});console.log(JSON.stringify(report));if(report.health!=='healthy')process.exitCode=1;
 }catch{console.error('Invalid backup monitor configuration; inspect the private operator input.');process.exitCode=2;}
}
