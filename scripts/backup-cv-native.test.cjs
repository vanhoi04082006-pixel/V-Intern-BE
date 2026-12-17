require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {checkCvStorageConsistency}=require('./backup-cv-consistency.cjs'),root=path.resolve(__dirname,'../..'),reader=path.resolve(__dirname,'../deploy/windows/Read-VInternRestoreCvReferences.ps1'),hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(body){
 assert.ok(process.env.VINTERN_TEST_PWSH,'Explicit existing native PowerShell required');const directory=fs.mkdtempSync(path.join(root,'.runtime/cv-reader-native-')),cv=path.join(directory,'cv'),fileId=crypto.randomUUID();fs.mkdirSync(cv);fs.writeFileSync(path.join(cv,fileId),'SYNTHETIC_NATIVE_CV');
 const row={refKey:'A|00000000-0000-0000-0000-000000000001|0000000000',fileId,sha256:hash(path.join(cv,fileId))},script=path.join(directory,'reader-fixture.ps1'),json=Buffer.from(JSON.stringify([row])).toString('base64');fs.writeFileSync(script,body??("param([string]$ServerInstance,[string]$Database,[string]$After,[int]$Take,[switch]$TrustServerCertificate)\n[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+json+"'))"));
 return {script,row,options:{root,cvDirectory:cv,sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_RestoreTest_1796500000000_1',powerShell:{path:process.env.VINTERN_TEST_PWSH,sha256:hash(process.env.VINTERN_TEST_PWSH)},readerScriptSha256:hash(script)},timeoutMs:15000}};
}
test('native protocol executes exact verified script bytes even when the source path changes',async()=>{
 const f=fixture(),open=fs.openSync,close=fs.closeSync;let sourceFd,changed=false;
 fs.openSync=function(file,...args){const fd=open.call(this,String(file)===reader?f.script:file,...args);if(String(file)===reader)sourceFd=fd;return fd;};fs.closeSync=function(fd){const value=close.call(this,fd);if(fd===sourceFd&&!changed){fs.writeFileSync(f.script,"Write-Output '[]'");changed=true;}return value;};
 try{const result=await checkCvStorageConsistency(f.options);assert.equal(changed,true);assert.equal(result.references,1);assert.equal(result.sqlHashVerifiedReferences,1);assert.equal(result.complete,true);}finally{fs.openSync=open;fs.closeSync=close;}
});
test('oversized or unpinned native reader bytes are rejected before execution',async()=>{
 for(const oversized of [false,true]){const f=fixture(),open=fs.openSync;if(oversized)fs.appendFileSync(f.script,'#'.repeat(8193));else f.options.sql.readerScriptSha256='a'.repeat(64);fs.openSync=function(file,...args){return open.call(this,String(file)===reader?f.script:file,...args);};try{await assert.rejects(checkCvStorageConsistency(f.options),oversized?/CV_RESTORE_METADATA_LIMIT/:/CV_REFERENCE_READER_PIN/);}finally{fs.openSync=open;}}
});
test('native parameter validation rejects primary targets, malformed restore names and remote instances',()=>{
 assert.ok(process.env.VINTERN_TEST_PWSH);for(const [server,database] of [['.\\SYNTHETIC','VIntern_M2_BROWSER'],['.\\SYNTHETIC','VIntern_RestoreTest____'],['remote.invalid','VIntern_RestoreTest_1796500000000_1']])assert.throws(()=>execFileSync(process.env.VINTERN_TEST_PWSH,['-NoLogo','-NoProfile','-NonInteractive','-File',reader,'-ServerInstance',server,'-Database',database],{windowsHide:true,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}));
});
