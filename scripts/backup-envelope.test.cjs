require('./project-storage.cjs')();const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {exportBundle,importBundle}=require('./backup-envelope.cjs'),{backup,verify,restore}=require('./backup-bundle.cjs'),root=path.resolve(__dirname,'../..');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(){const base=fs.mkdtempSync(path.join(root,'.runtime/backup-envelope-fixture-')),uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration'),keyFile=path.join(base,'bundle-key'),encryptionKeyFile=path.join(base,'transport-key'),secret=path.join(base,'secret.env');fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'cv'),'PRIVATE_CV_ENVELOPE_CANARY');fs.writeFileSync(path.join(configuration,'release.json'),'{}');fs.writeFileSync(keyFile,crypto.randomBytes(32));fs.writeFileSync(encryptionKeyFile,crypto.randomBytes(32));fs.writeFileSync(secret,'PRIVATE_SECRET_ENVELOPE_CANARY');const bundle=path.join(base,'bundle'),source=backup({root,output:bundle,uploads,configuration,keyFile,secrets:[secret]});return {base,bundle,keyFile,encryptionKeyFile,manifestHash:source.manifestHash,exportOptions:{root,bundle,expectedManifestHash:source.manifestHash,encryptionKeyFile,exportId:crypto.randomUUID(),outputDirectory:path.join(base,'exports'),maxPlaintextBytes:1048576,maxCiphertextBytes:2097152}};}
const input=(f,result,patch={})=>({root,envelope:result.envelope,expectedEnvelopeHash:result.sha256,expectedManifestHash:f.manifestHash,encryptionKeyFile:f.encryptionKeyFile,target:path.join(f.base,'imported'),importId:crypto.randomUUID(),receiptDirectory:path.join(f.base,'imports'),maxPlaintextBytes:1048576,maxCiphertextBytes:2097152,...patch});
test('streams a fully encrypted authenticated bundle and restores the original file/secret bytes',async()=>{
 const f=fixture(),exported=await exportBundle(f.exportOptions);assert.equal(exported.status,'VERIFIED');assert.equal(exported.offHostCopy,'NOT VERIFIED');assert.equal(sha(exported.envelope),exported.sha256);const bytes=fs.readFileSync(exported.envelope);assert.equal(bytes.subarray(0,4).toString(),'VIX1');assert.equal(bytes.includes(Buffer.from('PRIVATE_CV_ENVELOPE_CANARY')),false);assert.equal(bytes.includes(Buffer.from('PRIVATE_SECRET_ENVELOPE_CANARY')),false);
 const options=input(f,exported),imported=await importBundle(options);assert.equal(imported.status,'VERIFIED');assert.equal(verify({root,bundle:options.target,expectedManifestHash:f.manifestHash}).entries.length,3);const clear=path.join(f.base,'restored');restore({root,bundle:options.target,keyFile:f.keyFile,target:clear,expectedManifestHash:f.manifestHash});assert.equal(fs.readFileSync(path.join(clear,'uploads/cv'),'utf8'),'PRIVATE_CV_ENVELOPE_CANARY');assert.equal(fs.readFileSync(path.join(clear,'secrets/0/secret.env'),'utf8'),'PRIVATE_SECRET_ENVELOPE_CANARY');
 assert.deepEqual(await exportBundle(f.exportOptions),exported);assert.deepEqual(await importBundle(options),imported);
});
test('rejects tampering/truncation/wrong keys and never publishes unauthenticated files',async()=>{
 for(const mutate of [bytes=>{bytes[40]^=1;return bytes;},bytes=>{bytes[bytes.length-1]^=1;return bytes;},bytes=>bytes.subarray(0,bytes.length-8)]){const f=fixture(),exported=await exportBundle(f.exportOptions),bad=path.join(f.base,'bad.vix');fs.writeFileSync(bad,mutate(fs.readFileSync(exported.envelope)));const options=input(f,exported,{envelope:bad,expectedEnvelopeHash:sha(bad)});await assert.rejects(importBundle(options));assert.equal(fs.existsSync(options.target),false);}
 const f=fixture(),exported=await exportBundle(f.exportOptions),wrong=path.join(f.base,'wrong-key');fs.writeFileSync(wrong,crypto.randomBytes(32));const options=input(f,exported,{encryptionKeyFile:wrong});await assert.rejects(importBundle(options));assert.equal(fs.existsSync(options.target),false);
});
test('enforces trusted hashes, plaintext/ciphertext budgets and fresh target semantics',async()=>{
 const f=fixture();await assert.rejects(exportBundle({...f.exportOptions,maxPlaintextBytes:1}));const exported=await exportBundle({...f.exportOptions,exportId:crypto.randomUUID()});
 for(const patch of [{expectedEnvelopeHash:'a'.repeat(64)},{expectedManifestHash:'b'.repeat(64)},{maxPlaintextBytes:1},{maxCiphertextBytes:80}]){const options=input(f,exported,patch);await assert.rejects(importBundle(options));assert.equal(fs.existsSync(options.target),false);}
 const target=path.join(f.base,'existing');fs.mkdirSync(target);fs.writeFileSync(path.join(target,'preserve'),'original');await assert.rejects(importBundle(input(f,exported,{target})));assert.equal(fs.readFileSync(path.join(target,'preserve'),'utf8'),'original');
});
test('protects export intent, keys and source boundaries before publication',async()=>{
 const f=fixture(),exported=await exportBundle(f.exportOptions);await assert.rejects(exportBundle({...f.exportOptions,maxCiphertextBytes:1048576}),/INTENT_CONFLICT/);fs.writeFileSync(f.encryptionKeyFile,crypto.randomBytes(32));await assert.rejects(exportBundle(f.exportOptions),/INTENT_CONFLICT/);assert.equal(sha(exported.envelope),exported.sha256);
 const other=fixture();await assert.rejects(exportBundle({...other.exportOptions,outputDirectory:path.join(other.bundle,'exports')}));await assert.rejects(exportBundle({...other.exportOptions,expectedManifestHash:'a'.repeat(64)}));
});
test('cancellation and changed source bytes cannot publish an envelope or import target',async()=>{
 const f=fixture(),cancelled=new AbortController();cancelled.abort();await assert.rejects(exportBundle(f.exportOptions,{signal:cancelled.signal}));assert.equal(fs.existsSync(f.exportOptions.outputDirectory),false);
 const exporting=exportBundle(f.exportOptions);fs.writeFileSync(path.join(f.bundle,'uploads/cv'),'CHANGED_DURING_EXPORT');await assert.rejects(exporting);assert.equal(fs.existsSync(path.join(f.exportOptions.outputDirectory,f.exportOptions.exportId+'.vix')),false);
 const other=fixture(),exported=await exportBundle(other.exportOptions),controller=new AbortController(),options=input(other,exported),importing=importBundle(options,{signal:controller.signal});controller.abort();await assert.rejects(importing);assert.equal(fs.existsSync(options.target),false);
});
test('authenticated hostile manifests cannot traverse paths, target Windows devices or alias entries',async()=>{
 for(const name of ['../escape','C:/escape','uploads/cv:stream','uploads/NUL.txt','uploads/trailing.']){
  const f=fixture(),manifest=JSON.parse(fs.readFileSync(path.join(f.bundle,'manifest.json'),'utf8'));manifest.entries[0].name=name;const options=forged(f,manifest);await assert.rejects(importBundle(options),/UNSAFE_ENVELOPE_ENTRY/);assert.equal(fs.existsSync(options.target),false);assert.equal(fs.existsSync(path.join(f.base,'escape')),false);
 }
 const f=fixture(),manifest=JSON.parse(fs.readFileSync(path.join(f.bundle,'manifest.json'),'utf8'));manifest.entries.push({...manifest.entries[0],name:'uploads/CV'});await assert.rejects(importBundle(forged(f,manifest)),/INVALID_ENVELOPE_ENTRY/);
});
test('authenticated size claims cannot force oversized payload allocation or unbounded gzip expansion',async()=>{
 const f=fixture(),manifest=JSON.parse(fs.readFileSync(path.join(f.bundle,'manifest.json'),'utf8'));manifest.entries[0].bytes=1073741824;const options=forged(f,manifest);await assert.rejects(importBundle(options),/ENVELOPE_PLAINTEXT_BUDGET/);assert.equal(fs.existsSync(options.target),false);
});
test('the exact exported manifest bytes must match the trusted manifest hash',async()=>{
 const f=fixture(),manifestFile=path.join(f.bundle,'manifest.json'),open=fs.promises.open;let mutated=false;
 fs.promises.open=async function(file,...args){const handle=await open.call(this,file,...args);if(String(file)===manifestFile){const read=handle.read.bind(handle);handle.read=async function(buffer,...readArgs){const result=await read(buffer,...readArgs);if(!mutated&&result.bytesRead){const offset=buffer.indexOf(Buffer.from('schemaVersion'));assert.ok(offset>=0);buffer[offset]='S'.charCodeAt(0);mutated=true;}return result;};}return handle;};
 try{await assert.rejects(exportBundle(f.exportOptions),/ENVELOPE_MANIFEST_INTEGRITY/);assert.equal(mutated,true);assert.equal(fs.existsSync(f.exportOptions.outputDirectory),false);}finally{fs.promises.open=open;}
});
test('a different valid ciphertext for the same manifest cannot bypass the trusted envelope hash',async()=>{
 const f=fixture(),first=await exportBundle(f.exportOptions),second=await exportBundle({...f.exportOptions,exportId:crypto.randomUUID()});assert.notEqual(first.sha256,second.sha256);
 const open=fs.openSync,openAsync=fs.promises.open;let opens=0,swapped=false;
 const swap=()=>{if(!swapped){fs.copyFileSync(second.envelope,first.envelope);swapped=true;}};
 fs.openSync=function(file,...args){if(String(file)===first.envelope&&++opens===2)swap();return open.call(this,file,...args);};
 fs.promises.open=async function(file,...args){const handle=await openAsync.call(this,file,...args);if(String(file)===first.envelope)swap();return handle;};
 const options=input(f,first);try{await assert.rejects(importBundle(options));assert.equal(swapped,true);assert.equal(fs.existsSync(options.target),false);}finally{fs.openSync=open;fs.promises.open=openAsync;}
});
test('an unrelated destination created during export publication is preserved',async()=>{
 const f=fixture(),envelope=path.join(f.exportOptions.outputDirectory,f.exportOptions.exportId+'.vix'),rename=fs.renameSync,link=fs.linkSync;let raced=false;
 const race=(source,target)=>{if(target===envelope&&!raced){fs.writeFileSync(target,'FOREIGN_BACKUP',{flag:'wx'});raced=true;}};
 fs.renameSync=function(source,target){race(source,target);return rename.call(this,source,target);};fs.linkSync=function(source,target){race(source,target);return link.call(this,source,target);};
 try{await assert.rejects(exportBundle(f.exportOptions));assert.equal(raced,true);assert.equal(fs.readFileSync(envelope,'utf8'),'FOREIGN_BACKUP');}finally{fs.renameSync=rename;fs.linkSync=link;}
});
test('Windows alias components cannot bypass key and output separation',async()=>{
 const f=fixture();for(const patch of [{bundle:f.bundle+'.'},{encryptionKeyFile:f.encryptionKeyFile+' '},{outputDirectory:path.join(f.base+'.','exports')}])await assert.rejects(exportBundle({...f.exportOptions,...patch}),/UNSAFE_ENVELOPE_PATH/);
 assert.equal(fs.existsSync(f.exportOptions.outputDirectory),false);
});
test('verification yields to cancellation before publishing output',async()=>{
 const f=fixture(),controller=new AbortController(),pending=exportBundle(f.exportOptions,{signal:controller.signal});setImmediate(()=>controller.abort());await assert.rejects(pending);assert.equal(fs.existsSync(path.join(f.exportOptions.outputDirectory,f.exportOptions.exportId+'.vix')),false);
});
test('key growth after descriptor stat is bounded and rejected',async()=>{
 const f=fixture(),open=fs.openSync,stat=fs.fstatSync;let keyFd,grew=false;
 fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(String(file)===f.encryptionKeyFile)keyFd=fd;return fd;};fs.fstatSync=function(fd,...args){const value=stat.call(this,fd,...args);if(fd===keyFd&&!grew){fs.appendFileSync(f.encryptionKeyFile,'x');grew=true;}return value;};
 try{await assert.rejects(exportBundle(f.exportOptions),/ENVELOPE_METADATA_OR_KEY_LIMIT/);assert.equal(grew,true);assert.equal(fs.existsSync(f.exportOptions.outputDirectory),false);}finally{fs.openSync=open;fs.fstatSync=stat;}
});
test('receipt growth after descriptor stat cannot trigger an unbounded metadata read',async()=>{
 const f=fixture();await exportBundle(f.exportOptions);const receipt=path.join(f.exportOptions.outputDirectory,f.exportOptions.exportId+'.export.json'),open=fs.openSync,stat=fs.fstatSync;let receiptFd,grew=false;
 fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(String(file)===receipt)receiptFd=fd;return fd;};fs.fstatSync=function(fd,...args){const value=stat.call(this,fd,...args);if(fd===receiptFd&&!grew){fs.appendFileSync(receipt,Buffer.alloc(65537));grew=true;}return value;};
 try{await assert.rejects(exportBundle(f.exportOptions),/ENVELOPE_METADATA_OR_KEY_LIMIT/);assert.equal(grew,true);}finally{fs.openSync=open;fs.fstatSync=stat;}
});
test('archive close rejection still zeroes key buffers and releases the import lease',async()=>{
 const f=fixture(),exported=await exportBundle(f.exportOptions),open=fs.promises.open,decipher=crypto.createDecipheriv;let derived;
 fs.promises.open=async function(file,...args){const handle=await open.call(this,file,...args);if(String(file)===exported.envelope){const close=handle.close.bind(handle);handle.close=async()=>{await close();throw Error('INJECTED_CLOSE_FAILURE');};}return handle;};crypto.createDecipheriv=function(algorithm,key,...args){derived=key;return decipher.call(this,algorithm,key,...args);};
 const options=input(f,exported);try{await assert.rejects(importBundle(options),/INJECTED_CLOSE_FAILURE/);assert.ok(derived);assert.equal(derived.every(byte=>byte===0),true);assert.equal(fs.existsSync(options.target+'.import.lock'),false);}finally{fs.promises.open=open;crypto.createDecipheriv=decipher;}
});
test('a copy of the transport key inside a valid bundle is excluded by value before export',async()=>{
 const f=fixture();fs.writeFileSync(path.join(f.base,'configuration','transport.bin'),fs.readFileSync(f.encryptionKeyFile));const bundle=path.join(f.base,'bundle-with-transport-key'),created=backup({root,output:bundle,uploads:path.join(f.base,'uploads'),configuration:path.join(f.base,'configuration'),keyFile:f.keyFile,secrets:[]});
 await assert.rejects(exportBundle({...f.exportOptions,bundle,expectedManifestHash:created.manifestHash}),/ENVELOPE_KEY_MUST_REMAIN_SEPARATE/);assert.equal(fs.existsSync(f.exportOptions.outputDirectory),false);
});
test('an archive growing after its descriptor stat cannot be accepted',async()=>{
 const f=fixture(),exported=await exportBundle(f.exportOptions),open=fs.promises.open;let grew=false;
 fs.promises.open=async function(file,...args){const handle=await open.call(this,file,...args);if(String(file)===exported.envelope){const stat=handle.stat.bind(handle);handle.stat=async function(...statArgs){const value=await stat(...statArgs);if(!grew){fs.appendFileSync(file,Buffer.from('EXCESS'));grew=true;}return value;};}return handle;};
 const options=input(f,exported);try{await assert.rejects(importBundle(options),/CIPHERTEXT_INTEGRITY/);assert.equal(grew,true);assert.equal(fs.existsSync(options.target),false);}finally{fs.promises.open=open;}
});
test('actual decompression expansion and extra gzip members cannot publish a target',async()=>{
 const f=fixture(),manifest=JSON.parse(fs.readFileSync(path.join(f.bundle,'manifest.json'),'utf8')),large=structuredClone(manifest);large.sqlIncluded=false;large.entries=[{name:'secrets.aesgcm',bytes:10,sha256:crypto.createHash('sha256').update(Buffer.alloc(10)).digest('hex')}];
 const expanded={...forged(f,large,Buffer.alloc(2097152)),maxPlaintextBytes:Buffer.byteLength(JSON.stringify(large))+14};await assert.rejects(importBundle(expanded),/ENVELOPE_PLAINTEXT_BUDGET/);assert.equal(fs.existsSync(expanded.target),false);
 const data=Buffer.concat(manifest.entries.map(entry=>fs.readFileSync(path.join(f.bundle,entry.name)))),options=forged(f,manifest,data,true);await assert.rejects(importBundle(options),/UNEXPECTED_ENVELOPE_PAYLOAD/);assert.equal(fs.existsSync(options.target),false);
});
function forged(f,manifest,extra=Buffer.alloc(0),secondMember=false){
 const bytes=Buffer.from(JSON.stringify(manifest)),manifestHash=crypto.createHash('sha256').update(bytes).digest('hex'),length=Buffer.alloc(4);length.writeUInt32BE(bytes.length);const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),header=Buffer.concat([Buffer.from('VIX1'),salt,iv,Buffer.from(manifestHash,'hex')]),key=Buffer.from(crypto.hkdfSync('sha256',fs.readFileSync(f.encryptionKeyFile),salt,Buffer.from('VIntern-authenticated-backup-export-v1'),32)),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(header);const gzip=require('node:zlib'),compressed=Buffer.concat([gzip.gzipSync(Buffer.concat([length,bytes,extra])),...(secondMember?[gzip.gzipSync(Buffer.from('TRAILING_MEMBER'))]:[])]),encrypted=Buffer.concat([cipher.update(compressed),cipher.final()]),envelope=path.join(f.base,'hostile.vix');fs.writeFileSync(envelope,Buffer.concat([header,encrypted,cipher.getAuthTag()]));key.fill(0);return input(f,{envelope,sha256:sha(envelope)},{expectedManifestHash:manifestHash});
}
