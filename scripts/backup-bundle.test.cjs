const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
require('./project-storage.cjs')();
const {backup,verify,restore}=require('./backup-bundle.cjs');
const root=path.resolve(__dirname,'../..'),fixture=fs.mkdtempSync(path.join(root,'.runtime','backup-bundle-fixture-'));
const uploads=path.join(fixture,'uploads'),configuration=path.join(fixture,'configuration'),keyFile=path.join(fixture,'key.bin'),secrets=path.join(fixture,'private.env'),sql=path.join(fixture,'synthetic.bak');
fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'fixture-cv'),'synthetic CV');fs.writeFileSync(path.join(configuration,'release.json'),'{"version":1}');fs.writeFileSync(keyFile,crypto.randomBytes(32));fs.writeFileSync(secrets,'FIXTURE_SECRET=private-canary');fs.writeFileSync(sql,'synthetic SQL backup placeholder — not a SQL backup qualification');
let result,bundle=path.join(fixture,'bundle');
test('backs up uploads/config/SQL artifact and encrypted secrets without copying the key',()=>{
 result=backup({root,uploads,configuration,keyFile,secrets:[secrets],sqlBackup:sql,output:bundle});assert.equal(result.sqlIncluded,true);
 assert.equal(fs.readFileSync(path.join(bundle,'secrets.aesgcm')).includes(Buffer.from('private-canary')),false);
 assert.equal(verify({root,bundle,expectedManifestHash:result.manifestHash}).entries.length,4);
});
test('restores byte-exactly to an isolated target and never overwrites it',()=>{
 const target=path.join(fixture,'restored'),restored=restore({root,bundle,keyFile,expectedManifestHash:result.manifestHash,target});assert.equal(restored.sqlRestored,false);assert.equal(fs.readFileSync(path.join(target,'uploads','fixture-cv'),'utf8'),'synthetic CV');assert.equal(fs.readFileSync(path.join(target,'secrets','0','private.env'),'utf8'),'FIXTURE_SECRET=private-canary');assert.throws(()=>restore({root,bundle,keyFile,expectedManifestHash:result.manifestHash,target}),/fresh isolated/);
});
test('detects wrong keys before producing restored files',()=>{
 const wrong=path.join(fixture,'wrong.key');fs.writeFileSync(wrong,crypto.randomBytes(32));const target=path.join(fixture,'wrong-restore');assert.throws(()=>restore({root,bundle,keyFile:wrong,expectedManifestHash:result.manifestHash,target}));assert.equal(fs.existsSync(target),false);
});
test('refuses path escape, storage budget overflow, cleartext secrets configuration and key inclusion',()=>{
 assert.throws(()=>backup({root,uploads,configuration,keyFile,secrets:[],output:path.join(fixture,'nan-budget'),maxBytes:NaN}),/Invalid backup limits/);
 assert.throws(()=>backup({root,uploads,configuration,keyFile,secrets:[],output:path.join(fixture,'budget'),maxBytes:1}),/STORAGE_BUDGET/);
 assert.throws(()=>backup({root,uploads,configuration,keyFile,secrets:[keyFile],output:path.join(fixture,'bad-key')}),/encryption key/);
 fs.writeFileSync(path.join(configuration,'.env'),'PRIVATE');assert.throws(()=>backup({root,uploads,configuration,keyFile,secrets:[],output:path.join(fixture,'plain-secret')}),/encrypted/);fs.unlinkSync(path.join(configuration,'.env'));
 assert.throws(()=>verify({root,bundle:path.parse(root).root,expectedManifestHash:result.manifestHash}),/inside/);
});
test('uses the configured project storage root when invoked from a nested release package',()=>{
 const scripts=path.join(fixture,'release','be','scripts');fs.mkdirSync(scripts,{recursive:true});
 for(const name of ['backup-bundle.cjs','project-storage.cjs'])fs.copyFileSync(path.join(__dirname,name),path.join(scripts,name));
 const config=path.join(fixture,'verify-config.json');fs.writeFileSync(config,JSON.stringify({bundle,expectedManifestHash:result.manifestHash}));
 const output=require('node:child_process').execFileSync(process.execPath,[path.join(scripts,'backup-bundle.cjs'),'verify',config],{env:{...process.env,PROJECT_STORAGE_ROOT:root},encoding:'utf8',windowsHide:true});
 assert.equal(JSON.parse(output).schemaVersion,1);
});
test('detects tampering and unexpected content',()=>{
 fs.writeFileSync(path.join(bundle,'extra'),'unexpected');assert.throws(()=>verify({root,bundle,expectedManifestHash:result.manifestHash}),/Unmanifested/);fs.unlinkSync(path.join(bundle,'extra'));
 fs.appendFileSync(path.join(bundle,'uploads','fixture-cv'),'corruption');assert.throws(()=>verify({root,bundle,expectedManifestHash:result.manifestHash}),/integrity/);
});
test('verification budgets bound the actual tree, including directories and payload bytes',()=>{
 const bounded=path.join(fixture,'bounded-bundle'),created=backup({root,uploads,configuration,keyFile,secrets:[],output:bounded});
 assert.throws(()=>verify({root,bundle:bounded,expectedManifestHash:created.manifestHash,maxEntries:1}),/VERIFICATION_BUDGET/);
 assert.throws(()=>verify({root,bundle:bounded,expectedManifestHash:created.manifestHash,maxVerificationBytes:1}),/VERIFICATION_BUDGET/);
 assert.equal(verify({root,bundle:bounded,expectedManifestHash:created.manifestHash,maxEntries:100001}).schemaVersion,1);
 const target=path.join(fixture,'bounded-restore');
 assert.throws(()=>restore({root,bundle:bounded,keyFile,expectedManifestHash:created.manifestHash,target,maxEntries:1}),/VERIFICATION_BUDGET/);
 assert.equal(fs.existsSync(target),false);
});
function privateFixture(){const base=fs.mkdtempSync(path.join(root,'.runtime/backup-io-')),uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration'),keyFile=path.join(base,'key'),secret=path.join(base,'secret.env');fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'cv'),'SYNTHETIC_CV_BYTES');fs.writeFileSync(keyFile,crypto.randomBytes(32));fs.writeFileSync(secret,'SYNTHETIC_PRIVATE_SECRET');return {base,uploads,configuration,keyFile,secret,options:{root,uploads,configuration,keyFile,secrets:[secret],output:path.join(base,'bundle')}};}
test('a secret growing after preflight cannot exceed the actual encrypted input limit',()=>{
 const f=privateFixture(),open=fs.openSync;let grew=false;fs.openSync=function(file,flags,...args){if(String(file)===f.secret&&flags==='r'&&!grew){grew=true;fs.writeFileSync(f.secret,Buffer.alloc(1048577));}return open.call(this,file,flags,...args);};
 try{assert.throws(()=>backup(f.options),/size|limit/i);assert.equal(grew,true);assert.equal(fs.existsSync(path.join(f.options.output,'manifest.sha256')),false);}finally{fs.openSync=open;}
});
test('wrong secret-decryption keys are zeroed even when authentication fails',()=>{
 const f=privateFixture(),created=backup(f.options),wrong=path.join(f.base,'wrong-key'),decipher=crypto.createDecipheriv;fs.writeFileSync(wrong,crypto.randomBytes(32));let observed;crypto.createDecipheriv=function(algorithm,key,...args){observed=key;return decipher.call(this,algorithm,key,...args);};
 try{assert.throws(()=>restore({root,bundle:f.options.output,keyFile:wrong,target:path.join(f.base,'restored'),expectedManifestHash:created.manifestHash}));assert.ok(observed);assert.equal(observed.every(byte=>byte===0),true);}finally{crypto.createDecipheriv=decipher;}
});
test('backup preflight rejection zeroes an already-read encryption key',()=>{
 const f=privateFixture(),open=fs.openSync,close=fs.closeSync,read=fs.readSync,readFile=fs.readFileSync,keys=new Set();let observed;
 fs.writeFileSync(path.join(f.configuration,'.env'),'SYNTHETIC_SECRET');fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(String(file)===f.keyFile)keys.add(fd);return fd;};fs.closeSync=function(fd){keys.delete(fd);return close.call(this,fd);};fs.readSync=function(fd,buffer,...args){const count=read.call(this,fd,buffer,...args);if(keys.has(fd)&&count)observed=buffer.subarray(0,count);return count;};fs.readFileSync=function(file,...args){const value=readFile.call(this,file,...args);if(String(file)===f.keyFile)observed=value;return value;};
 try{assert.throws(()=>backup(f.options),/encrypted/);assert.ok(observed);assert.equal(observed.every(byte=>byte===0),true);}finally{fs.openSync=open;fs.closeSync=close;fs.readSync=read;fs.readFileSync=readFile;}
});
test('verification cannot substitute unpinned manifest metadata after hashing',()=>{
 const f=privateFixture(),created=backup(f.options),manifest=path.join(f.options.output,'manifest.json'),read=fs.readFileSync,original=JSON.parse(read(manifest));
 fs.readFileSync=function(file,...args){const value=read.call(this,file,...args);if(String(file)===manifest){const changed=JSON.parse(value.toString());changed.createdAt='UNTRUSTED';return Buffer.from(JSON.stringify(changed));}return value;};
 try{const value=verify({root,bundle:f.options.output,expectedManifestHash:created.manifestHash});assert.equal(value.createdAt,original.createdAt);}finally{fs.readFileSync=read;}
});
test('actual manifest bytes are hashed even when the descriptor read is altered',()=>{
 const f=privateFixture(),created=backup(f.options),manifest=path.join(f.options.output,'manifest.json'),open=fs.openSync,close=fs.closeSync,read=fs.readSync,fds=new Set();let changed=false;
 fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(String(file)===manifest)fds.add(fd);return fd;};fs.closeSync=function(fd){fds.delete(fd);return close.call(this,fd);};fs.readSync=function(fd,buffer,...args){const count=read.call(this,fd,buffer,...args);if(fds.has(fd)&&count&&!changed){const offset=buffer.indexOf(Buffer.from('createdAt'));assert.ok(offset>=0);buffer[offset]=67;changed=true;}return count;};
 try{assert.throws(()=>verify({root,bundle:f.options.output,expectedManifestHash:created.manifestHash}),/integrity/);assert.equal(changed,true);}finally{fs.openSync=open;fs.closeSync=close;fs.readSync=read;}
});
test('source growth after preflight cannot exceed the actual copy budget',()=>{
 const f=privateFixture(),source=path.join(f.uploads,'cv'),open=fs.openSync;let grew=false;fs.openSync=function(file,flags,...args){if(String(file)===source&&flags==='r'&&!grew){grew=true;fs.writeFileSync(source,Buffer.alloc(129));}return open.call(this,file,flags,...args);};
 try{assert.throws(()=>backup({...f.options,maxBytes:128}),/BUDGET|size limit/);assert.equal(grew,true);assert.equal(fs.existsSync(path.join(f.options.output,'manifest.sha256')),false);}finally{fs.openSync=open;}
});
test('a Windows case alias cannot include the encryption key in copied configuration',()=>{
 const f=privateFixture(),actual=path.join(f.configuration,'transport.bin');fs.renameSync(f.keyFile,actual);assert.throws(()=>backup({...f.options,keyFile:path.join(f.configuration,'TRANSPORT.BIN')}),/outside|encryption key|ENOENT/i);assert.equal(fs.existsSync(f.options.output),false);
});
test('hard links cannot copy the key or declared plaintext secrets under another name',()=>{
 for(const key of [true,false]){const f=privateFixture();fs.linkSync(key?f.keyFile:f.secret,path.join(f.configuration,'alias.bin'));assert.throws(()=>backup(f.options),/outside|encryption key/i);assert.equal(fs.existsSync(f.options.output),false);}
});
test('copied key bytes are excluded even without a shared file identity',()=>{
 const f=privateFixture();fs.copyFileSync(f.keyFile,path.join(f.configuration,'copied.bin'));assert.throws(()=>backup(f.options),/encryption key/i);assert.equal(fs.existsSync(f.options.output),false);
});
test('authenticated malformed secret records cannot create restored files',()=>{
 const f=privateFixture();backup(f.options);const manifestFile=path.join(f.options.output,'manifest.json'),original=JSON.parse(fs.readFileSync(manifestFile)),file=path.join(f.options.output,'secrets.aesgcm');
 const valid={name:'secret.env',index:0,data:Buffer.from('SYNTHETIC_PRIVATE').toString('base64')},cases=[[{...valid,name:'../escape'}],[{...valid,name:'CON.txt'}],[{...valid,name:'trailing.'}],[{...valid,index:64}],[valid,{...valid,name:'another.env'}],[{...valid,data:'Zh=='}],[{...valid,data:Buffer.alloc(1048577).toString('base64')}]];
 for(const rows of cases){const iv=crypto.randomBytes(12),key=fs.readFileSync(f.keyFile),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),sealed=Buffer.concat([Buffer.from('VIB1'),iv,cipher.update(Buffer.from(JSON.stringify(rows))),cipher.final(),cipher.getAuthTag()]);key.fill(0);fs.writeFileSync(file,sealed);const manifest=structuredClone(original),entry=manifest.entries.find(row=>row.name==='secrets.aesgcm');entry.bytes=sealed.length;entry.sha256=crypto.createHash('sha256').update(sealed).digest('hex');const bytes=Buffer.from(JSON.stringify(manifest));fs.writeFileSync(manifestFile,bytes);const target=path.join(f.base,'restored');assert.throws(()=>restore({root,bundle:f.options.output,keyFile:f.keyFile,target,expectedManifestHash:crypto.createHash('sha256').update(bytes).digest('hex')}));assert.equal(fs.existsSync(target),false);assert.equal(fs.existsSync(path.join(f.base,'escape')),false);}
});
test('the full allowed one-MiB secret round-trips exactly',()=>{
 const f=privateFixture(),value=Buffer.alloc(1048576,7);fs.writeFileSync(f.secret,value);const result=backup(f.options),target=path.join(f.base,'restored');restore({root,bundle:f.options.output,keyFile:f.keyFile,target,expectedManifestHash:result.manifestHash});assert.equal(fs.readFileSync(path.join(target,'secrets/0/secret.env')).equals(value),true);value.fill(0);
});
test('short descriptor reads cannot copy a key substituted after preflight',()=>{
 const f=privateFixture(),source=path.join(f.configuration,'mutable.bin'),key=fs.readFileSync(f.keyFile),open=fs.openSync,close=fs.closeSync,read=fs.readSync,fds=new Set();fs.writeFileSync(source,Buffer.alloc(32,3));let opens=0,changed=false;
 fs.openSync=function(file,flags,...args){const selected=String(file)===source&&flags==='r';if(selected&&++opens===2){fs.writeFileSync(source,key);changed=true;}const fd=open.call(this,file,flags,...args);if(selected&&opens===2)fds.add(fd);return fd;};fs.closeSync=function(fd){fds.delete(fd);return close.call(this,fd);};fs.readSync=function(fd,buffer,offset,length,position){return read.call(this,fd,buffer,offset,fds.has(fd)?Math.min(16,length):length,position);};
 try{assert.throws(()=>backup(f.options),/encryption key/i);assert.equal(changed,true);const copied=path.join(f.options.output,'configuration/mutable.bin');if(fs.existsSync(copied))assert.equal(fs.statSync(copied).size,0);}finally{key.fill(0);fs.openSync=open;fs.closeSync=close;fs.readSync=read;}
});
test('a declared-secret hard link introduced after preflight is denied by the copy descriptor',()=>{
 const f=privateFixture(),source=path.join(f.configuration,'ordinary.bin'),open=fs.openSync;fs.writeFileSync(source,'PUBLIC');let changed=false;fs.openSync=function(file,flags,...args){if(String(file)===source&&flags==='r'&&!changed){changed=true;fs.unlinkSync(source);fs.linkSync(f.secret,source);}return open.call(this,file,flags,...args);};
 try{assert.throws(()=>backup(f.options),/outside|protected|secret/i);assert.equal(changed,true);assert.equal(fs.existsSync(path.join(f.options.output,'configuration/ordinary.bin')),false);}finally{fs.openSync=open;}
});
test('the identity of the actual encrypted secret snapshot remains protected after pathname replacement',()=>{
 const f=privateFixture(),source=path.join(f.configuration,'ordinary.bin'),open=fs.openSync;fs.writeFileSync(source,'PUBLIC');let snapshotChanged=false,aliasChanged=false;
 fs.openSync=function(file,flags,...args){
  if(String(file)===f.secret&&flags==='r'&&!snapshotChanged){snapshotChanged=true;fs.renameSync(f.secret,path.join(f.base,'original-secret'));fs.writeFileSync(f.secret,'SYNTHETIC_NEW_PRIVATE_SNAPSHOT');}
  if(String(file)===source&&flags==='r'&&!aliasChanged){aliasChanged=true;fs.unlinkSync(source);fs.linkSync(f.secret,source);fs.renameSync(f.secret,path.join(f.base,'retained-secret-snapshot'));fs.writeFileSync(f.secret,'PUBLIC_AFTER_SNAPSHOT');}
  return open.call(this,file,flags,...args);
 };
 try{assert.throws(()=>backup(f.options),/outside|protected|secret/i);assert.equal(snapshotChanged,true);assert.equal(aliasChanged,true);assert.equal(fs.existsSync(path.join(f.options.output,'configuration/ordinary.bin')),false);}finally{fs.openSync=open;}
});
test('a truncated descriptor cannot satisfy a larger manifest byte claim',()=>{
 const f=privateFixture();backup(f.options);const file=path.join(f.options.output,'uploads/cv'),manifestFile=path.join(f.options.output,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestFile)),value=Buffer.from('0123456789abcdef'),entry=manifest.entries.find(row=>row.name==='uploads/cv');fs.writeFileSync(file,Buffer.concat([value,value]));entry.bytes=32;entry.sha256=crypto.createHash('sha256').update(value).digest('hex');const bytes=Buffer.from(JSON.stringify(manifest));fs.writeFileSync(manifestFile,bytes);const open=fs.openSync;let changed=false;
 fs.openSync=function(source,flags,...args){if(String(source)===file&&flags==='r'&&!changed){changed=true;fs.truncateSync(file,16);}return open.call(this,source,flags,...args);};
 try{assert.throws(()=>verify({root,bundle:f.options.output,expectedManifestHash:crypto.createHash('sha256').update(bytes).digest('hex')}),/integrity|changed|BUDGET/i);assert.equal(changed,true);}finally{fs.openSync=open;}
});
