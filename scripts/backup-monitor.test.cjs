require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {backup}=require('./backup-bundle.cjs'),{inspectBackup}=require('./backup-monitor.cjs');
const root=path.resolve(__dirname,'../..'),fixture=fs.mkdtempSync(path.join(root,'.runtime/backup-monitor-fixture-'));
const uploads=path.join(fixture,'uploads'),configuration=path.join(fixture,'configuration'),keyFile=path.join(fixture,'key.bin');
fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'synthetic-cv'),'synthetic CV');fs.writeFileSync(path.join(configuration,'release.json'),'{}');fs.writeFileSync(keyFile,crypto.randomBytes(32));
const bundle=path.join(fixture,'bundle'),result=backup({root,uploads,configuration,keyFile,secrets:[],output:bundle});
const options={root,bundle,expectedManifestHash:result.manifestHash,maxAgeMs:3600000};
test('reports actual bundle integrity and freshness without claiming SQL/off-host/DR acceptance',()=>{
 const report=inspectBackup(options);assert.equal(report.health,'healthy');assert.equal(report.bundleIntegrity,'VERIFIED');
 assert.equal(report.sqlRestore,'NOT VERIFIED');assert.equal(report.offHostCopy,'NOT VERIFIED');assert.equal(report.alerts.length,0);
 assert.equal(JSON.stringify(report).includes(keyFile),false);
});
test('emits stable stale alert using pinned manifest timestamp',()=>{
 const createdAt=JSON.parse(fs.readFileSync(path.join(bundle,'manifest.json'))).createdAt;
 const report=inspectBackup({...options,now:Date.parse(createdAt)+3600001});assert.equal(report.health,'stale');
 assert.equal(report.alerts[0].code,'BACKUP_STALE');assert.equal(report.bundleIntegrity,'VERIFIED');
});
test('requires separately retained manifest hash rather than trusting adjacent checksum',()=>{
 assert.throws(()=>inspectBackup({...options,expectedManifestHash:undefined}),/configuration/i);
 const report=inspectBackup({...options,expectedManifestHash:'0'.repeat(64)});assert.equal(report.health,'failed');assert.equal(report.alerts[0].code,'BACKUP_INTEGRITY_FAILED');
});
test('bounds hash verification bytes before reading bundle payloads',()=>{
 const report=inspectBackup({...options,maxVerificationBytes:1});assert.equal(report.health,'unknown');assert.equal(report.alerts[0].code,'BACKUP_VERIFICATION_BUDGET');assert.equal(report.bundleIntegrity,'NOT VERIFIED');
});
test('does not disclose filesystem paths, payloads or exception text in missing-bundle alerts',()=>{
 const report=inspectBackup({...options,bundle:path.join(fixture,'private-missing-name')});
 assert.equal(report.health,'failed');assert.equal(report.alerts[0].code,'BACKUP_MISSING');assert.equal(JSON.stringify(report).includes('private-missing-name'),false);
});
test('rejects invalid time/age/budget and outside-root paths before filesystem verification',()=>{
 for(const extra of [{now:NaN},{maxAgeMs:0},{maxAgeMs:Infinity},{maxVerificationBytes:NaN},{bundle:path.parse(root).root}])assert.throws(()=>inspectBackup({...options,...extra}));
});
test('a failed attempt newer than a valid bundle remains an alert instead of hidden green',()=>{
 const receipt=path.join(fixture,'attempt.json');fs.writeFileSync(receipt,JSON.stringify({status:'FAILED',completedAt:new Date().toISOString(),error:'private secret text'}));
 const report=inspectBackup({...options,lastAttemptReceipt:receipt});assert.equal(report.health,'failed');assert.equal(report.bundleIntegrity,'VERIFIED');
 assert.equal(report.alerts[0].code,'BACKUP_LAST_ATTEMPT_FAILED');assert.equal(JSON.stringify(report).includes('private secret'),false);
});
test('budget stops retain a newer failed-attempt alert',()=>{
 const receipt=path.join(fixture,'failed-over-budget.json');fs.writeFileSync(receipt,JSON.stringify({status:'FAILED',completedAt:new Date().toISOString()}));
 const report=inspectBackup({...options,lastAttemptReceipt:receipt,maxVerificationBytes:1});
 assert.equal(report.health,'failed');assert.equal(report.bundleIntegrity,'NOT VERIFIED');
 assert.ok(report.alerts.some(alert=>alert.code==='BACKUP_LAST_ATTEMPT_FAILED'));
 assert.ok(report.alerts.some(alert=>alert.code==='BACKUP_VERIFICATION_BUDGET'));
});
test('bounds actual filesystem entries including empty directories',()=>{
 const manifest=fs.readFileSync(path.join(bundle,'manifest.json')),extra=path.join(fixture,'many-directories');
 fs.mkdirSync(extra);for(let i=0;i<12;i++)fs.mkdirSync(path.join(extra,'empty-'+i));
 fs.writeFileSync(path.join(extra,'manifest.json'),manifest);
 const report=inspectBackup({...options,bundle:extra,maxEntries:10});
 assert.equal(report.health,'unknown');assert.equal(report.bundleIntegrity,'NOT VERIFIED');
 assert.equal(report.alerts[0].code,'BACKUP_VERIFICATION_BUDGET');
});
test('retains integrity failure when a file has been corrupted',()=>{
 fs.appendFileSync(path.join(bundle,'uploads/synthetic-cv'),'corruption');
 const report=inspectBackup(options);assert.equal(report.health,'failed');assert.equal(report.bundleIntegrity,'FAILED');assert.equal(report.alerts[0].code,'BACKUP_INTEGRITY_FAILED');
});
test('reported freshness comes from the exact hash-pinned bytes, never a second unverified metadata read',()=>{
 const base=fs.mkdtempSync(path.join(root,'.runtime/monitor-metadata-race-')),uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration'),keyFile=path.join(base,'key'),target=path.join(base,'bundle');
 fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'cv'),'synthetic');fs.writeFileSync(keyFile,crypto.randomBytes(32));
 const result=backup({root,uploads,configuration,keyFile,secrets:[],output:target}),manifestFile=path.join(target,'manifest.json'),read=fs.readFileSync;
 const original=JSON.parse(read(manifestFile,'utf8')),now=Date.parse(original.createdAt)+2*86400000;
 fs.readFileSync=function(file,encoding,...args){if(String(file)===manifestFile&&encoding==='utf8')return JSON.stringify({...original,createdAt:new Date(now).toISOString()});return read.call(this,file,encoding,...args);};
 try{const report=inspectBackup({root,bundle:target,expectedManifestHash:result.manifestHash,now,maxAgeMs:86400000});assert.equal(report.health,'stale');assert.equal(report.bundleCreatedAt,original.createdAt);}
 finally{fs.readFileSync=read;}
});
