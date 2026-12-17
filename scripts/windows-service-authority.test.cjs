require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),moduleFile=path.resolve(__dirname,'../deploy/windows/ReleaseServiceAuthority.psm1');
function run({foreign=false,tamper=false,dtd=false}={}){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','service-authority-'));
 const executable=path.join(directory,'VIntern-api.exe'),xml=path.join(directory,'VIntern-api.xml');
 fs.writeFileSync(executable,'SYNTHETIC NEVER EXECUTED');
 fs.writeFileSync(xml,dtd?'<!DOCTYPE service [<!ENTITY external SYSTEM "file:///PRIVATE_CANARY">]><service><id>&external;</id></service>':'<service><id>VIntern-api</id></service>');
 const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const config={moduleFile,executable,xml,wrapperHash:hash(executable),xmlHash:hash(xml),observedPath:foreign?process.execPath:'"'+executable+'"'};
 if(tamper)fs.appendFileSync(xml,'<!-- changed -->');
 const input=path.join(directory,'input.json'),script=path.join(directory,'assert.ps1');fs.writeFileSync(input,JSON.stringify(config));
 fs.writeFileSync(script,`param([string]$InputFile)
$ErrorActionPreference='Stop'
$c=Get-Content -LiteralPath $InputFile -Raw|ConvertFrom-Json
Import-Module $c.moduleFile -Force
Assert-VInternOwnedService -Name api -ObservedService @{Name='VIntern-api';PathName=$c.observedPath} -ExpectedExecutable $c.executable -ExpectedXml $c.xml -ExpectedWrapperHash $c.wrapperHash -ExpectedXmlHash $c.xmlHash
`);
 return ()=>execFileSync('pwsh',['-NoProfile','-File',script,'-InputFile',input],{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']});
}
test('recognizes the exact service identity, pinned wrapper and generated configuration without executing the binary',()=>{
 assert.equal(JSON.parse(run()()).status,'VERIFIED');
});
test('refuses a foreign service path or changed service XML before any control action',()=>{
 assert.throws(run({foreign:true}),error=>error.stderr.includes('FOREIGN_SERVICE_IDENTITY'));
 assert.throws(run({tamper:true}),error=>error.stderr.includes('SERVICE_CONFIGURATION_CHANGED'));
});
test('XML identity parsing refuses DTD/external entities even with a matching fixture hash',()=>{
 assert.throws(run({dtd:true}),error=>error.stderr.includes('SERVICE_XML_IDENTITY_INVALID'));
});
