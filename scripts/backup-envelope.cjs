/* VIX1: HKDF-SHA256/AES-256-GCM over a streaming gzip manifest+payload archive. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {Readable,Transform,PassThrough}=require('node:stream'),{pipeline}=require('node:stream/promises');
const {resolveProjectPath:resolveLocal}=require('./project-storage.cjs');
function local(root,value){
 const file=resolveLocal(root,value),parts=path.relative(root,file).split(/[\\/]/);
 if(parts.some(part=>/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('UNSAFE_ENVELOPE_PATH');
 return file;
}
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const inside=(base,file)=>{const relative=path.relative(base,file);return !relative||!relative.startsWith('..')&&!path.isAbsolute(relative);};
// Compatibility helper for small metadata/runtime pins. Envelope data uses the cancellable reader below.
function digest(file,maxBytes=33554432){const handle=fs.openSync(file,'r'),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let bytes=0;try{const before=fs.fstatSync(handle);if(!before.isFile()||before.size>maxBytes)throw Error('ENVELOPE_HASH_BUDGET');for(;;){const count=fs.readSync(handle,buffer,0,buffer.length,null);if(!count)break;bytes+=count;if(bytes>maxBytes||bytes>before.size)throw Error('ENVELOPE_HASH_BUDGET');hash.update(buffer.subarray(0,count));}if(bytes!==before.size||fs.fstatSync(handle).size!==bytes)throw Error('ENVELOPE_HASH_CHANGED');return hash.digest('hex');}finally{fs.closeSync(handle);}}
async function readBounded(file,maxBytes,signal,{collect=false,expectedBytes}={}){
 signal.throwIfAborted();const handle=await fs.promises.open(file,'r'),hash=crypto.createHash('sha256'),chunks=[],buffer=Buffer.alloc(65536);let bytes=0;
 try{
  const before=await handle.stat();if(!before.isFile()||before.size>maxBytes||expectedBytes!==undefined&&before.size!==expectedBytes)throw Error('ENVELOPE_FILE_BUDGET_OR_SIZE');
  for(;;){
   signal.throwIfAborted();const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;
   bytes+=bytesRead;if(bytes>maxBytes||bytes>before.size)throw Error('ENVELOPE_FILE_GREW');const chunk=buffer.subarray(0,bytesRead);hash.update(chunk);if(collect)chunks.push(Buffer.from(chunk));
  }
  const after=await handle.stat();if(bytes!==before.size||after.size!==bytes)throw Error('ENVELOPE_FILE_CHANGED');
  return {sha256:hash.digest('hex'),bytes,...(collect?{data:Buffer.concat(chunks,bytes)}:{})};
 }finally{await handle.close();}
}
async function inspectBundle(root,bundle,expectedManifestHash,limits,signal){
 const content=await readBounded(local(root,path.join(bundle,'manifest.json')),33554432,signal,{collect:true});
 if(content.sha256!==expectedManifestHash)throw Error('ENVELOPE_MANIFEST_INTEGRITY');
 const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(content.data)),plaintextBytes=validateManifest(manifest,content.bytes,limits.plain),names=new Set(manifest.entries.map(entry=>entry.name));
 let nodes=0,total=0,files=0;
 async function walk(directory,depth=0){
  if(depth>64)throw Error('ENVELOPE_DIRECTORY_BUDGET');
  const entries=await fs.promises.opendir(directory);
  for await(const entry of entries){
   signal.throwIfAborted();if(++nodes>200016)throw Error('ENVELOPE_DIRECTORY_BUDGET');
   const file=local(root,path.join(directory,entry.name)),stat=await fs.promises.lstat(file);
   if(stat.isSymbolicLink())throw Error('ENVELOPE_REPARSE_ENTRY');
   if(stat.isDirectory())await walk(file,depth+1);
   else if(stat.isFile()){
    total+=stat.size;if(total>limits.plain+33554500)throw Error('ENVELOPE_PLAINTEXT_BUDGET');
    const name=path.relative(bundle,file).split(path.sep).join('/');if(!['manifest.json','manifest.sha256'].includes(name)){if(!names.has(name))throw Error('UNMANIFESTED_ENVELOPE_CONTENT');files++;}
   }else throw Error('ENVELOPE_UNSUPPORTED_ENTRY');
  }
 }
 await walk(bundle);if(files!==names.size)throw Error('INCOMPLETE_ENVELOPE_CONTENT');
 for(const entry of manifest.entries){const actual=await readBounded(local(root,path.join(bundle,entry.name)),entry.bytes,signal,{expectedBytes:entry.bytes});if(actual.sha256!==entry.sha256)throw Error('EXPORT_SOURCE_CHANGED');}
 return {manifest,manifestBytes:content.data,plaintextBytes};
}
function bounded(raw){const plain=raw.maxPlaintextBytes??268435456,cipher=raw.maxCiphertextBytes??269549568,reserve=raw.minimumRemainingBytes??1073741824,timeoutMs=raw.timeoutMs??600000;if(!Number.isSafeInteger(plain)||plain<1||plain>1099511627776||!Number.isSafeInteger(cipher)||cipher<80||cipher>1099511627776||!Number.isSafeInteger(reserve)||reserve<536870912||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>7200000)throw Error('INVALID_ENVELOPE_LIMITS');return {plain,cipher,reserve,timeoutMs};}
function smallRead(file,maxBytes,exactBytes){
 const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(maxBytes+1);let bytes=0,returned=false;
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>maxBytes||exactBytes!==undefined&&stat.size!==exactBytes)throw Error('ENVELOPE_METADATA_OR_KEY_LIMIT');for(;;){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,null);if(!count)break;bytes+=count;if(bytes>maxBytes||bytes>stat.size)throw Error('ENVELOPE_METADATA_OR_KEY_LIMIT');}if(bytes!==stat.size||fs.fstatSync(fd).size!==bytes||exactBytes!==undefined&&bytes!==exactBytes)throw Error('ENVELOPE_METADATA_OR_KEY_LIMIT');returned=true;return buffer.subarray(0,bytes);}finally{if(!returned)buffer.fill(0);try{fs.closeSync(fd);}catch(error){buffer.fill(0);throw error;}}
}
function readKey(root,file){file=local(root,file);return {file,bytes:smallRead(file,32,32)};}
function available(root,bytes,reserve){const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<bytes+reserve){const error=Error('SAFE_STOP_ENVELOPE_STORAGE');error.code='SAFE_STOP_ENVELOPE_STORAGE';throw error;}}
function write(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function replace(root,file,value){const temporary=local(root,file+'.state-'+crypto.randomUUID());write(temporary,value);fs.renameSync(temporary,file);}
function prior(file,requestHash){if(!fs.existsSync(file))return null;const receipt=JSON.parse(smallRead(file,65536).toString('utf8'));if(receipt.requestHash!==requestHash)throw Error('ENVELOPE_INTENT_CONFLICT');if(receipt.status!=='VERIFIED'||!receipt.completedAt)throw Error('ENVELOPE_OUTCOME_UNKNOWN');return receipt;}
function keyId(key){return crypto.createHmac('sha256',key).update('VIntern-export-key-identity-v1').digest('hex');}
function derive(key,salt){return Buffer.from(crypto.hkdfSync('sha256',key,salt,Buffer.from('VIntern-authenticated-backup-export-v1'),32));}
function relative(name){if(typeof name!=='string'||!name||name.length>1024||/[\\:\x00-\x1f\x7f]/.test(name)||name.split('/').some(part=>!part||part==='.'||part==='..'||/[. ]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('UNSAFE_ENVELOPE_ENTRY');return name;}
function validateManifest(manifest,length,limit){
 if(manifest?.schemaVersion!==1||!Array.isArray(manifest.entries)||manifest.entries.length<1||manifest.entries.length>100000||typeof manifest.sqlIncluded!=='boolean')throw Error('INVALID_ENVELOPE_MANIFEST');
 const names=new Set(),directories=new Set();let bytes=length+4;
 for(const entry of manifest.entries){const name=relative(entry.name),canonical=name.toLowerCase();if(names.has(canonical)||['manifest.json','manifest.sha256'].includes(canonical)||!Number.isSafeInteger(entry.bytes)||entry.bytes<0||!hex(entry.sha256))throw Error('INVALID_ENVELOPE_ENTRY');names.add(canonical);const parts=canonical.split('/');for(let i=1;i<parts.length;i++){directories.add(parts.slice(0,i).join('/'));if(directories.size>300000)throw Error('ENVELOPE_DIRECTORY_BUDGET');}bytes+=entry.bytes;if(!Number.isSafeInteger(bytes)||bytes>limit)throw Error('ENVELOPE_PLAINTEXT_BUDGET');}
 if(!names.has('secrets.aesgcm')||manifest.sqlIncluded!==names.has('database/database.bak'))throw Error('INCOMPLETE_ENVELOPE_MANIFEST');return bytes;
}
async function exportBundle(options,dependencies={}){
 const root=fs.realpathSync(options.root),limits=bounded(options),bundle=local(root,options.bundle),directory=local(root,options.outputDirectory);
 const signal=AbortSignal.any([AbortSignal.timeout(limits.timeoutMs),...(dependencies.signal?[dependencies.signal]:[])]);signal.throwIfAborted();
 if(!uuid(options.exportId)||!hex(options.expectedManifestHash)||inside(bundle,directory)||inside(directory,bundle))throw Error('INVALID_ENVELOPE_EXPORT');
 const key=readKey(root,options.encryptionKeyFile);let derived,fd;
 try{
  if(inside(bundle,key.file)||inside(directory,key.file))throw Error('ENVELOPE_KEY_MUST_REMAIN_SEPARATE');
  const exportId=options.exportId.toLowerCase(),envelope=local(root,path.join(directory,exportId+'.vix')),receiptFile=local(root,path.join(directory,exportId+'.export.json')),requestHash=crypto.createHash('sha256').update(JSON.stringify({bundle,manifest:options.expectedManifestHash,keyFile:key.file,keyId:keyId(key.bytes),limits})).digest('hex'),existing=prior(receiptFile,requestHash);
  if(existing){if(existing.envelope!==envelope||!hex(existing.sha256)||(await readBounded(envelope,limits.cipher,signal)).sha256!==existing.sha256)throw Error('ENVELOPE_INTEGRITY_MISMATCH');return existing;}
  const {manifest,manifestBytes,plaintextBytes}=await inspectBundle(root,bundle,options.expectedManifestHash,limits,signal);
  const transportKeyHash=crypto.createHash('sha256').update(key.bytes).digest('hex');if(manifest.entries.some(entry=>entry.bytes===32&&entry.sha256===transportKeyHash))throw Error('ENVELOPE_KEY_MUST_REMAIN_SEPARATE');
  available(root,Math.min(limits.cipher,Math.ceil(plaintextBytes*1.1)+65536),limits.reserve);
  if(fs.existsSync(envelope))throw Error('FRESH_ENVELOPE_REQUIRED');fs.mkdirSync(directory,{recursive:true});const receipt={schemaVersion:1,exportId,requestHash,status:'PROCESSING',startedAt:new Date().toISOString(),completedAt:null,envelope,sha256:null,sourceManifestHash:options.expectedManifestHash,format:'VIX1',offHostCopy:'NOT VERIFIED',scope:'Authenticated fully encrypted bundle export only; off-host/restore/production acceptance separate'};write(receiptFile,receipt);
  const temporary=local(root,envelope+'.partial-'+crypto.randomUUID());
  try{
   const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),header=Buffer.concat([Buffer.from('VIX1'),salt,iv,Buffer.from(options.expectedManifestHash,'hex')]);derived=derive(key.bytes,salt);const cipher=crypto.createCipheriv('aes-256-gcm',derived,iv);cipher.setAAD(header);
   fd=fs.openSync(temporary,'wx',0o600);fs.writeSync(fd,header);let written=64,lastDiskCheck=0;
   const bound=new Transform({transform(chunk,encoding,callback){written+=chunk.length;if(written+16>limits.cipher)return callback(Error('ENVELOPE_CIPHERTEXT_BUDGET'));try{if(written-lastDiskCheck>=16777216){available(root,0,limits.reserve);lastDiskCheck=written;}callback(null,chunk);}catch(error){callback(error);}}});
   async function*frames(){const length=Buffer.alloc(4);length.writeUInt32BE(manifestBytes.length);yield length;yield manifestBytes;for(const entry of manifest.entries){const file=local(root,path.join(bundle,entry.name)),hash=crypto.createHash('sha256');let bytes=0;for await(const chunk of fs.createReadStream(file,{highWaterMark:65536,signal})){signal.throwIfAborted();bytes+=chunk.length;if(bytes>entry.bytes)throw Error('EXPORT_SOURCE_CHANGED');hash.update(chunk);yield chunk;}if(bytes!==entry.bytes||hash.digest('hex')!==entry.sha256)throw Error('EXPORT_SOURCE_CHANGED');}}
   await pipeline(Readable.from(frames()),zlib.createGzip({level:6}),cipher,bound,fs.createWriteStream(temporary,{fd,autoClose:false}),{signal});fs.writeSync(fd,cipher.getAuthTag());fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   await inspectBundle(root,bundle,options.expectedManifestHash,limits,signal);const complete=await readBounded(temporary,limits.cipher,signal);signal.throwIfAborted();fs.linkSync(temporary,envelope);fs.unlinkSync(temporary);Object.assign(receipt,{status:'VERIFIED',sha256:complete.sha256,bytes:complete.bytes,plaintextBytes,completedAt:new Date().toISOString()});replace(root,receiptFile,receipt);return receipt;
  }catch(error){receipt.status=error.code==='SAFE_STOP_ENVELOPE_STORAGE'?'SAFE_STOP':'FAILED';receipt.errorCode=error.code==='SAFE_STOP_ENVELOPE_STORAGE'?error.code:'ENVELOPE_EXPORT_FAILED';receipt.completedAt=new Date().toISOString();replace(root,receiptFile,receipt);throw error;}
 }finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}key.bytes.fill(0);derived?.fill(0);}
}
function reader(stream){const iterator=stream[Symbol.asyncIterator]();let buffer=Buffer.alloc(0),ended=false;return {async take(count){const chunks=[];let needed=count;while(needed){if(!buffer.length){const next=await iterator.next();if(next.done){ended=true;throw Error('TRUNCATED_ENVELOPE_PAYLOAD');}buffer=next.value;}const length=Math.min(needed,buffer.length);chunks.push(buffer.subarray(0,length));buffer=buffer.subarray(length);needed-=length;}return chunks.length===1?chunks[0]:Buffer.concat(chunks,count);},async finish(){if(buffer.length)throw Error('UNEXPECTED_ENVELOPE_PAYLOAD');if(!ended){const next=await iterator.next();if(!next.done)throw Error('UNEXPECTED_ENVELOPE_PAYLOAD');ended=true;}}};}
async function importBundle(options,dependencies={}){
 const root=fs.realpathSync(options.root),limits=bounded(options),envelope=local(root,options.envelope),target=local(root,options.target),directory=local(root,options.receiptDirectory);
 const signal=AbortSignal.any([AbortSignal.timeout(limits.timeoutMs),...(dependencies.signal?[dependencies.signal]:[])]);signal.throwIfAborted();
 if(!uuid(options.importId)||!hex(options.expectedManifestHash)||!hex(options.expectedEnvelopeHash)||inside(target,directory)||inside(directory,target))throw Error('INVALID_ENVELOPE_IMPORT');
 const key=readKey(root,options.encryptionKeyFile);let derived,held,pumping,output,input,archive;
 try{
  if(inside(target,key.file)||inside(target,envelope))throw Error('IMPORT_SOURCE_TARGET_OVERLAP');
  const importId=options.importId.toLowerCase(),receiptFile=local(root,path.join(directory,importId+'.import.json')),requestHash=crypto.createHash('sha256').update(JSON.stringify({envelope,target,manifest:options.expectedManifestHash,envelopeHash:options.expectedEnvelopeHash,keyFile:key.file,keyId:keyId(key.bytes),limits})).digest('hex'),existing=prior(receiptFile,requestHash);
  if(existing){if(existing.target!==target)throw Error('ENVELOPE_OUTCOME_UNKNOWN');await inspectBundle(root,target,options.expectedManifestHash,limits,signal);return existing;}
  archive=await fs.promises.open(envelope,'r');const stat=await archive.stat();if(!stat.isFile()||stat.size<80||stat.size>limits.cipher)throw Error('ENVELOPE_CIPHERTEXT_INTEGRITY');if(fs.existsSync(target))throw Error('FRESH_IMPORT_TARGET_REQUIRED');
  const header=Buffer.alloc(64),tag=Buffer.alloc(16);if((await archive.read(header,0,64,0)).bytesRead!==64||(await archive.read(tag,0,16,stat.size-16)).bytesRead!==16)throw Error('ENVELOPE_HEADER_TRUNCATED');signal.throwIfAborted();
  if(header.subarray(0,4).toString()!=='VIX1'||header.subarray(32,64).toString('hex')!==options.expectedManifestHash)throw Error('ENVELOPE_HEADER_OR_MANIFEST_MISMATCH');
  fs.mkdirSync(directory,{recursive:true});fs.mkdirSync(path.dirname(target),{recursive:true});const lock=local(root,target+'.import.lock');held=fs.openSync(lock,'wx',0o600);
  const quarantine=local(root,target+'.quarantine-'+importId);if(fs.existsSync(quarantine))throw Error('IMPORT_OUTCOME_UNKNOWN');fs.mkdirSync(quarantine);
  const receipt={schemaVersion:1,importId,requestHash,status:'PROCESSING',startedAt:new Date().toISOString(),completedAt:null,target,quarantine,envelopeHash:options.expectedEnvelopeHash,sourceManifestHash:options.expectedManifestHash,sqlRestore:'NOT VERIFIED',scope:'Authenticated bundle import only; no SQL restore or production DR claim'};write(receiptFile,receipt);
  try{
   derived=derive(key.bytes,header.subarray(4,20));const decipher=crypto.createDecipheriv('aes-256-gcm',derived,header.subarray(20,32));decipher.setAAD(header);decipher.setAuthTag(tag);let observed=0;
   const bound=new Transform({transform(chunk,encoding,callback){observed+=chunk.length;if(observed>limits.plain)return callback(Error('ENVELOPE_PLAINTEXT_BUDGET'));callback(null,chunk);}});
   const consumed=crypto.createHash('sha256').update(header);let encryptedBytes=64;
   const ciphertext=new Transform({transform(chunk,encoding,callback){encryptedBytes+=chunk.length;if(encryptedBytes+16>limits.cipher||encryptedBytes+16>stat.size)return callback(Error('ENVELOPE_CIPHERTEXT_BUDGET'));consumed.update(chunk);callback(null,chunk);}});
   output=new PassThrough();input=archive.createReadStream({start:64,end:stat.size-17,highWaterMark:65536,autoClose:false,signal});pumping=pipeline(input,ciphertext,decipher,zlib.createGunzip(),bound,output,{signal});void pumping.catch(()=>undefined);
   const payload=reader(output),length=(await payload.take(4)).readUInt32BE();if(length<2||length>33554432||length+4>limits.plain)throw Error('ENVELOPE_MANIFEST_LIMIT');const manifestBytes=await payload.take(length);if(crypto.createHash('sha256').update(manifestBytes).digest('hex')!==options.expectedManifestHash)throw Error('ENVELOPE_MANIFEST_INTEGRITY');const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes)),plaintextBytes=validateManifest(manifest,length,limits.plain);available(root,plaintextBytes,limits.reserve);fs.writeFileSync(path.join(quarantine,'manifest.json'),manifestBytes,{flag:'wx',mode:0o600});
   let imported=0;for(const entry of manifest.entries){signal.throwIfAborted();if(imported++%128===0)available(root,0,limits.reserve);const file=local(root,path.join(quarantine,entry.name));fs.mkdirSync(path.dirname(file),{recursive:true});const destination=fs.openSync(file,'wx',0o600),hash=crypto.createHash('sha256');let remaining=entry.bytes;try{while(remaining){const chunk=await payload.take(Math.min(remaining,65536));fs.writeSync(destination,chunk);hash.update(chunk);remaining-=chunk.length;}fs.fsyncSync(destination);}finally{fs.closeSync(destination);}if(hash.digest('hex')!==entry.sha256)throw Error('IMPORTED_ENTRY_INTEGRITY');}
   await payload.finish();await pumping;
   if(encryptedBytes+16!==stat.size||(await archive.stat()).size!==stat.size||consumed.update(tag).digest('hex')!==options.expectedEnvelopeHash)throw Error('ENVELOPE_CIPHERTEXT_INTEGRITY');
   await inspectBundle(root,quarantine,options.expectedManifestHash,limits,signal);signal.throwIfAborted();available(root,0,limits.reserve);if(fs.existsSync(target))throw Error('IMPORT_PUBLICATION_CONFLICT');fs.renameSync(quarantine,target);Object.assign(receipt,{status:'VERIFIED',completedAt:new Date().toISOString(),files:manifest.entries.length,plaintextBytes});replace(root,receiptFile,receipt);return receipt;
  }catch(error){input?.destroy();output?.destroy();await pumping?.catch(()=>undefined);receipt.status=error.code==='SAFE_STOP_ENVELOPE_STORAGE'?'SAFE_STOP':'FAILED';receipt.errorCode=error.code==='SAFE_STOP_ENVELOPE_STORAGE'?error.code:'ENVELOPE_IMPORT_FAILED';receipt.completedAt=new Date().toISOString();replace(root,receiptFile,receipt);throw error;}
 }finally{try{await archive?.close();}finally{key.bytes.fill(0);derived?.fill(0);if(held!==undefined){try{fs.closeSync(held);}finally{try{fs.unlinkSync(local(root,target+'.import.lock'));}catch{}}}}}
}
module.exports={exportBundle,importBundle,digest};
if(require.main===module){require('./project-storage.cjs')();const controller=new AbortController(),abort=()=>controller.abort();process.once('SIGINT',abort);process.once('SIGTERM',abort);(async()=>{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[3]??'');if(process.argv.length!==4||!['export','import'].includes(process.argv[2])||smallRead(file,65536).length>65536)throw Error('CONFIGURATION');const config=JSON.parse(smallRead(file,65536).toString('utf8').replace(/^\uFEFF/,''));if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');const result=await (process.argv[2]==='export'?exportBundle:importBundle)({...config,root},{signal:controller.signal});console.log(JSON.stringify(result));})().catch(()=>{console.error('BACKUP_ENVELOPE_REJECTED_OR_REQUIRES_INSPECTION');process.exitCode=1;}).finally(()=>{process.removeListener('SIGINT',abort);process.removeListener('SIGTERM',abort);});}
