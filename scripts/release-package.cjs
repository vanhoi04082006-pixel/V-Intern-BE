/* Portable release artifact assembly only. No install, migration, service or deployment actions. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath:local}=require('./project-storage.cjs');
function hash(file){const digest=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;digest.update(buffer.subarray(0,n));}return digest.digest('hex');}finally{fs.closeSync(fd);}}
const read=file=>{if(fs.statSync(file).size>33554432)throw Error('Bounded release metadata required');try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{throw Error('Invalid JSON release metadata');}};
function relative(value){if(typeof value!=='string'||!value||value.length>1024||value.includes('\\')||value.includes(':')||value.split('/').some(part=>!part||part==='.'||part==='..')||/[\x00-\x1f]/.test(value))throw Error('Unsafe portable release path');return value;}
function regular(root,value,directory=false){const full=local(root,value),stat=fs.lstatSync(full);if(directory?!stat.isDirectory():!stat.isFile())throw Error('Required build artifact is missing');return full;}
function planRelease(root,config){
 root=fs.realpathSync(root);
 if(!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(config.releaseId??'')||![config.backendRevision,config.frontendRevision].every(value=>/^[a-f0-9]{40}$/.test(value??'')))throw Error('Exact release identity and paired revisions required');
 const endpoint=new URL(config.buildTimeApiBaseUrl);if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/api/v1')throw Error('Qualified HTTPS build-time API required');
 const maxBytes=config.maxBytes??1073741824;if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>4294967296)throw Error('Bounded release byte budget required');
 const backend=regular(root,config.backend,true),standalone=regular(root,config.frontendStandalone,true),output=local(root,config.output);
 if(fs.existsSync(output)||[backend,standalone].some(source=>output.startsWith(source+path.sep))||[backend,standalone].some(source=>source.startsWith(output+path.sep)))throw Error('Fresh release output outside source trees required');
 const entry=relative(config.frontendEntry??'server.js'),webWorkdir=path.posix.dirname(entry),webDist=config.frontendDistDirectory??'.next';
 if(!['.next','.next-qualification'].includes(webDist))throw Error('Known Next build directory required');
 regular(root,path.join(standalone,entry));const required=read(regular(root,path.join(standalone,webWorkdir,webDist,'required-server-files.json')));
 if(required.config?.distDir!==webDist)throw Error('Standalone build directory mismatch');
 const files=[],byPath=new Map(),excluded=[];let total=0;
 function add(source,target){
  target=relative(target);source=regular(root,source);const stat=fs.statSync(source),sha256=hash(source),prior=byPath.get(target.toLowerCase());
  if(prior){if(prior.path===target&&prior.sha256===sha256)return;throw Error('Release artifact path collision');}
  total+=stat.size;if(total>maxBytes||files.length>=100000)throw Error('SAFE_STOP_RELEASE_PACKAGE_BUDGET');
  const row={source,path:target,bytes:stat.size,sha256};byPath.set(target.toLowerCase(),row);files.push(row);
 }
 function tree(source,target,{dependency=false,environmentTemplates=false}={}){
  source=regular(root,source,true);
  for(const item of fs.readdirSync(source,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const next=path.join(source,item.name),destination=target+'/'+item.name;
   if(environmentTemplates&&item.isFile()&&item.name.endsWith('.env.example')){add(next,target+'/'+item.name.replace(/\.env\.example$/,'.template'));continue;}
   if(/^\.env(?:\..*)?$/.test(item.name)||['.npmrc','.git','.runtime'].includes(item.name)){excluded.push(destination);continue;}
   if(dependency&&item.name==='node_modules')continue;
   if(item.isSymbolicLink())throw Error('Reparse build/dependency artifact forbidden');
   if(item.isDirectory())tree(next,destination,{dependency,environmentTemplates});else if(item.isFile())add(next,destination);else throw Error('Unsupported release file');
  }
 }
 tree(path.join(backend,'dist'),'api/dist');regular(root,path.join(backend,'dist','main.js'));
 add(path.join(backend,'scripts','extract-cv.cjs'),'api/scripts/extract-cv.cjs');
 for(const tool of ['backup-monitor-worker.cjs','backup-monitor.cjs','backup-bundle.cjs','project-storage.cjs'])add(path.join(__dirname,tool),'api/scripts/'+tool);
 add(path.join(backend,'package.json'),'api/package.json');add(path.join(backend,'package-lock.json'),'api/package-lock.json');
 const lock=read(path.join(backend,'package-lock.json'));if(![2,3].includes(lock.lockfileVersion)||!lock.packages||typeof lock.packages!=='object')throw Error('Installed npm lockfile v2/v3 required');
 for(const [name,value]of Object.entries(lock.packages)){
  if(!name||value.dev===true)continue;
  relative(name);if(!name.startsWith('node_modules/'))throw Error('Unsupported production workspace dependency');
  const source=local(root,path.join(backend,name));if(!fs.existsSync(source)){if(value.optional===true)continue;throw Error('Production dependency is not installed');}
  tree(source,'api/'+name,{dependency:true});
 }
 tree(standalone,'web');
 const webPrefix=webWorkdir==='.'?'web':'web/'+webWorkdir;
 tree(config.frontendStatic,webPrefix+'/'+webDist+'/static');
 if(config.frontendPublic)tree(config.frontendPublic,webPrefix+'/public');
 tree(config.deploymentTools??path.resolve(__dirname,'../deploy/windows'),'deploy/windows',{environmentTemplates:true});
 for(const tool of ['release-package.cjs','release-transition.cjs','project-storage.cjs','backup-bundle.cjs','backup-job.cjs','backup-monitor.cjs','backup-schedule.cjs','backup-sql-job.cjs','backup-sql-process.cjs','backup-sql-readiness.cjs','backup-sql-reconcile.cjs','backup-envelope.cjs','backup-offhost.cjs','backup-offhost-worker.cjs','backup-retention.cjs','backup-cv-consistency.cjs','backup-restore-job.cjs','backup-restore-process.cjs','bounded-test-process.cjs'])add(path.join(__dirname,tool),'scripts/'+tool);
 files.sort((a,b)=>a.path.localeCompare(b.path));
 return {root,output,files,excluded:excluded.sort(),totalBytes:total,releaseId:config.releaseId,backendRevision:config.backendRevision,frontendRevision:config.frontendRevision,buildTimeApiBaseUrl:endpoint.toString(),
  entrypoints:{api:'api/dist/main.js',web:'web/'+entry},webWorkingDirectory:webPrefix,nextDistDirectory:webDist,scope:'Artifact assembly and integrity only; no service installation, migrations or deployment; production acceptance is separate'};
}
function createRelease(root,config){
 const plan=planRelease(root,config),disk=fs.statfsSync(plan.root);if(disk.bavail*disk.bsize<plan.totalBytes+805306368)throw Error('SAFE_STOP_RELEASE_DISK_BUDGET');
 fs.mkdirSync(plan.output,{recursive:true});
 for(const row of plan.files){const target=local(plan.root,path.join(plan.output,row.path));fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(row.source,target,fs.constants.COPYFILE_EXCL);if(fs.statSync(target).size!==row.bytes||hash(target)!==row.sha256)throw Error('Source changed during artifact assembly');}
 const manifest={schemaVersion:1,windowsReleaseProtocolVersion:1,releaseId:plan.releaseId,backendRevision:plan.backendRevision,frontendRevision:plan.frontendRevision,buildTimeApiBaseUrl:plan.buildTimeApiBaseUrl,entrypoints:plan.entrypoints,webWorkingDirectory:plan.webWorkingDirectory,nextDistDirectory:plan.nextDistDirectory,
  runtime:{platform:process.platform,architecture:process.arch,node:process.version,nodeModulesAbi:process.versions.modules},files:plan.files.map(({source,...row})=>row),excluded:plan.excluded,assembledAt:new Date().toISOString(),productionAcceptance:'NOT VERIFIED',scope:plan.scope};
 const manifestPath=path.join(plan.output,'release-package.json');fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2),{flag:'wx'});
 const manifestSha256=hash(manifestPath),result=verifyRelease(plan.root,{directory:plan.output,expectedManifestHash:manifestSha256});return {...result,manifest:manifestPath,manifestSha256};
}
function verifyRelease(root,config){
 root=fs.realpathSync(root);const directory=regular(root,config.directory,true),file=regular(root,path.join(directory,'release-package.json'));
 if(!/^[a-f0-9]{64}$/.test(config.expectedManifestHash??'')||hash(file)!==config.expectedManifestHash)throw Error('Trusted package manifest hash required');
 if(fs.statSync(file).size>33554432)throw Error('Bounded package manifest required');
 const manifest=read(file);if(manifest.schemaVersion!==1||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>100000)throw Error('Invalid release package manifest');
 const known=new Set(['release-package.json']);let bytes=0;
 for(const row of manifest.files){const name=relative(row.path);if(known.has(name.toLowerCase())||!Number.isSafeInteger(row.bytes)||row.bytes<0||!/^[a-f0-9]{64}$/.test(row.sha256??''))throw Error('Invalid release artifact identity');known.add(name.toLowerCase());const target=regular(root,path.join(directory,name));if(fs.statSync(target).size!==row.bytes||hash(target)!==row.sha256)throw Error('Release artifact integrity mismatch');bytes+=row.bytes;}
 function inspect(folder,prefix=''){for(const item of fs.readdirSync(folder,{withFileTypes:true})){const name=prefix+item.name,full=local(root,path.join(folder,item.name));if(item.isSymbolicLink())throw Error('Reparse release artifact forbidden');if(item.isDirectory())inspect(full,name+'/');else if(!item.isFile()||!known.has(name.toLowerCase()))throw Error('Release contains an unlisted file');}}
 inspect(directory);return {status:'VERIFIED',scope:'Complete package file integrity and bounded portable paths only; not production acceptance',files:manifest.files.length,bytes,releaseId:manifest.releaseId,productionAcceptance:'NOT VERIFIED'};
}
module.exports={planRelease,createRelease,verifyRelease};
if(require.main===module){try{const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'))),config=read(regular(root,process.argv[3]));const mode=process.argv[2],result=mode==='plan'?planRelease(root,config):mode==='create'?createRelease(root,config):mode==='verify'?verifyRelease(root,config):(()=>{throw Error('Expected plan/create/verify');})();if(mode==='plan')console.log(JSON.stringify({scope:result.scope,files:result.files.length,bytes:result.totalBytes,excluded:result.excluded,output:result.output,productionAcceptance:'NOT VERIFIED'}));else console.log(JSON.stringify(result));}catch(error){console.error(error.message);process.exitCode=1;}}
