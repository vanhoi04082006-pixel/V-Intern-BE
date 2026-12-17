require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),runner=path.resolve(__dirname,'../deploy/windows/New-VInternServiceConfiguration.ps1');
test('generated API/Web wrappers keep writable logs in the stable service directory across immutable release changes',()=>{
 const directory=fs.mkdtempSync(path.join(root,'.runtime','service-config-')),manifest=path.join(directory,'active.json'),output=path.join(directory,'staging'),logs=path.join(directory,'stable-logs');
 const pwsh=execFileSync('pwsh',['-NoProfile','-Command','(Get-Process -Id $PID).Path'],{encoding:'utf8',windowsHide:true}).trim();
 fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),services:{api:{},web:{}}}));
 execFileSync(pwsh,['-NoProfile','-File',runner,'-Manifest',manifest,'-OutputDirectory',output,'-LogDirectory',logs,'-PowerShellExecutable',pwsh,'-StorageRoot',root],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
 for(const name of ['api','web']){
  const xml=fs.readFileSync(path.join(output,'VIntern-'+name+'.xml'),'utf8');
  assert.ok(xml.includes('<logpath>'+logs+'</logpath>'));assert.ok(!xml.includes('<logpath>'+output));
  assert.ok(xml.includes('<startmode>Automatic</startmode>'));assert.ok(xml.includes('<stoptimeout>45 sec</stoptimeout>'));
  assert.ok(xml.includes('NT AUTHORITY\\LocalService'));assert.ok(xml.includes('<keepFiles>8</keepFiles>'));
 }
 assert.equal(fs.readdirSync(output).some(file=>file.endsWith('.exe')),false);
});
test('refuses a reparse log directory before generating service configuration',()=>{
 const directory=fs.mkdtempSync(path.join(root,'.runtime','service-config-reparse-')),manifest=path.join(directory,'active.json');
 const target=path.join(directory,'target'),link=path.join(directory,'logs'),output=path.join(directory,'staging');fs.mkdirSync(target);fs.symlinkSync(target,link,'junction');
 fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),services:{api:{},web:{}}}));
 const pwsh=execFileSync('pwsh',['-NoProfile','-Command','(Get-Process -Id $PID).Path'],{encoding:'utf8',windowsHide:true}).trim();
 assert.throws(()=>execFileSync(pwsh,['-NoProfile','-File',runner,'-Manifest',manifest,'-OutputDirectory',output,'-LogDirectory',link,'-PowerShellExecutable',pwsh,'-StorageRoot',root],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}),error=>error.stderr.includes('Reparse'));
 assert.equal(fs.existsSync(output),false);assert.deepEqual(fs.readdirSync(target),[]);
});
