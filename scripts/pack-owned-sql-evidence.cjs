/* Lossless retention of already verified disposable SQL backups. No SQL or primary data operations. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {resolveProjectPath:local}=require('./project-storage.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const name=/^VIntern_E2E_CI_\d+_\d+$/;
function file(root,value){const result=local(root,value);if(!fs.statSync(result).isFile())throw Error('Backup must be a regular file');return result;}
function durable(file,bytes){const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function candidates(root,indices){
 if(!Array.isArray(indices)||indices.length<1||indices.length>32)throw Error('Bounded owned archive indices required');
 const files=new Map();
 for(const input of indices){
  const index=file(root,input),prefix=path.join(root,'.runtime','owned-sql-archives')+path.sep;
  if(!index.startsWith(prefix)||path.basename(index)!=='archive-index.json'||fs.statSync(index).size>1048576)throw Error('Owned SQL archive index required');
  const report=read(index);if(report.status!=='VERIFIED'||!report.completedAt||!report.scope?.startsWith('Owned disposable failed SQL fixtures only'))throw Error('Completed verified owned archive required');
  for(const row of report.targets??[]){
   if(row.disposition==='already_absent')continue;
   if(!name.test(row.database)||row.status!=='VERIFIED'||row.disposition!=='archived_owned_synthetic_only'||!row.backup)throw Error('Primary/unknown backup cannot be packed');
   const source=file(root,path.resolve(root,row.backup.path));
   if(!source.startsWith(path.dirname(index)+path.sep)||path.extname(source)!=='.bak'||fs.statSync(source).size>67108864)throw Error('Bounded owned backup required');
   const bytes=fs.readFileSync(source);
   if(bytes.length!==row.backup.bytes||hash(bytes)!==row.backup.sha256)throw Error('Original verified backup changed');
   files.set(source,{database:row.database,source,bytes:bytes.length,sha256:row.backup.sha256,index:path.relative(root,index),indexSha256:hash(fs.readFileSync(index))});
  }
 }
 if(files.size<1||files.size>100||[...files.values()].reduce((sum,row)=>sum+row.bytes,0)>536870912)throw Error('Bounded backup evidence required');
 return [...files.values()];
}
function pack(root,config){
 root=fs.realpathSync(root);const output=local(root,config.output);
 if(!output.startsWith(path.join(root,'.runtime','owned-sql-archives')+path.sep)||fs.existsSync(output)||typeof config.removeOriginals!=='boolean')throw Error('Fresh owned archive output and explicit retention mode required');
 const inputs=candidates(root,config.indices),disk=fs.statfsSync(root);
 if(disk.bavail*disk.bsize<Math.max(...inputs.map(row=>row.bytes))+805306368)throw Error('SAFE_STOP_PACK_DISK_BUDGET');
 fs.mkdirSync(output);const manifest=path.join(output,'packed-backups.json'),report={schemaVersion:1,scope:'Lossless gzip of verified owned disposable SQL evidence only; original SQL VERIFYONLY and byte hashes remain linked',startedAt:new Date().toISOString(),status:'NOT VERIFIED',backups:[]};
 const save=()=>fs.writeFileSync(manifest,JSON.stringify(report,null,2));save();
 for(const row of inputs){
  const sourceBytes=fs.readFileSync(row.source);if(hash(sourceBytes)!==row.sha256)throw Error('Source changed before compression');
  const compressed=zlib.gzipSync(sourceBytes),target=path.join(output,row.database+'-'+row.sha256.slice(0,16)+'.bak.gz');
  if(hash(zlib.gunzipSync(compressed,{maxOutputLength:row.bytes}))!==row.sha256)throw Error('Compression integrity mismatch');
  durable(target,compressed);
  report.backups.push({...row,source:path.relative(root,row.source),compressed:path.relative(root,target),compressedBytes:compressed.length,compressedSha256:hash(compressed),originalRetained:true,integrity:'VERIFIED'});save();
 }
 report.status='VERIFIED';save();
 if(config.removeOriginals)for(const row of report.backups){
  const source=file(root,path.join(root,row.source)),packed=file(root,path.join(root,row.compressed));
  if(hash(fs.readFileSync(source))!==row.sha256||hash(fs.readFileSync(packed))!==row.compressedSha256||hash(zlib.gunzipSync(fs.readFileSync(packed),{maxOutputLength:row.bytes}))!==row.sha256)throw Error('Preserve source: archived bytes changed');
  fs.unlinkSync(source);row.originalRetained=false;save();
 }
 report.completedAt=new Date().toISOString();save();return {manifest,manifestSha256:hash(fs.readFileSync(manifest)),files:report.backups.length,originalBytes:report.backups.reduce((sum,row)=>sum+row.bytes,0),compressedBytes:report.backups.reduce((sum,row)=>sum+row.compressedBytes,0),status:'VERIFIED'};
}
function restore(root,config){
 root=fs.realpathSync(root);const manifest=file(root,config.manifest);
 if(!/^[a-f0-9]{64}$/.test(config.expectedManifestHash??'')||hash(fs.readFileSync(manifest))!==config.expectedManifestHash)throw Error('Trusted manifest hash required');
 if(fs.statSync(manifest).size>1048576)throw Error('Bounded packed manifest required');
 const report=read(manifest),row=report.backups?.find(row=>row.database===config.database);
 if(report.schemaVersion!==1||report.status!=='VERIFIED'||!name.test(config.database??'')||!row||row.integrity!=='VERIFIED'||
  !Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>67108864||!Number.isSafeInteger(row.compressedBytes)||row.compressedBytes<1||row.compressedBytes>67239936)throw Error('Verified owned backup required');
 const target=local(root,config.target),source=file(root,path.resolve(root,row.compressed));
 if(!target.startsWith(path.join(root,'.runtime')+path.sep)||path.extname(target)!=='.bak'||fs.existsSync(target)||!source.startsWith(path.dirname(manifest)+path.sep))throw Error('Fresh isolated restore staging required');
 if(fs.statSync(source).size!==row.compressedBytes||hash(fs.readFileSync(source))!==row.compressedSha256)throw Error('Compressed backup changed');
 const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<row.bytes+805306368)throw Error('SAFE_STOP_REHYDRATE_DISK_BUDGET');
 const bytes=zlib.gunzipSync(fs.readFileSync(source),{maxOutputLength:row.bytes});if(bytes.length!==row.bytes||hash(bytes)!==row.sha256)throw Error('Original backup integrity mismatch');
 fs.mkdirSync(path.dirname(target),{recursive:true});durable(target,bytes);return {status:'VERIFIED',database:row.database,backup:target,sha256:row.sha256,scope:'Byte-exact isolated backup rehydration only; no SQL restore or database mutation'};
}
module.exports={pack,restore,candidates};
if(require.main===module){const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'))),config=read(file(root,process.argv[3]));try{const result=process.argv[2]==='pack'?pack(root,config):process.argv[2]==='restore'?restore(root,config):(()=>{throw Error('Expected pack or restore');})();console.log(JSON.stringify(result));}catch(error){console.error(error.message);process.exitCode=1;}}
