require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validateTarget}=require('./qualify-operational-actor.cjs');
const root=path.resolve(__dirname,'../..');
function fixture(){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','actor-probe-test-')),database='VIntern_E2E_CI_1796317303532_1',backup=path.join(directory,'original.bak');fs.writeFileSync(backup,'synthetic backup fixture, not SQL');
 const ownershipReport=path.join(directory,'owner.json'),backupReport=path.join(directory,'backup.json');
 fs.writeFileSync(ownershipReport,JSON.stringify({scope:'Fresh real SQL database per selected tests',completedAt:new Date().toISOString(),suites:[{database,success:false,fixtureDisposition:'retained'}]}));
 fs.writeFileSync(backupReport,JSON.stringify({sourceDatabase:database,status:'VERIFIED',verifyOnly:'VERIFIED',backup,sha256:crypto.createHash('sha256').update(fs.readFileSync(backup)).digest('hex')}));
 return {root,database,instance:'.\\LOCAL_FIXTURE',ownershipReport,backupReport,output:path.join(directory,'result.json')};
}
test('requires exact retained CI ownership and an intact verified backup before a probe',()=>{
 const config=fixture();assert.equal(validateTarget(config).owned.database,config.database);
 assert.equal(validateTarget({...config,ownershipReport:path.relative(root,config.ownershipReport),backupReport:path.relative(root,config.backupReport),output:path.relative(root,config.output)}).owned.database,config.database);
 assert.throws(()=>validateTarget({...config,database:'VIntern_M2_BROWSER'}),/Owned CI/);
 assert.throws(()=>validateTarget({...config,database:'VIntern_E2E_CI_1796317303532_2'}),/ownership/);
 assert.throws(()=>validateTarget({...config,instance:'external-server\\PRODUCTION'}),/local Windows SQL/);
 const backup=JSON.parse(fs.readFileSync(config.backupReport,'utf8'));fs.appendFileSync(backup.backup,'tamper');assert.throws(()=>validateTarget(config),/byte-exact backup/);
});
test('refuses evidence overwrite and output outside private project runtime',()=>{
 const config=fixture();assert.throws(()=>validateTarget({...config,output:path.join(root,'unexpected-output.json')}),/Fresh private/);
 fs.writeFileSync(config.output,'original');assert.throws(()=>validateTarget(config),/Fresh private/);assert.equal(fs.readFileSync(config.output,'utf8'),'original');
});
