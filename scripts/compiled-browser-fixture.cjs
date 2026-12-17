/* Full semantic emit followed by unchanged browser assertions, in separate processes. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),{execFileSync}=require('node:child_process');
const storage=require('./project-storage.cjs');storage();
const {toolchainFingerprint,validateUnitReport}=require('./qualify-unit-batches.cjs');
const {runBoundedTest}=require('./bounded-test-process.cjs');
const repo=path.resolve(__dirname,'..'),workspace=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(repo,'..')),suite='cv-monitor-browser.sql-spec.ts';
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function assertNoHoistedMocks(text,ts=require('typescript')){
 const source=ts.createSourceFile('dependency.ts',text,ts.ScriptTarget.Latest,true);
 function walk(node){if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.expression.getText(source)==='jest'&&['mock','unmock','enableAutomock','disableAutomock','deepUnmock'].includes(node.expression.name.text))throw Error('Hoist-dependent Jest code requires original ts-jest');ts.forEachChild(node,walk);}walk(source);
}
function verifyBrowserClosure(entry=suite){
 if(typeof entry!=='string'||!/^[-a-zA-Z0-9]+\.(e2e|sql)-spec\.ts$/.test(entry)||!fs.existsSync(path.join(repo,'test',entry)))throw Error('Existing SQL suite required');
 const ts=require('typescript'),config=ts.readConfigFile(path.join(repo,'tsconfig.json'),ts.sys.readFile);if(config.error)throw Error('Unreadable original compiler config');
 const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,repo),seen=new Set();
 function walk(file){if(seen.has(file))return;seen.add(file);const text=fs.readFileSync(file,'utf8');assertNoHoistedMocks(text,ts);
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);for(const statement of source.statements){if((ts.isImportDeclaration(statement)||ts.isExportDeclaration(statement))&&statement.moduleSpecifier&&ts.isStringLiteral(statement.moduleSpecifier)&&statement.moduleSpecifier.text.startsWith('.')){const resolved=ts.resolveModuleName(statement.moduleSpecifier.text,file,parsed.options,ts.sys).resolvedModule;if(!resolved||resolved.isExternalLibraryImport)throw Error('Unresolved browser dependency');walk(resolved.resolvedFileName);}}
 }
 for(const file of [entry,'e2e-setup.ts','e2e-ai-throttle-setup.ts'])walk(path.join(repo,'test',file));return seen.size;
}
function browserCases(text,ts=require('typescript')){
 const source=ts.createSourceFile(suite,text,ts.ScriptTarget.Latest,true),cases=[];
 function walk(node){
  if(ts.isCallExpression(node)&&((ts.isIdentifier(node.expression)&&node.expression.text==='it')||(ts.isPropertyAccessExpression(node.expression)&&node.expression.expression.getText(source)==='it'))){
   if(!ts.isIdentifier(node.expression)||!ts.isStringLiteral(node.arguments[0])||!ts.isExpressionStatement(node.parent)||!ts.isBlock(node.parent.parent)||!ts.isArrowFunction(node.parent.parent.parent)||!ts.isCallExpression(node.parent.parent.parent.parent)||node.parent.parent.parent.parent.expression.getText(source)!=='describe')throw Error('Conditional or changed browser registry');
   cases.push(node.arguments[0].text);
  }
  ts.forEachChild(node,walk);
 }
 walk(source);if(cases.length!==7||new Set(cases).size!==7)throw Error('Exact seven browser cases required');return cases;
}
function readBrowserContract(){
 const output=execFileSync(process.execPath,['--max-old-space-size=192',__filename,'--inspect-contract'],{cwd:repo,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:65536,env:{...process.env,NODE_DISABLE_COMPILE_CACHE:'1'}}),value=JSON.parse(output);
 if(!Number.isSafeInteger(value.dependencyClosureFiles)||value.dependencyClosureFiles<1||!Array.isArray(value.cases)||value.cases.length!==7||value.cases.some(name=>typeof name!=='string')||new Set(value.cases).size!==7)throw Error('Invalid isolated browser AST contract');return value;
}
function tree(directory){
 const files=[];function walk(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(folder,entry.name);storage.resolveProjectPath(workspace,file);if(entry.isSymbolicLink())throw Error('Reparse artifact rejected');if(entry.isDirectory())walk(file);else if(entry.isFile()){if(files.length>=10000)throw Error('Artifact count exceeded');files.push({path:path.relative(directory,file).replaceAll('\\','/'),sha256:hash(file)});}else throw Error('Unsupported artifact');}}walk(directory);return files;
}
function validateArtifacts(manifest){
 const directory=storage.resolveProjectPath(workspace,manifest.directory);
 if(!Array.isArray(manifest.artifacts)||!manifest.artifacts.length||manifest.artifacts.some(row=>typeof row.path!=='string'||path.isAbsolute(row.path)||row.path.split(/[\\/]/).includes('..')||!/^[a-f0-9]{64}$/.test(row.sha256)))throw Error('Invalid emitted artifact manifest');
 if(JSON.stringify(tree(directory))!==JSON.stringify(manifest.artifacts))throw Error('Emitted artifacts changed');return true;
}
function fingerprint(){
 const files=[];for(const folder of ['src','test','scripts']){const base=path.join(repo,folder);for(const row of tree(base))files.push({...row,path:folder+'/'+row.path});}
 for(const file of ['tsconfig.json','package.json','package-lock.json','.env','.env.local','.env.test'])if(fs.existsSync(path.join(repo,file)))files.push({path:file,sha256:hash(path.join(repo,file))});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8',windowsHide:true}).trim(),branch=execFileSync('git',['branch','--show-current'],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
 return crypto.createHash('sha256').update(JSON.stringify({files,head,branch,toolchain:toolchainFingerprint(repo)})).digest('hex');
}
function validateBrowserResult(report,file,cases){
 const result=validateUnitReport(report,[file]),actual=report.testResults[0].assertionResults.map(row=>row.title);
 if(JSON.stringify(actual)!==JSON.stringify(cases))throw Error('Original browser cases omitted or reordered');return result;
}
async function prepare(output){
 const directory=storage.resolveProjectPath(workspace,output);if(fs.existsSync(directory)||!directory.startsWith(path.join(workspace,'.runtime')+path.sep))throw Error('Fresh runtime compilation directory required');
 const required=1879048192,started=Date.now();while(os.freemem()<required&&Date.now()-started<30000)await new Promise(resolve=>setTimeout(resolve,1000));
 if(os.freemem()<required)throw Error('LOW_AVAILABLE_RAM_BEFORE_COMPILATION');
 const disk=fs.statfsSync(workspace);if(disk.bavail*disk.bsize<1342177280)throw Error('LOW_AVAILABLE_DISK_BEFORE_COMPILATION');
 fs.mkdirSync(directory);if(process.platform==='win32')execFileSync('compact.exe',['/C','/I',directory],{windowsHide:true,stdio:'ignore'});
 const sourceFingerprint=fingerprint(),contract=readBrowserContract();
 if(fingerprint()!==sourceFingerprint)throw Error('SOURCE_CHANGED_DURING_CONTRACT_INSPECTION');
 const manifest={status:'NOT VERIFIED',directory,startedAt:new Date().toISOString(),sourceFingerprint,dependencyClosureFiles:contract.dependencyClosureFiles,cases:contract.cases,contractInspector:'Short-lived owned Node AST process exits before semantic compiler; parent retains only bounded JSON',profile:'Original strict full-program TypeScript config and semantic decorator metadata; declaration/sourceMap disabled only; unchanged seven browser cases. Separate from original ts-jest acceptance.'};
 // Dependency ASTs and hash buffers are no longer needed by the compiler child.
 if(typeof global.gc==='function')global.gc();
 const manifestFile=directory+'.manifest.json',log=directory+'.compile.log',fd=fs.openSync(log,'wx');
 try{
  manifest.compilerGuard=await runBoundedTest({args:['--max-old-space-size=640','node_modules/typescript/bin/tsc','--project','tsconfig.json','--outDir',directory,'--rootDir',repo,'--incremental','false','--declaration','false','--sourceMap','false','--noEmitOnError','true'],cwd:repo,env:{...process.env,NODE_DISABLE_COMPILE_CACHE:'1'},stdio:['ignore',fd,fd],budgetMs:120000,minimumAvailableRamBytes:805306368,minimumAvailableDiskBytes:1073741824,diskRoot:workspace,sampleIntervalMs:250});
  if(manifest.compilerGuard.safeStop||manifest.compilerGuard.exitCode!==0)throw Error(manifest.compilerGuard.safeStop??'FULL_COMPILATION_FAILED');
  if(fingerprint()!==manifest.sourceFingerprint)throw Error('SOURCE_CHANGED_DURING_COMPILATION');
  const config=JSON.parse(fs.readFileSync(path.join(repo,'test/jest-e2e.json'),'utf8'));
  Object.assign(config,{rootDir:directory,modulePaths:[path.join(repo,'node_modules')],moduleFileExtensions:['js','json'],testRegex:'cv-monitor-browser[.]sql-spec[.]js$',transform:{},setupFiles:[path.join(directory,'test/e2e-setup.js')],setupFilesAfterEnv:[path.join(directory,'test/e2e-ai-throttle-setup.js')]});
  manifest.config=path.join(directory,'jest-browser.json');fs.writeFileSync(manifest.config,JSON.stringify(config,null,2));manifest.testFile=path.join(directory,'test',suite.replace(/\.ts$/,'.js'));manifest.artifacts=tree(directory);manifest.status='VERIFIED';
 }catch(error){manifest.status=manifest.compilerGuard?.safeStop?'SAFE_STOP':'FAILED';manifest.error=error.message;throw error;}
 finally{fs.closeSync(fd);manifest.completedAt=new Date().toISOString();fs.writeFileSync(manifestFile,JSON.stringify(manifest,null,2),{flag:'wx'});}
 return manifestFile;
}
function load(file,expectedSha256){
 const target=storage.resolveProjectPath(workspace,file);if(fs.statSync(target).size>4194304)throw Error('Bounded compile manifest required');
 if(!/^[a-f0-9]{64}$/.test(expectedSha256??'')||hash(target)!==expectedSha256)throw Error('Externally pinned compile manifest hash required');
 const manifest=JSON.parse(fs.readFileSync(target,'utf8'));
 if(manifest.status!=='VERIFIED'||manifest.compilerGuard?.exitCode!==0||manifest.compilerGuard?.safeStop||manifest.sourceFingerprint!==fingerprint())throw Error('Unqualified or stale compilation');
 validateArtifacts(manifest);
 if(manifest.testFile!==path.join(manifest.directory,'test',suite.replace(/\.ts$/,'.js'))||manifest.config!==path.join(manifest.directory,'jest-browser.json')||JSON.stringify(manifest.cases)!==JSON.stringify(readBrowserContract().cases))throw Error('Changed browser registry');
 if(fingerprint()!==manifest.sourceFingerprint)throw Error('SOURCE_CHANGED_DURING_CONTRACT_INSPECTION');
 return manifest;
}
module.exports={browserCases,validateArtifacts,validateBrowserResult,assertNoHoistedMocks,readBrowserContract,prepare,load};
if(require.main===module){if(process.argv[2]==='--inspect-contract')console.log(JSON.stringify({dependencyClosureFiles:verifyBrowserClosure(),cases:browserCases(fs.readFileSync(path.join(repo,'test',suite),'utf8'))}));else if(process.argv[2]==='--inspect-suite')console.log(JSON.stringify({file:process.argv[3],dependencyClosureFiles:verifyBrowserClosure(process.argv[3])}));else prepare(process.argv[2]).then(file=>console.log(JSON.stringify({status:'VERIFIED',manifest:file,manifestSha256:hash(file)}))).catch(error=>{console.error(error.message);process.exitCode=1;});}
