require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {createRelease}=require('./release-package.cjs'),root=path.resolve(__dirname,'../..'),script=path.resolve(__dirname,'../deploy/windows/New-VInternReleaseManifest.ps1');
function fixture(){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','manifest-fixture-')),put=(name,value)=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);return file;};
 put('be/scripts/extract-cv.cjs','/* synthetic never executed */');
 put('be/dist/main.js','/* synthetic never executed */');put('be/package.json','{"name":"fixture"}');put('be/package-lock.json','{"lockfileVersion":3,"packages":{"":{}}}');put('web/server.js','/* synthetic never executed */');put('web/.next/required-server-files.json','{"config":{"distDir":".next"}}');put('static/chunk.js','/* synthetic */');
 const config={releaseId:'manifest-fixture',backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),buildTimeApiBaseUrl:'https://fixture.invalid/api/v1',backend:path.join(directory,'be'),frontendStandalone:path.join(directory,'web'),frontendEntry:'server.js',frontendStatic:path.join(directory,'static'),output:path.join(directory,'package'),maxBytes:1048576},packed=createRelease(root,config);
 const api=put('private/api.env',['NODE_ENV=production','AI_PROVIDER=ollama','AI_LOCAL_ONLY=true','AI_MOCK_ENABLED=false','BIND_HOST=127.0.0.1','LANGSMITH_TRACING=false','LANGCHAIN_TRACING_V2=false','DB_NAME=VInternProduction','DB_ENCRYPT=true','DB_TRUST_SERVER_CERTIFICATE=false','OLLAMA_BASE_URL=http://127.0.0.1:11434','OLLAMA_MODEL=fixture:local','OLLAMA_GLOBAL_CONCURRENCY=1','OLLAMA_MODEL_CONCURRENCY=1','OLLAMA_FEATURE_CONCURRENCY=1','OLLAMA_QUEUE_LIMIT=25','OLLAMA_ADMISSION_TIMEOUT_MS=15000','JWT_SECRET=PRIVATE_MANIFEST_CANARY'].join('\n'));
 const web=put('private/web.env','NODE_ENV=production\nHOSTNAME=127.0.0.1'),output=path.join(directory,'runtime-manifest.json');
 const run=(extra=[],hash=packed.manifestSha256)=>execFileSync('pwsh',['-NoProfile','-File',script,'-PackageDirectory',config.output,'-ExpectedPackageHash',hash,'-ApiEnvironmentFile',api,'-WebEnvironmentFile',web,'-NodeExecutable',process.execPath,'-OutputManifest',output,'-StorageRoot',root,...extra],{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 return {directory,config,packed,api,web,output,run};
}
test('dry-run maps a verified portable package without writing a runtime manifest or exposing private values',()=>{
 const f=fixture(),before=fs.readFileSync(f.api),result=f.run(['-DryRun']);assert.equal(JSON.parse(result).status,'VERIFIED');assert.equal(fs.existsSync(f.output),false);assert.ok(!result.includes('PRIVATE_MANIFEST_CANARY'));assert.deepEqual(fs.readFileSync(f.api),before);
});
test('generates absolute runtime configuration compatible with existing full preflight, with no source edits or service installation',()=>{
 const f=fixture(),result=f.run();assert.equal(JSON.parse(result).productionAcceptance,'NOT VERIFIED');const config=JSON.parse(fs.readFileSync(f.output));assert.equal(config.services.api.environmentFile,f.api);assert.equal(config.services.web.environmentFile,f.web);assert.equal(config.buildTimeApiBaseUrl,'https://fixture.invalid/api/v1');
 const verified=execFileSync('pwsh',['-NoProfile','-File',path.resolve(__dirname,'../deploy/windows/Test-VInternRelease.ps1'),'-Manifest',f.output,'-StorageRoot',root,'-RequireArtifacts'],{windowsHide:true,encoding:'utf8'});assert.equal(JSON.parse(verified).status,'VERIFIED');assert.ok(!verified.includes('PRIVATE_MANIFEST_CANARY'));assert.throws(()=>f.run(),/Command failed/);
});
test('rejects altered packages before writing runtime configuration',()=>{
 const f=fixture();fs.appendFileSync(path.join(f.config.output,'api/dist/main.js'),'changed');assert.throws(()=>f.run());assert.equal(fs.existsSync(f.output),false);
});
