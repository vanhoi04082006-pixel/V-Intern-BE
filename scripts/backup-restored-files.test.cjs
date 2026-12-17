require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {backup,restore,verifyRestoredFiles}=require('./backup-bundle.cjs');
const root=path.resolve(__dirname,'../..');
function fixture(){
 const base=fs.mkdtempSync(path.join(root,'.runtime/restored-files-'));
 const uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration');
 const keyFile=path.join(base,'key'),secret=path.join(base,'private.env');
 fs.mkdirSync(uploads);fs.mkdirSync(configuration);
 fs.writeFileSync(path.join(uploads,'cv.txt'),'synthetic restored CV');
 fs.writeFileSync(path.join(configuration,'public.json'),'{"release":1}');
 fs.writeFileSync(keyFile,crypto.randomBytes(32));fs.writeFileSync(secret,'SYNTHETIC_SECRET=one');
 const bundle=path.join(base,'bundle'),target=path.join(base,'isolated');
 const receipt=backup({root,uploads,configuration,keyFile,secrets:[secret],output:bundle});
 const options={root,bundle,target,keyFile,expectedManifestHash:receipt.manifestHash};
 restore(options);return {...options,base};
}
test('read-back verifies restored uploads, configuration and decrypted secrets without writing',()=>{
 const f=fixture(),file=path.join(f.target,'secrets/0/private.env');
 const before=fs.statSync(file),content=fs.readFileSync(file);
 const result=verifyRestoredFiles(f);
 assert.equal(result.status,'VERIFIED');assert.equal(result.scope,'RESTORED_FILE_INTEGRITY');
 assert.equal(result.files,3);assert.equal(result.sqlRestored,false);
 assert.deepEqual(fs.readFileSync(file),content);assert.equal(fs.statSync(file).mtimeMs,before.mtimeMs);
 assert.deepEqual(fs.readdirSync(f.target).sort(),['configuration','secrets','uploads']);
});
test('a missing restored file is an incomplete recovery, with no automatic repair',()=>{
 const f=fixture(),file=path.join(f.target,'uploads/cv.txt');fs.unlinkSync(file);
 assert.throws(()=>verifyRestoredFiles(f),/Restored file integrity|ENOENT/);
 assert.equal(fs.existsSync(file),false);
});
test('changed restored content and plaintext secrets fail the independent read-back',()=>{
 for(const name of ['uploads/cv.txt','secrets/0/private.env']){
  const f=fixture(),file=path.join(f.target,name);fs.appendFileSync(file,'changed');
  assert.throws(()=>verifyRestoredFiles(f),/integrity|budget/i);
  assert.ok(fs.readFileSync(file,'utf8').endsWith('changed'));
 }
});
test('unexpected files are rejected without deleting operator evidence',()=>{
 const f=fixture(),extra=path.join(f.target,'extra.txt');fs.writeFileSync(extra,'preserve');
 assert.throws(()=>verifyRestoredFiles(f),/Unmanifested restored content/);
 assert.equal(fs.readFileSync(extra,'utf8'),'preserve');
});
test('wrong decryption key and untrusted manifest never qualify restored plaintext',()=>{
 const f=fixture(),keyFile=path.join(f.base,'wrong-key');fs.writeFileSync(keyFile,crypto.randomBytes(32));
 assert.throws(()=>verifyRestoredFiles({...f,keyFile}));
 assert.throws(()=>verifyRestoredFiles({...f,expectedManifestHash:'0'.repeat(64)}),/Manifest integrity/);
 assert.equal(fs.readFileSync(path.join(f.target,'secrets/0/private.env'),'utf8'),'SYNTHETIC_SECRET=one');
});
test('read-back rejects an absent target and the source bundle itself',()=>{
 const f=fixture(),target=path.join(f.base,'absent');
 assert.throws(()=>verifyRestoredFiles({...f,target}),/existing isolated/);assert.equal(fs.existsSync(target),false);
 assert.throws(()=>verifyRestoredFiles({...f,target:f.bundle}),/outside the backup/);
});
test('verification bounds apply to restored trees as well as the retained source',()=>{
 const f=fixture();fs.mkdirSync(path.join(f.target,'extra-directory'));
 for(let i=0;i<145;i++)fs.mkdirSync(path.join(f.target,'extra-directory',String(i)));
 assert.throws(()=>verifyRestoredFiles({...f,maxEntries:16}),/BACKUP_VERIFICATION_BUDGET/);
});
test('case aliases cannot replace a missing expected file even when total file count matches',()=>{
 const f=fixture(),uploads=path.join(f.target,'uploads'),open=fs.opendirSync,lstat=fs.lstatSync;
 fs.unlinkSync(path.join(f.target,'configuration/public.json'));
 // Model enumeration from a case-sensitive directory without changing host flags.
 fs.opendirSync=function(file,...args){
  const directory=open.call(this,file,...args);if(path.resolve(file)!==uploads)return directory;
  const read=directory.readSync.bind(directory);let alias=false;
  directory.readSync=()=>{const entry=read();if(entry)return entry;if(alias)return null;alias=true;return {name:'CV.TXT',isSymbolicLink:()=>false};};
  return directory;
 };
 fs.lstatSync=function(file,...args){return lstat.call(this,path.resolve(file)===path.join(uploads,'CV.TXT')?path.join(uploads,'cv.txt'):file,...args);};
 try{assert.throws(()=>verifyRestoredFiles(f),/Duplicate restored path/);}finally{fs.opendirSync=open;fs.lstatSync=lstat;}
 assert.equal(fs.existsSync(path.join(f.target,'configuration/public.json')),false);
});
test('a different valid encrypted secret cannot replace the independently pinned manifest snapshot',()=>{
 const f=fixture(),secret=path.join(f.base,'private.env'),alternate=path.join(f.base,'alternate');
 fs.writeFileSync(secret,'SYNTHETIC_SECRET=two');
 backup({root,uploads:path.join(f.base,'uploads'),configuration:path.join(f.base,'configuration'),keyFile:f.keyFile,secrets:[secret],output:alternate});
 const ciphertext=fs.readFileSync(path.join(alternate,'secrets.aesgcm'));
 fs.writeFileSync(path.join(f.target,'secrets/0/private.env'),'SYNTHETIC_SECRET=two');
 const file=path.join(f.bundle,'secrets.aesgcm'),open=fs.openSync,close=fs.closeSync;
 let descriptor,swapped=false;
 fs.openSync=function(name,...args){const fd=open.call(this,name,...args);if(path.resolve(name)===file&&!swapped)descriptor=fd;return fd;};
 fs.closeSync=function(fd){const result=close.call(this,fd);if(fd===descriptor&&!swapped){swapped=true;fs.writeFileSync(file,ciphertext);}return result;};
 try{assert.throws(()=>verifyRestoredFiles(f),/integrity/i);assert.equal(swapped,true);}finally{fs.openSync=open;fs.closeSync=close;}
 assert.equal(fs.readFileSync(path.join(f.target,'secrets/0/private.env'),'utf8'),'SYNTHETIC_SECRET=two');
});
