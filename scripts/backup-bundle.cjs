/* Project-local artifact backup. AES-256-GCM key is supplied separately and NEVER copied into the bundle. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function local(root,value){
 const full=path.resolve(value),relative=path.relative(root,full);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Path must be inside project storage');
 if(relative.split(/[\\/]/).some(part=>/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('Unsafe Windows backup path');
 let cursor=full;while(path.relative(root,cursor)!==''){if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse paths forbidden');const parent=path.dirname(cursor);if(parent===cursor)throw Error('Path must be inside project storage');cursor=parent;}
 let ancestor=full;while(!fs.existsSync(ancestor))ancestor=path.dirname(ancestor);
 return path.join(fs.realpathSync(ancestor),path.relative(ancestor,full));
}
const budgetFailure=()=>Object.assign(Error('SAFE_STOP_BACKUP_VERIFICATION_BUDGET'),{code:'BACKUP_VERIFICATION_BUDGET'});
const digest=(file,maxBytes=1099511627776,exactBytes)=>{
 const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),fd=fs.openSync(file,'r');
 try{const before=fs.fstatSync(fd);if(!before.isFile()||exactBytes!==undefined&&before.size!==exactBytes)throw Error('Backup integrity mismatch');if(before.size>maxBytes)throw budgetFailure();let count,total=0;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0){total+=count;if(total>maxBytes||total>before.size)throw budgetFailure();hash.update(buffer.subarray(0,count));}if(total!==before.size||fs.fstatSync(fd).size!==total||exactBytes!==undefined&&total!==exactBytes)throw Error('Backup input changed during hashing');return hash.digest('hex');}finally{buffer.fill(0);fs.closeSync(fd);}
};
function fileIdentity(stat){if(stat.ino===0n)throw Error('Backup file identity unavailable');return stat.dev+':'+stat.ino;}
function readSmall(file,maxBytes,exactBytes,observeIdentity){
 const fd=fs.openSync(file,'r');let buffer,returned=false;
 try{
  const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>maxBytes||exactBytes!==undefined&&stat.size!==exactBytes)throw Error('Backup input size/key limit exceeded');
  if(observeIdentity)observeIdentity(fileIdentity(fs.fstatSync(fd,{bigint:true})));buffer=Buffer.alloc(stat.size+1);let bytes=0;
  for(;;){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,null);if(!count)break;bytes+=count;if(bytes>maxBytes||bytes>stat.size)throw Error('Backup input size/key limit exceeded');}
  if(bytes!==stat.size||fs.fstatSync(fd).size!==bytes||exactBytes!==undefined&&bytes!==exactBytes)throw Error('Backup input changed');returned=true;return buffer.subarray(0,bytes);
 }finally{if(!returned)buffer?.fill(0);try{fs.closeSync(fd);}catch(error){buffer?.fill(0);throw error;}}
}
function copyBounded(root,source,target,maxBytes,{key,protectedIdentities,protectedPaths=[]}={}){
 const input=fs.openSync(source,'r'),buffer=Buffer.alloc(65536),hash=crypto.createHash('sha256');let output,candidate,bytes=0,nextCheck=0;
 try{
  const before=fs.fstatSync(input),disk=fs.statfsSync(root);if(!before.isFile()||before.size>maxBytes||disk.bavail*disk.bsize<before.size+1073741824)throw Error('SAFE_STOP_BACKUP_STORAGE_BUDGET');
  if(protectedIdentities){const actual=fileIdentity(fs.fstatSync(input,{bigint:true}));if(protectedIdentities.has(actual)||protectedPaths.some(file=>fileIdentity(fs.statSync(local(root,file),{bigint:true}))===actual))throw Error('Protected encryption key and plaintext secrets must remain outside copied source trees');}
  if(key&&before.size===32)candidate=Buffer.alloc(32);
  output=fs.openSync(target,'wx',0o600);
  for(;;){
   const count=fs.readSync(input,buffer,0,buffer.length,null);if(!count)break;const previous=bytes;bytes+=count;
   if(bytes>maxBytes||bytes>before.size)throw Error('Source changed beyond backup size limit');let chunk=buffer.subarray(0,count);
   if(candidate){chunk.copy(candidate,previous);if(bytes<32)continue;if(crypto.timingSafeEqual(candidate,key))throw Error('Encryption key must remain outside copied source trees');chunk=candidate;}
   if(bytes>=nextCheck){const free=fs.statfsSync(root);if(free.bavail*free.bsize<1073741824+chunk.length)throw Error('SAFE_STOP_BACKUP_STORAGE_BUDGET');nextCheck=bytes+4194304;}
   let offset=0;while(offset<chunk.length){const wrote=fs.writeSync(output,chunk,offset,chunk.length-offset);if(wrote<1)throw Error('Backup write incomplete');offset+=wrote;}hash.update(chunk);
  }
  if(bytes!==before.size||fs.fstatSync(input).size!==bytes)throw Error('Source changed while being backed up');fs.fsyncSync(output);return {bytes,sha256:hash.digest('hex')};
 }finally{buffer.fill(0);candidate?.fill(0);try{if(output!==undefined)fs.closeSync(output);}finally{fs.closeSync(input);}}
}
function files(root,{maxEntries=100000,maxBytes=1099511627776,maxFiles=100000}={}){
 const result=[];let count=0,total=0;
 function walk(dir,depth=0){
  if(depth>64)throw budgetFailure();const directory=fs.opendirSync(dir);
  try{for(let entry;(entry=directory.readSync())!==null;){
   if(++count>maxEntries)throw budgetFailure();
   const full=path.join(dir,entry.name),stat=fs.lstatSync(full);
   if(entry.isSymbolicLink()||stat.isSymbolicLink())throw Error('Reparse backup entries forbidden');
   if(stat.isDirectory())walk(full,depth+1);
   else if(stat.isFile()){total+=stat.size;if(!Number.isSafeInteger(total)||total>maxBytes||result.length>=maxFiles)throw budgetFailure();result.push(full);}
   else throw Error('Unsupported backup entry');
  }}finally{directory.closeSync();}
 }walk(root);return result;
}
function safeRelative(name){if(typeof name!=='string'||!name||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||path.isAbsolute(name)||name.includes(':'))throw Error('Invalid manifest path');return name;}
function backup({root,output,uploads,configuration,secrets,keyFile,sqlBackup,maxBytes=268435456}){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1099511627776||!Array.isArray(secrets)||secrets.length>64)throw Error('Invalid backup limits');
 root=fs.realpathSync(root);output=local(root,output);uploads=local(root,uploads);configuration=local(root,configuration);keyFile=local(root,keyFile);
 if(fs.existsSync(output))throw Error('Fresh bundle directory required');
 if([uploads,configuration].some(dir=>output.startsWith(dir+path.sep)))throw Error('Backup output cannot be inside a source');
 const protectedIdentities=new Set();let keyIdentity;const key=readSmall(keyFile,32,32,id=>{keyIdentity=id;protectedIdentities.add(id);});let payload;
 try{
 const sources=[];
 for(const [kind,dir]of [['uploads',uploads],['configuration',configuration]])for(const source of files(dir)){
  local(root,source);
  if(kind==='configuration'&&(/(^|[\\/])\.env(?:\.|$)/i.test(source)||/\.(?:pem|pfx|key)$/i.test(source)))throw Error('Secrets must use the encrypted secrets input');
  sources.push({source,name:kind+'/'+path.relative(dir,source).split(path.sep).join('/')});
 }
 if(sqlBackup)sources.push({source:local(root,sqlBackup),name:'database/database.bak'});
 // Combined copied files plus encrypted secrets and two manifest files must fit
 // the existing verifier's 100,000-file ceiling across both source trees.
 if(sources.length+3>100000)throw budgetFailure();
 const secretEntries=secrets.map(file=>local(root,file));
 if(secretEntries.some(file=>fs.statSync(file).size>1048576)||secretEntries.reduce((n,file)=>n+fs.statSync(file).size,0)>8388608)throw Error('Secret payload size limit exceeded');
 if(secretEntries.some(file=>file===keyFile))throw Error('Do not back up the encryption key with the secrets');
 if(sources.some(entry=>entry.source===keyFile||secretEntries.includes(entry.source)))throw Error('Encryption key and plaintext secrets must be outside copied source trees');
 const identity=file=>fileIdentity(fs.statSync(file,{bigint:true}));for(const file of [keyFile,...secretEntries])protectedIdentities.add(identity(file));
 if(secretEntries.some(file=>identity(file)===keyIdentity)||sources.some(entry=>protectedIdentities.has(identity(entry.source))))throw Error('Encryption key and plaintext secrets must be outside copied source trees');
 for(const entry of sources)if(fs.statSync(entry.source).size===32){const value=readSmall(entry.source,32,32);try{if(crypto.timingSafeEqual(value,key))throw Error('Encryption key must remain outside copied source trees');}finally{value.fill(0);}}
 const bytes=[...sources.map(s=>s.source),...secretEntries].reduce((n,file)=>n+fs.statSync(file).size,0);
 const stat=fs.statfsSync(root);if(bytes>maxBytes||stat.bavail*stat.bsize<bytes+1073741824)throw Error('SAFE_STOP_BACKUP_STORAGE_BUDGET');
 const began=performance.now();let secretBytes=0;
 payload=Buffer.from(JSON.stringify(secretEntries.map((file,index)=>{const body=readSmall(file,1048576,undefined,id=>{if(id===keyIdentity||id===identity(keyFile))throw Error('Do not back up the encryption key with the secrets');protectedIdentities.add(id);});try{secretBytes+=body.length;if(secretBytes>8388608||secretBytes>maxBytes)throw Error('Secret payload size limit exceeded');return {name:path.basename(file),index,data:body.toString('base64')};}finally{body.fill(0);}})));
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),encrypted=Buffer.concat([Buffer.from('VIB1'),iv,cipher.update(payload),cipher.final(),cipher.getAuthTag()]);payload.fill(0);
 fs.mkdirSync(output,{recursive:true});const manifest={schemaVersion:1,createdAt:new Date().toISOString(),encryption:'AES-256-GCM',sqlIncluded:!!sqlBackup,entries:[],scope:'File integrity and encrypted secret snapshots. SQL restore and cross-store consistency must be qualified separately.'};
 let copiedBytes=0;
 for(const {source,name}of sources){
  const target=local(root,path.join(output,name));fs.mkdirSync(path.dirname(target),{recursive:true});const copied=copyBounded(root,source,target,maxBytes-secretBytes-copiedBytes,{key,protectedIdentities,protectedPaths:[keyFile,...secretEntries]});copiedBytes+=copied.bytes;
  if(digest(target,copied.bytes,copied.bytes)!==copied.sha256||digest(source,copied.bytes,copied.bytes)!==copied.sha256)throw Error('Source changed while being backed up; bundle is incomplete');
  manifest.entries.push({name,bytes:copied.bytes,sha256:copied.sha256});
 }
 const beforeSecret=fs.statfsSync(root);if(beforeSecret.bavail*beforeSecret.bsize<encrypted.length+1073741824)throw Error('SAFE_STOP_BACKUP_STORAGE_BUDGET');
 const secretName='secrets.aesgcm';fs.writeFileSync(path.join(output,secretName),encrypted,{flag:'wx',mode:0o600});manifest.entries.push({name:secretName,bytes:encrypted.length,sha256:digest(path.join(output,secretName))});
 manifest.elapsedMs=performance.now()-began;const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)),beforeManifest=fs.statfsSync(root);if(manifestBytes.length>33554432||beforeManifest.bavail*beforeManifest.bsize<manifestBytes.length+64+1073741824)throw Error('SAFE_STOP_BACKUP_STORAGE_BUDGET');fs.writeFileSync(path.join(output,'manifest.json'),manifestBytes,{flag:'wx'});
 const manifestHash=digest(path.join(output,'manifest.json'));fs.writeFileSync(path.join(output,'manifest.sha256'),manifestHash,{flag:'wx'});
 return {manifestHash,bytes:copiedBytes+secretBytes,elapsedMs:manifest.elapsedMs,sqlIncluded:!!sqlBackup};
 }finally{payload?.fill(0);key.fill(0);}
}
function verify({root,bundle,expectedManifestHash,maxEntries=200016,maxVerificationBytes=1099511627776}){
 // Source enumeration allows 100,000 nodes per tree. The output needs both
 // trees plus root/SQL/secrets/manifest entries. File ceiling stays 100,000.
 // Explicit bounded overrides allow older deep directory layouts to restore.
 if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>16000000||!Number.isSafeInteger(maxVerificationBytes)||maxVerificationBytes<1||maxVerificationBytes>1099511627776)throw Error('Invalid backup verification limits');
 root=fs.realpathSync(root);bundle=local(root,bundle);const manifestFile=local(root,path.join(bundle,'manifest.json'));
 const manifestBytes=readSmall(manifestFile,33554432);if(!/^[a-f0-9]{64}$/.test(expectedManifestHash??'')||crypto.createHash('sha256').update(manifestBytes).digest('hex')!==expectedManifestHash)throw Error('Manifest integrity mismatch; use the separately retained manifest hash');
 const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes));
 if(manifest.schemaVersion!==1||!Array.isArray(manifest.entries)||manifest.entries.length>100000)throw Error('Invalid backup manifest');
 const actual=files(bundle,{maxEntries,maxBytes:maxVerificationBytes}).map(f=>path.relative(bundle,f).split(path.sep).join('/')).filter(n=>!['manifest.json','manifest.sha256'].includes(n));
 const names=new Set();
 for(const entry of manifest.entries){const name=safeRelative(entry.name);if(names.has(name))throw Error('Duplicate manifest path');names.add(name);const file=local(root,path.join(bundle,name));if(!file.startsWith(bundle+path.sep)||!Number.isSafeInteger(entry.bytes)||entry.bytes<0||digest(file,entry.bytes,entry.bytes)!==entry.sha256)throw Error('Backup integrity mismatch');}
 if(!names.has('secrets.aesgcm')||manifest.sqlIncluded!==names.has('database/database.bak'))throw Error('Incomplete backup manifest');
 if(actual.length!==names.size||actual.some(n=>!names.has(n)))throw Error('Unmanifested backup content');
 return manifest;
}
function restore(options){return restoreOperation(options,false);}
function verifyRestoredFiles(options){return restoreOperation(options,true);}
function restoreOperation(options,readOnly){
 const {root:rawRoot,bundle:rawBundle,target:rawTarget,keyFile,expectedManifestHash}=options,root=fs.realpathSync(rawRoot),bundle=local(root,rawBundle),target=local(root,rawTarget);
 if(!readOnly&&fs.existsSync(target))throw Error('Restore requires a fresh isolated target; existing files are never replaced');
 if(target===bundle||target.startsWith(bundle+path.sep)||bundle.startsWith(target+path.sep))throw Error('Restore target must be outside the backup bundle');
 if(readOnly&&(!fs.existsSync(target)||!fs.statSync(target).isDirectory()))throw Error('Read-back requires an existing isolated restore target');
 const manifest=verify({root,bundle,expectedManifestHash,maxEntries:options.maxEntries,maxVerificationBytes:options.maxVerificationBytes}),keyPath=local(root,keyFile),key=readSmall(keyPath,32,32);let clear,clearPart,finalPart;
 try{
 const secretEntry=manifest.entries.find(entry=>entry.name==='secrets.aesgcm'),data=readSmall(local(root,path.join(bundle,'secrets.aesgcm')),12582912,secretEntry.bytes);
 if(crypto.createHash('sha256').update(data).digest('hex')!==secretEntry.sha256)throw Error('Encrypted secret integrity mismatch');
 if(data.length<32||data.subarray(0,4).toString()!=='VIB1')throw Error('Invalid encrypted secrets');
 const decipher=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(4,16));decipher.setAuthTag(data.subarray(-16));
 clearPart=decipher.update(data.subarray(16,-16));finalPart=decipher.final();clear=Buffer.concat([clearPart,finalPart]);const secrets=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear)),indices=new Set();let secretBytes=0;
 if(!Array.isArray(secrets)||secrets.length>64)throw Error('Invalid secret entries');
 for(const s of secrets){if(!s||typeof s.name!=='string'||!s.name||s.name.length>255||path.basename(s.name)!==s.name||/[:\\/]/.test(s.name)||!Number.isSafeInteger(s.index)||s.index<0||s.index>63||indices.has(s.index)||typeof s.data!=='string'||s.data.length>1398104||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s.data))throw Error('Invalid secret entries');safeRelative(s.name);local(root,path.join(target,'secrets',String(s.index),s.name));indices.add(s.index);const decoded=Buffer.from(s.data,'base64');try{if(decoded.toString('base64')!==s.data)throw Error('Invalid secret entries');secretBytes+=decoded.length;if(decoded.length>1048576||secretBytes>8388608)throw Error('Secret payload size limit exceeded');}finally{decoded.fill(0);}}
 const expected=new Map(),copiedEntries=manifest.entries.filter(e=>e.name!=='secrets.aesgcm');
 const expect=(name,bytes,sha256)=>{local(root,path.join(target,name));const normalized=name.toLowerCase();if(expected.has(normalized))throw Error('Duplicate restored path');expected.set(normalized,{name,bytes,sha256});};
 for(const entry of copiedEntries)expect(entry.name,entry.bytes,entry.sha256);
 for(const secret of secrets){const body=Buffer.from(secret.data,'base64');try{expect('secrets/'+secret.index+'/'+secret.name,body.length,crypto.createHash('sha256').update(body).digest('hex'));}finally{body.fill(0);}}
 const began=performance.now();
 if(readOnly){
  // Decrypted secret files add at most 64 files and 128 directory entries.
  // Source-bundle limits stay unchanged; read-back receives only that derived allowance.
  const actual=files(target,{maxEntries:(options.maxEntries??200016)+128,maxBytes:(options.maxVerificationBytes??1099511627776)+secretBytes,maxFiles:100064});
  const seen=new Set();
  for(const file of actual){const name=path.relative(target,file).split(path.sep).join('/'),normalized=name.toLowerCase(),entry=expected.get(normalized);if(!entry)throw Error('Unmanifested restored content');if(seen.has(normalized))throw Error('Duplicate restored path');seen.add(normalized);if(digest(local(root,file),entry.bytes,entry.bytes)!==entry.sha256)throw Error('Restored file integrity mismatch');}
  if(seen.size!==expected.size||[...expected.keys()].some(name=>!seen.has(name)))throw Error('Restored file integrity mismatch: incomplete target');
  return {status:'VERIFIED',scope:'RESTORED_FILE_INTEGRITY',files:expected.size,elapsedMs:performance.now()-began,sqlIncluded:manifest.sqlIncluded,sqlRestored:false};
 }
 const bytes=manifest.entries.reduce((n,e)=>n+e.bytes,0),stat=fs.statfsSync(root);if(stat.bavail*stat.bsize<bytes+1073741824)throw Error('SAFE_STOP_RESTORE_STORAGE_BUDGET');
 fs.mkdirSync(target,{recursive:true});
 for(const entry of manifest.entries.filter(e=>e.name!=='secrets.aesgcm')){const destination=local(root,path.join(target,entry.name));fs.mkdirSync(path.dirname(destination),{recursive:true});const copied=copyBounded(root,path.join(bundle,entry.name),destination,entry.bytes,{key});if(copied.bytes!==entry.bytes||copied.sha256!==entry.sha256||digest(destination,entry.bytes,entry.bytes)!==entry.sha256)throw Error('Restored file integrity mismatch');}
 for(const secret of secrets){const destination=local(root,path.join(target,'secrets',String(secret.index),secret.name)),body=Buffer.from(secret.data,'base64');try{fs.mkdirSync(path.dirname(destination),{recursive:true});const free=fs.statfsSync(root);if(free.bavail*free.bsize<body.length+1073741824)throw Error('SAFE_STOP_RESTORE_STORAGE_BUDGET');fs.writeFileSync(destination,body,{flag:'wx',mode:0o600});}finally{body.fill(0);}}
 return {files:manifest.entries.length,elapsedMs:performance.now()-began,sqlIncluded:manifest.sqlIncluded,sqlRestored:false};
 }finally{key.fill(0);clear?.fill(0);clearPart?.fill(0);finalPart?.fill(0);}
}
module.exports={backup,verify,restore,verifyRestoredFiles};
if(require.main===module){require('./project-storage.cjs')();const configPath=process.argv[3],mode=process.argv[2];if(!['backup','verify','restore','verifyRestoredFiles'].includes(mode)||!configPath)throw Error('Use backup-bundle.cjs backup|verify|restore|verifyRestoredFiles project-local-config.json');const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'))),config=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readSmall(local(root,configPath),65536)));if(config.root&&fs.realpathSync(config.root)!==root)throw Error('Storage root mismatch');const result=module.exports[mode]({...config,root});console.log(JSON.stringify(result));}
