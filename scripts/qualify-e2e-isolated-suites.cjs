/* Fresh per-suite SQL databases, original assertions unchanged; primary data are never targeted. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process'),{DataSource}=require('typeorm');
const {runBoundedTest}=require('./bounded-test-process.cjs');
const root=path.resolve(__dirname,'..'),workspace=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.join(root,'..')));require('dotenv').config({path:root+'/.env',quiet:true});
// Do not inherit live integration credentials from the developer .env into isolated fixture processes.
for(const key of Object.keys(process.env))if(/^(SMTP_|GITHUB_|GRADING_|LANGSMITH_|LANGCHAIN_|SHOPAIKEY_)/.test(key))process.env[key]='';
const instance=process.env.LOCAL_AI_E2E_OPERATOR_INSTANCE,output=path.resolve(process.env.LOCAL_AI_E2E_OUTPUT??'');
if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(instance??'')||!process.env.LOCAL_AI_E2E_OUTPUT||path.relative(workspace,output).startsWith('..')||path.isAbsolute(path.relative(workspace,output))||fs.existsSync(output))throw Error('Explicit local Windows integrated SQL operator instance and fresh evidence file required.');
Object.assign(process.env,{NODE_ENV:'test',DB_HOST:'127.0.0.1',AI_PROVIDER:'',AI_LOCAL_ONLY:'false',AI_MOCK_ENABLED:'false',AI_API_KEY:'',SHOPAIKEY_API_KEY:'',AI_EXECUTION_MODE:'off',AGENT_LANGSMITH_ENABLED:'false',LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false',APPLICATION_WORKER_ENABLED:'false',LEARNING_ALERTS_ENABLED:'false',SMTP_HOST:'',SMTP_USER:'',SMTP_PASS:'',GITHUB_CLIENT_ID:'',GITHUB_CLIENT_SECRET:''});
Object.assign(process.env,{MAIL_WORKER_ENABLED:'false',REPOSITORY_ACCESS_WORKER_ENABLED:'false',GRADING_SUITES_JSON:'{}'});
Object.assign(process.env,{BACKUP_MONITOR_CONFIG_FILE:'',BACKUP_MONITOR_CONFIG_SHA256:''});
// Explicit fixture option only: SQL migration tests may use current TypeScript after a failed build removed dist.
// This does not typecheck or satisfy the independent Backend build acceptance gate. Never silently fall back.
const schemaFromSource=process.env.LOCAL_AI_E2E_SCHEMA_SOURCE==='typescript';
if(process.env.LOCAL_AI_E2E_SCHEMA_SOURCE&&!schemaFromSource&&process.env.LOCAL_AI_E2E_SCHEMA_SOURCE!=='build')throw Error('Unknown SQL schema provenance');
if(schemaFromSource)require('ts-node').register({transpileOnly:true});
const kind=process.env.LOCAL_AI_E2E_SUITE_KIND??'all';if(!['all','e2e','sql'].includes(kind))throw Error('Unknown qualification suite kind');
const registry=fs.readdirSync(root+'/test').filter(f=>kind==='e2e'?f.endsWith('.e2e-spec.ts'):kind==='sql'?f.endsWith('.sql-spec.ts'):/[.](e2e|sql)-spec[.]ts$/.test(f)).sort(),requested=process.env.LOCAL_AI_E2E_FILES?.split(',');
if(requested?.some(name=>!registry.includes(name)))throw Error('Requested file is outside the existing test registry');
const compiledFile=process.env.LOCAL_AI_E2E_BROWSER_COMPILED_MANIFEST,compiledHelper=compiledFile?require('./compiled-browser-fixture.cjs'):null;
if(compiledFile&&(requested?.length!==1||requested[0]!=='cv-monitor-browser.sql-spec.ts'||schemaFromSource))throw Error('Compiled profile is restricted to the existing seven-case browser fixture and built schema');
const compiledHash=process.env.LOCAL_AI_E2E_BROWSER_COMPILED_SHA256,compiled=compiledFile?compiledHelper.load(compiledFile,compiledHash):null;
const browserRunner=process.env.LOCAL_AI_E2E_BROWSER_RUNNER??'jest';if(!['jest','node-test'].includes(browserRunner)||browserRunner==='node-test'&&!compiled)throw Error('Native browser mode requires the exact pinned compiled browser fixture');
const nativeBrowser=browserRunner==='node-test',nativeHelper=nativeBrowser?require('./native-browser-fixture.cjs'):null;
const semanticFile=process.env.LOCAL_AI_E2E_SEMANTIC_CACHE,semanticHash=process.env.LOCAL_AI_E2E_SEMANTIC_SHA256;
if(semanticFile&&(compiled||schemaFromSource||nativeBrowser))throw Error('Select one explicit compilation profile');
const semanticHelper=semanticFile?require('./semantic-sql-fixture.cjs'):null,semantic=semanticFile?semanticHelper.load(semanticFile,semanticHash):null;
// Native createRequire and migration imports must resolve the same installed project dependencies.
if(compiled||semantic){process.env.PROJECT_STORAGE_ROOT=workspace;process.env.NODE_PATH=path.join(root,'node_modules');require('node:module').Module._initPaths();}
const source=require(compiled?path.join(compiled.directory,'src/database/data-source.js'):semantic?path.join(semantic.directory,'src/database/data-source.js'):schemaFromSource?'../src/database/data-source':'../dist/database/data-source').default,user=source.options.username;if(!/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(user??''))throw Error('Unsupported isolated test login name');
const diagnostic=process.env.LOCAL_AI_E2E_DIAGNOSTICS==='true'?require('./sql-e2e-diagnostics.cjs'):null;
const minimumRam=Number(process.env.LOCAL_AI_E2E_MIN_FREE_RAM_BYTES??1073741824);if(!Number.isSafeInteger(minimumRam)||minimumRam<536870912||minimumRam>4294967296)throw Error('SQL qualification RAM guard must remain between 512 MiB and 4 GiB');
const jestHeapMiB=Number(process.env.LOCAL_AI_E2E_JEST_HEAP_MB??768);if(![512,640,768].includes(jestHeapMiB))throw Error('Use an explicit bounded SQL Jest heap profile');
const stamp=Date.now(),files=requested?registry.filter(name=>requested.includes(name)):registry,owned=new Set(),report={scope:'Fresh real SQL database per selected E2E/SQL suite; synthetic data and fake external integrations; no model inference or user-account resets',minimumAvailableRamBytes:minimumRam,resourceSampling:'Suite-boundary snapshots, not continuous CPU/RAM peak measurement',diagnosticInstrumentation:!!diagnostic,suiteKind:kind,registrySuiteCount:registry.length,requestedFiles:requested??null,startedAt:new Date().toISOString(),suites:[]};
report.schemaProvenance=schemaFromSource?'Current TypeScript metadata; ts-node transpilation only, NOT Backend build/typecheck qualification':'Compiled Backend metadata; build artifact selected explicitly or by default';
if(compiled)report.schemaProvenance='Same full-semantic emitted datasource/entities/migrations as browser fixture; manifest hashes checked before SQL allocation';
if(semantic){report.schemaProvenance='Full strict TypeScript emit shared with the Jest cache; original TypeScript module paths, hooks and assertions retained';report.semanticExecutionProfile={manifest:semanticFile,sha256:semanticHash,sourceFingerprint:semantic.sourceFingerprint,originalTsJestProfilePassClaimed:false};}
report.backendBuildGateSatisfiedByThisRunner=false;
if(compiled)report.browserExecutionProfile={profile:compiled.profile,engine:browserRunner,manifest:compiledFile,manifestSha256:compiledHash,sourceFingerprint:compiled.sourceFingerprint,originalCases:compiled.cases,originalTsJestProfilePassClaimed:false};
report.executionAvailableRamReserveBytes=805306368;
report.executionResourceSampleIntervalMs=250;
report.resourceSampling='Suite-boundary snapshots plus250ms available-host-RAM samples during the test child; migration setup and process RSS/continuous peaks are not measured';
fs.mkdirSync(path.dirname(output),{recursive:true});
const sql=query=>execFileSync('sqlcmd',['-S',instance,'-E','-C','-b','-l','10','-t','120','-Q',query],{windowsHide:true,encoding:'utf8',maxBuffer:65536});
const modelMatch=sql("SET NOCOUNT ON; SELECT SUM(CONVERT(bigint,size)*8192) modelBytes FROM sys.master_files WHERE database_id=DB_ID(N'model') FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;").match(/\{[^\r\n]*\}/);
if(!modelMatch)throw Error('Cannot verify fresh SQL fixture allocation');
const modelBytes=Number(JSON.parse(modelMatch[0]).modelBytes);if(!Number.isSafeInteger(modelBytes)||modelBytes<0)throw Error('Invalid model allocation');
report.fixtureAllocationReserveBytes=Math.max(268435456,modelBytes+67108864);
const save=()=>fs.writeFileSync(output,JSON.stringify(report,null,2));
(async()=>{for(let index=0;index<files.length;index++){
 // Release unreachable setup/results objects between independent fixtures before measuring the same host guard.
 if(typeof global.gc==='function')global.gc();
 const heavy=!nativeBrowser&&['cv-monitor-browser.sql-spec.ts','recruitment.e2e-spec.ts','knowledge-retrieval-benchmark.e2e-spec.ts','business-agent.e2e-spec.ts','planning-worker-recovery.sql-spec.ts','code-review-worker-recovery.sql-spec.ts'].includes(files[index]);
 const requiredRam=Math.max(minimumRam,1610612736,heavy?1879048192:0),resourceWaitStarted=Date.now();
 while(os.freemem()<requiredRam&&Date.now()-resourceWaitStarted<30000)await new Promise(resolve=>setTimeout(resolve,1000));
 const availableRamBefore=os.freemem();if(availableRamBefore<requiredRam){report.safeStop='LOW_AVAILABLE_RAM';report.requiredRamAtStop=requiredRam;report.availableRamAtStop=availableRamBefore;break;}const disk=fs.statfsSync(workspace);if(disk.bavail*disk.bsize<1073741824+report.fixtureAllocationReserveBytes){report.safeStop='LOW_AVAILABLE_DISK';break;}const suiteStarted=Date.now();
 const file=files[index],database=`VIntern_E2E_${file==='career-role-migration.sql-spec.ts'?'CareerRoles':'CI'}_${stamp}_${index+1}`,directory=path.join(workspace,'.runtime','sql',database);
 const semanticConfig=semantic?semanticHelper.suiteConfig(semanticFile,semanticHash,file,output+'.'+file+'.jest.json'):null;
 if(fs.existsSync(directory))throw Error('Fresh SQL directory collision');let cursor=path.dirname(directory);while(cursor!==workspace){if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse SQL data path forbidden');cursor=path.dirname(cursor);}if(directory.includes("'")||/[\r\n]/.test(directory))throw Error('Unsupported SQL path');fs.mkdirSync(directory,{recursive:true});
 sql(`IF DB_ID(N'${database}') IS NOT NULL THROW 51000,'Fixture database exists',1; CREATE DATABASE [${database}] ON PRIMARY(NAME=N'data',FILENAME=N'${path.join(directory,'data.mdf')}') LOG ON(NAME=N'log',FILENAME=N'${path.join(directory,'log.ldf')}');`);owned.add(database);sql(`USE [${database}]; CREATE USER [${user}] FOR LOGIN [${user}]; ALTER ROLE db_owner ADD MEMBER [${user}];`);
 // Production-like options only on this newly-owned fixture; never change model/master/primary DBs.
 report.activeFixture={file,database,directory,stage:'created',ownership:'New synthetic fixture allocated by this process'};save();
 sql(`ALTER DATABASE [${database}] SET AUTO_CLOSE OFF; ALTER DATABASE [${database}] SET AUTO_SHRINK OFF; IF EXISTS(SELECT 1 FROM sys.databases WHERE name=N'${database}' AND (is_auto_close_on=1 OR is_auto_shrink_on=1)) THROW 51000,'Unsafe fixture database options',1;`);
 const migrationOnly=file.includes('-migration.')||file==='ai-v2-migration-upgrade.e2e-spec.ts';
 if(!migrationOnly){report.activeFixture.stage='migrating';save();const db=new DataSource({...source.options,database,host:'127.0.0.1',logging:false});await db.initialize();try{await db.runMigrations({transaction:'all'});}finally{await db.destroy();}}
 report.activeFixture.stage='testing';save();
 if(diagnostic){if(!owned.has(database))throw Error('Diagnostic ownership mismatch');diagnostic.enable(instance,database);}
 const resultFile=output+'.'+file+(nativeBrowser?'.native.jsonl':'.json'),fd=fs.openSync(output+'.'+file+'.log','w');let result;
 const childEnv={...process.env,DB_NAME:database,E2E_DB_NAME:database,DB_FILES_ROOT:directory};if(nativeBrowser)delete childEnv.NODE_TEST_CONTEXT;
 const testArgs=nativeBrowser?['--test','--experimental-test-isolation=none','--test-concurrency=1','--test-reporter',require('node:url').pathToFileURL(path.join(root,'scripts/native-browser-reporter.cjs')).href,'--test-reporter-destination',resultFile,path.join(root,'scripts/native-browser-entry.cjs')]:[root+'/node_modules/jest/bin/jest.js','--config',semanticConfig??(compiled?compiled.config:root+'/test/jest-e2e.json'),'--testRegex',compiled?'cv-monitor-browser[.]sql-spec[.]js$':'(e2e|sql)-spec[.]ts$','--runInBand','--runTestsByPath',compiled?compiled.testFile:'test/'+file,'--json','--outputFile',resultFile];
 try{report[nativeBrowser?'nativeHeapMiB':'jestHeapMiB']=jestHeapMiB;save();result=await runBoundedTest({args:['--max-old-space-size='+jestHeapMiB,'--expose-gc',...testArgs],cwd:root,env:childEnv,stdio:['ignore',fd,fd],budgetMs:300000,minimumAvailableRamBytes:report.executionAvailableRamReserveBytes,minimumAvailableDiskBytes:1073741824,diskRoot:workspace,sampleIntervalMs:report.executionResourceSampleIntervalMs});}
 finally{fs.closeSync(fd);}
 if(diagnostic)diagnostic.write(output+'.'+file+'.diagnostics.json',diagnostic.capture(instance,database));
 let data=null,nativeValidated=null,nativeCounts=null,nativeValidationError=null;
 if(nativeBrowser){try{if(fs.statSync(resultFile).size>4194304)throw Error('Oversized native result');const raw=fs.readFileSync(resultFile,'utf8'),events=raw.split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line));nativeCounts=events.findLast(event=>event.type==='test:summary')?.data?.counts;nativeValidated=nativeHelper.validateNativeBrowserReport(raw,compiled.cases);}catch{nativeValidationError='NATIVE_RESULT_INCOMPLETE_OR_FAILED';}}
 else data=fs.existsSync(resultFile)?JSON.parse(fs.readFileSync(resultFile,'utf8')):null;
 const measured=key=>Number.isSafeInteger(nativeCounts?.[key])&&nativeCounts[key]>=0?nativeCounts[key]:0;
 const suite={file,database,exitCode:result.exitCode,passed:nativeBrowser?measured('passed'):data?.numPassedTests??0,failed:nativeBrowser?measured('failed'):data?.numFailedTests??0,skipped:nativeBrowser?measured('skipped'):data?.numPendingTests??0,success:result.exitCode===0&&!result.safeStop&&(nativeBrowser?!!nativeValidated:data?.success===true),executionGuard:result,elapsedMs:Date.now()-suiteStarted,availableRamBeforeBytes:availableRamBefore,availableRamAfterBytes:os.freemem(),availableDiskBeforeBytes:disk.bavail*disk.bsize,fixtureDisposition:'retained',...(nativeBrowser?{engine:'node:test',nativeValidationError,nativeResultFile:resultFile,openHandleMeasurement:'Not measured; normal owned-process exit is checked instead'}:{})};report.suites.push(suite);save();
 if(compiled&&suite.success){try{compiledHelper.load(compiledFile,compiledHash);if(!nativeBrowser)compiledHelper.validateBrowserResult(data,compiled.testFile,compiled.cases);}catch(error){suite.success=false;suite.validationError=error.message;save();}}
 if(semantic&&suite.success){try{semanticHelper.validateResult(data,file);semanticHelper.load(semanticFile,semanticHash);}catch(error){suite.success=false;suite.validationError=error.message;save();}}
 if(suite.success){
  if(!owned.has(database)||!/^VIntern_E2E_(CI|CareerRoles)_\d+_\d+$/.test(database))throw Error('Fixture ownership mismatch');
  // SQL removes only files of this fresh owned synthetic DB; verify every resolved SQL file path first.
  const directoryPrefix=directory+path.sep;
  sql(`IF EXISTS(SELECT 1 FROM sys.master_files WHERE database_id=DB_ID(N'${database}') AND LEFT(physical_name,LEN(N'${directoryPrefix}'))<>N'${directoryPrefix}') THROW 51000,'Fixture file outside owned directory',1; ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}];`);
  suite.fixtureDisposition='disposed_owned_synthetic_only';owned.delete(database);save();
 }
 delete report.activeFixture;save();
 console.log(JSON.stringify(suite));if(!suite.success){report.safeStop=result.safeStop??'SUITE_FAILURE';break;}
}report.status=report.suites.length===files.length&&report.suites.every(s=>s.success)?'VERIFIED':report.safeStop?.startsWith('LOW_AVAILABLE_')?'SAFE_STOP':'FAILED';if(report.status!=='VERIFIED')process.exitCode=report.status==='SAFE_STOP'?2:1;
})().catch(error=>{report.status='FAILED';report.error=error.message;process.exitCode=1;}).finally(()=>{report.completedAt=new Date().toISOString();report.totalSuites=files.length;report.passed=report.suites.reduce((n,s)=>n+s.passed,0);report.failed=report.suites.reduce((n,s)=>n+s.failed,0);report.skipped=report.suites.reduce((n,s)=>n+s.skipped,0);save();console.log(JSON.stringify({status:report.status,suites:report.suites.length,totalSuites:files.length,passed:report.passed,failed:report.failed,safeStop:report.safeStop??null,error:report.error??null}));});
