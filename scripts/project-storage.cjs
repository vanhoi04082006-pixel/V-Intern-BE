/* Portable release tooling. Shared Windows/SQL/Node applications are never moved or installed. */
const path=require('node:path'),fs=require('node:fs');
module.exports=function projectStorage(){
 const configured=process.env.PROJECT_STORAGE_ROOT;if(configured&&!path.isAbsolute(configured))throw Error('PROJECT_STORAGE_ROOT must be absolute.');
 const project=path.resolve(configured??path.join(__dirname,'../..')),runtime=path.join(project,'.runtime');
 process.env.PROJECT_STORAGE_ROOT=project;
 if(fs.existsSync(runtime)&&fs.lstatSync(runtime).isSymbolicLink())throw Error('Runtime storage must not be a reparse path.');
 for(const [key,folder]of Object.entries({TEMP:'tmp',TMP:'tmp',TMPDIR:'tmp',NPM_CONFIG_CACHE:'npm-cache',NODE_COMPILE_CACHE:'node-cache',PLAYWRIGHT_BROWSERS_PATH:'browsers',PUPPETEER_CACHE_DIR:'puppeteer',PIP_CACHE_DIR:'pip-cache',DB_FILES_ROOT:'sql'})){
  const target=path.join(runtime,folder);if(fs.existsSync(target)&&fs.lstatSync(target).isSymbolicLink())throw Error('Project cache must not redirect outside storage.');fs.mkdirSync(target,{recursive:true});process.env[key]=target;
 }
 const powerShellCache=path.join(runtime,'powershell');if(fs.existsSync(powerShellCache)&&fs.lstatSync(powerShellCache).isSymbolicLink())throw Error('PowerShell cache must not redirect outside storage');fs.mkdirSync(powerShellCache,{recursive:true});process.env.PSModuleAnalysisCachePath=path.join(powerShellCache,'ModuleAnalysisCache-bootstrap');
 return runtime;
};
/** Canonical project boundary for local artifacts, including dangling reparse paths. */
module.exports.resolveProjectPath=function resolveProjectPath(project,value){
 const root=fs.realpathSync(project),full=path.resolve(value),relative=path.relative(root,full);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Artifact must remain inside project storage');
 let cursor=full;
 while(path.relative(root,cursor)!==''){
  try{if(fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse artifact path forbidden');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const parent=path.dirname(cursor);if(parent===cursor)throw Error('Artifact must remain inside project storage');cursor=parent;
 }
 return full;
};
