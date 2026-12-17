require('./project-storage.cjs')();const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {publishEncryptedBackup,initializeBackupTarget}=require('./backup-offhost.cjs'),{exportBundle,digest}=require('./backup-envelope.cjs'),{backup}=require('./backup-bundle.cjs'),root=path.resolve(__dirname,'../..');
async function fixture(){const base=fs.mkdtempSync(path.join(root,'.runtime/offhost-fixture-')),uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration'),key=path.join(base,'key'),transportKey=path.join(base,'transport-key');fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'cv'),'SYNTHETIC_PRIVATE_CV');fs.writeFileSync(path.join(configuration,'release.json'),'{}');fs.writeFileSync(key,crypto.randomBytes(32));fs.writeFileSync(transportKey,crypto.randomBytes(32));const bundle=path.join(base,'bundle'),source=backup({root,output:bundle,uploads,configuration,keyFile:key,secrets:[]}),exportId=crypto.randomUUID(),envelope=await exportBundle({root,bundle,expectedManifestHash:source.manifestHash,encryptionKeyFile:transportKey,exportId,outputDirectory:path.join(base,'exports'),maxPlaintextBytes:1048576,maxCiphertextBytes:2097152});const targetDirectory=path.join(base,'remote-fixture'),target=initializeBackupTarget({root,directory:targetDirectory,targetId:crypto.randomUUID(),mode:'project-fixture'});return {base,envelope,options:{root,transferId:crypto.randomUUID(),mode:'project-fixture',exportReceipt:path.join(base,'exports',exportId+'.export.json'),expectedExportReceiptHash:digest(path.join(base,'exports',exportId+'.export.json')),target:{directory:targetDirectory,markerSha256:target.markerSha256},receiptDirectory:path.join(base,'transfers'),maxCiphertextBytes:2097152}};}
test('untrusted self-attested export receipts cannot authorize publication',async()=>{
 const f=await fixture();delete f.options.expectedExportReceiptHash;await assert.rejects(publishEncryptedBackup(f.options),/TRUSTED_EXPORT_RECEIPT_REQUIRED/);assert.equal(fs.readdirSync(f.options.target.directory).length,1);
});
test('receipt bytes are pinned independently and a truncated lookalike is rejected',async()=>{
 const f=await fixture();fs.appendFileSync(f.options.exportReceipt,' ');await assert.rejects(publishEncryptedBackup(f.options),/TRUSTED_EXPORT_RECEIPT_CHANGED/);assert.equal(fs.readdirSync(f.options.target.directory).length,1);
 const g=await fixture(),receipt=JSON.parse(fs.readFileSync(g.options.exportReceipt));fs.truncateSync(g.envelope.envelope,64);receipt.bytes=64;receipt.sha256=digest(g.envelope.envelope);fs.writeFileSync(g.options.exportReceipt,JSON.stringify(receipt));await assert.rejects(publishEncryptedBackup({...g.options,expectedExportReceiptHash:digest(g.options.exportReceipt)}),/ENCRYPTED_EXPORT_CHANGED/);assert.equal(fs.readdirSync(g.options.target.directory).length,1);
});
test('alternative mapped-drive executable locations are rejected before filesystem access',()=>{
 const {pinnedPowerShell}=require('./backup-offhost.cjs'),stat=fs.lstatSync;let touched=0;const drive=process.env.SystemRoot?.slice(0,1).toUpperCase()==='X'?'Y':'X';fs.lstatSync=function(){touched++;throw Error('MAPPED_RUNTIME_WAS_CONTACTED');};
 try{assert.throws(()=>pinnedPowerShell({path:drive+':\\tools\\pwsh.exe',sha256:'a'.repeat(64)}),/BOOT_RUNTIME_REQUIRED/);assert.equal(touched,0);}finally{fs.lstatSync=stat;}
});
test('publishes only verified encrypted content with a completion marker and explicit fixture scope',async()=>{
 const f=await fixture(),result=await publishEncryptedBackup(f.options);assert.equal(result.status,'VERIFIED');assert.equal(result.offHostCopy,'NOT VERIFIED');assert.equal(result.mode,'project-fixture');assert.equal(digest(result.remoteEnvelope),f.envelope.sha256);const ready=JSON.parse(fs.readFileSync(result.completionMarker));assert.equal(ready.envelopeSha256,f.envelope.sha256);assert.equal(ready.exportId,f.envelope.exportId);assert.equal(fs.readFileSync(result.remoteEnvelope).includes(Buffer.from('SYNTHETIC_PRIVATE_CV')),false);assert.deepEqual(await publishEncryptedBackup(f.options),result);
});
test('rejects unprovisioned or changed targets and tampered exports without creating remote data',async()=>{
 const f=await fixture(),other=path.join(f.base,'unprovisioned');fs.mkdirSync(other);await assert.rejects(publishEncryptedBackup({...f.options,target:{...f.options.target,directory:other}}));assert.equal(fs.readdirSync(other).length,0);
 fs.appendFileSync(path.join(f.options.target.directory,'.vintern-backup-target.json'),' ');await assert.rejects(publishEncryptedBackup(f.options));assert.equal(fs.readdirSync(f.options.target.directory).length,1);
 const g=await fixture();fs.appendFileSync(g.envelope.envelope,'changed');await assert.rejects(publishEncryptedBackup(g.options));assert.equal(fs.readdirSync(g.options.target.directory).length,1);
});
test('readback resolves a lost publication acknowledgment without recopying or overwriting',async()=>{
 const f=await fixture();let copies=0;await assert.rejects(publishEncryptedBackup(f.options,{afterPublish:()=>{copies++;const error=Error('synthetic lost acknowledgment');error.code='OFFHOST_OUTCOME_UNKNOWN';throw error;}}));const before=fs.readdirSync(f.options.target.directory).sort(),result=await publishEncryptedBackup(f.options,{afterPublish:()=>copies++});assert.equal(result.status,'VERIFIED');assert.equal(result.recoveredByReadback,true);assert.equal(copies,1);assert.deepEqual(fs.readdirSync(f.options.target.directory).sort(),before);
});
test('conflicting remote bytes are retained and never overwritten',async()=>{
 const f=await fixture(),remote=path.join(f.options.target.directory,f.envelope.exportId+'-'+f.envelope.sha256+'.vix');fs.writeFileSync(remote,'unrelated preserve');await assert.rejects(publishEncryptedBackup(f.options));assert.equal(fs.readFileSync(remote,'utf8'),'unrelated preserve');assert.equal(fs.existsSync(remote+'.ready.json'),false);
});
test('fixture mode cannot claim production/off-host qualification and rejects cancellation before copy',async()=>{
 const f=await fixture(),before=process.env.NODE_ENV;process.env.NODE_ENV='production';try{await assert.rejects(publishEncryptedBackup(f.options));}finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
 const controller=new AbortController();controller.abort();await assert.rejects(publishEncryptedBackup({...f.options,transferId:crypto.randomUUID()},{signal:controller.signal}));assert.equal(fs.readdirSync(f.options.target.directory).length,1);
});
test('validates SMB3 encryption/signing/identity without accepting redirects or unavailable readings',()=>{
 const {uncTarget,validateSmbProof,pinnedPowerShell}=require('./backup-offhost.cjs'),target=uncTarget('\\\\backup-fixture.invalid\\VInternArchive',['backup-fixture.invalid']),proof={server:'backup-fixture.invalid',share:'VInternArchive',dialect:'3.1.1',encrypted:true,signed:true,redirected:false,actorSid:'S-1-5-21-1000'};assert.equal(validateSmbProof(proof,target).encrypted,true);
 for(const patch of [{encrypted:false},{signed:false},{redirected:true},{dialect:'2.1'},{server:'other.invalid'},{actorSid:null}])assert.throws(()=>validateSmbProof({...proof,...patch},target));
 for(const value of ['\\\\localhost\\share','\\\\127.0.0.2\\share','\\\\backup-fixture.invalid\\C$','\\\\backup-fixture.invalid\\VInternArchive\\..\\escape','\\\\backup-fixture.invalid\\VInternArchive\\NUL.txt','\\\\backup-fixture.invalid.\\share'])assert.throws(()=>uncTarget(value,['backup-fixture.invalid','localhost','127.0.0.2','backup-fixture.invalid.']));
 let contacted=0;const original=fs.lstatSync;fs.lstatSync=(file,...args)=>{if(String(file).startsWith('\\\\')){contacted++;throw Error('Forbidden remote executable access');}return original(file,...args);};try{assert.throws(()=>pinnedPowerShell({path:'\\\\uncontacted.invalid\\tools\\pwsh.exe',sha256:'a'.repeat(64)}));assert.equal(contacted,0);}finally{fs.lstatSync=original;}
});
test('a prior unfinished transfer without a completed object is read back only and never recopied',async()=>{
 const f=await fixture(),receiptFile=path.join(f.options.receiptDirectory,f.options.transferId+'.transfer.json');await assert.rejects(publishEncryptedBackup(f.options,{afterPublish:()=>{const error=Error('lost');error.code='OFFHOST_OUTCOME_UNKNOWN';throw error;}}));const receipt=JSON.parse(fs.readFileSync(receiptFile)),remote=receipt.remoteEnvelope??path.join(f.options.target.directory,f.envelope.exportId+'-'+f.envelope.sha256+'.vix');
 // Move only this owned fixture object aside to simulate a missing acknowledged object.
 fs.renameSync(remote,remote+'.preserved');const before=fs.readdirSync(f.options.target.directory).sort();receipt.status='PROCESSING';receipt.completedAt=null;fs.writeFileSync(receiptFile,JSON.stringify(receipt));await assert.rejects(publishEncryptedBackup(f.options),/OFFHOST_OUTCOME_UNKNOWN/);assert.deepEqual(fs.readdirSync(f.options.target.directory).sort(),before);
});
test('native isolated transport fails closed before target access when no secure SMB session is provisioned',async()=>{
 assert.ok(process.env.VINTERN_TEST_PWSH,'Explicit existing shared PowerShell required');const f=await fixture(),options={...f.options,transferId:crypto.randomUUID(),mode:'smb3',powerShell:{path:process.env.VINTERN_TEST_PWSH,sha256:digest(process.env.VINTERN_TEST_PWSH)},target:{directory:'\\\\vintern-unprovisioned.invalid\\VInternBackups',allowedServers:['vintern-unprovisioned.invalid'],markerSha256:f.options.target.markerSha256},timeoutMs:15000};
 await assert.rejects(publishEncryptedBackup(options),error=>['OFFHOST_SECURITY_UNAVAILABLE','OFFHOST_SECURE_SMB3_REQUIRED'].includes(error.code));const file=path.join(options.receiptDirectory,options.transferId+'.transfer.json'),receipt=JSON.parse(fs.readFileSync(file));assert.equal(receipt.status,'FAILED');assert.equal(receipt.offHostCopy,'NOT VERIFIED');assert.equal(fs.readdirSync(f.options.target.directory).length,1);
});
test('native supervisor bounds an owned worker timeout without claiming remote completion',async()=>{
 assert.ok(process.env.VINTERN_TEST_PWSH);const f=await fixture(),before=Date.now();await assert.rejects(publishEncryptedBackup({...f.options,transferId:crypto.randomUUID(),mode:'smb3',powerShell:{path:process.env.VINTERN_TEST_PWSH,sha256:digest(process.env.VINTERN_TEST_PWSH)},target:{directory:'\\\\vintern-unprovisioned.invalid\\VInternBackups',allowedServers:['vintern-unprovisioned.invalid'],markerSha256:f.options.target.markerSha256},timeoutMs:100}),error=>error.code==='OFFHOST_OUTCOME_UNKNOWN');assert.ok(Date.now()-before<10000);assert.equal(fs.readdirSync(f.options.target.directory).length,1);
});
test('concurrent distinct transfers deduplicate encrypted content and publish one valid completion marker',async()=>{
 const f=await fixture(),results=await Promise.all([publishEncryptedBackup(f.options),publishEncryptedBackup({...f.options,transferId:crypto.randomUUID()})]);assert.ok(results.every(result=>result.status==='VERIFIED'));const files=fs.readdirSync(f.options.target.directory);assert.equal(files.filter(name=>name.endsWith('.vix')).length,1);assert.equal(files.filter(name=>name.endsWith('.ready.json')).length,1);assert.equal(files.some(name=>name.endsWith('.upload')||name.includes('.pending-')),false);assert.equal(digest(results[0].remoteEnvelope),f.envelope.sha256);
});
test('a superseded publisher cannot overwrite an externally resolved transfer receipt',async()=>{
 const f=await fixture(),file=path.join(f.options.receiptDirectory,f.options.transferId+'.transfer.json');await assert.rejects(publishEncryptedBackup(f.options,{afterPublish:()=>{const prior=JSON.parse(fs.readFileSync(file));fs.writeFileSync(file,JSON.stringify({...prior,status:'FAILED',errorCode:'OPERATOR_RESOLVED'}));}}),error=>error.code==='OFFHOST_STATE_FENCED');assert.equal(JSON.parse(fs.readFileSync(file)).errorCode,'OPERATOR_RESOLVED');
});
test('read-only verification leaves existing ciphertext, completion and authority receipts byte-identical',async()=>{
 const f=await fixture(),published=await publishEncryptedBackup(f.options),file=path.join(f.options.receiptDirectory,f.options.transferId+'.transfer.json');
 const files=[file,f.options.exportReceipt,published.remoteEnvelope,published.completionMarker],before=files.map(file=>digest(file));
 const proof=await require('./backup-offhost.cjs').verifyPublishedBackup({...f.options,expectedTransferReceiptHash:digest(file)});
 assert.equal(proof.status,'MOCK VERIFIED');assert.equal(proof.sha256,f.envelope.sha256);assert.deepEqual(files.map(file=>digest(file)),before);
});
test('read-only verification never repairs missing completion metadata or downgrades verified transfer state',async()=>{
 const f=await fixture(),published=await publishEncryptedBackup(f.options),file=path.join(f.options.receiptDirectory,f.options.transferId+'.transfer.json'),before=fs.readFileSync(file);
 fs.unlinkSync(published.completionMarker);
 await assert.rejects(require('./backup-offhost.cjs').verifyPublishedBackup({...f.options,expectedTransferReceiptHash:digest(file)}));
 assert.equal(fs.existsSync(published.completionMarker),false);assert.deepEqual(fs.readFileSync(file),before);
});
test('read-only verification rejects changed receipt pins and remote completion aliases',async()=>{
 const f=await fixture(),published=await publishEncryptedBackup(f.options),file=path.join(f.options.receiptDirectory,f.options.transferId+'.transfer.json');
 const verify=require('./backup-offhost.cjs').verifyPublishedBackup;
 await assert.rejects(verify({...f.options,expectedTransferReceiptHash:'0'.repeat(64)}),/CHANGED/);
 fs.linkSync(published.completionMarker,path.join(f.base,'completion-alias'));
 await assert.rejects(verify({...f.options,expectedTransferReceiptHash:digest(file)}),/HARDLINK/);
});
