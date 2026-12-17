require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {checkCvStorageConsistency}=require('./backup-cv-consistency.cjs'),root=path.resolve(__dirname,'../..');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(count=1){
 const directory=fs.mkdtempSync(path.join(root,'.runtime/cv-restore-consistency-')),rows=[];
 for(let i=0;i<count;i++){const fileId=crypto.randomUUID(),bytes=Buffer.from('SYNTHETIC_CV_'+i);fs.writeFileSync(path.join(directory,fileId),bytes);rows.push({refKey:'A|'+i.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000|0000000000',fileId,sha256:sha(bytes)});}
 return {rows,options:{root,cvDirectory:directory,sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_RestoreTest_1796500000000_1'},pageSize:37,maxReferences:1000,maxFileBytes:5242880,maxTotalFileBytes:16777216,timeoutMs:10000},readPage:async({after,take})=>rows.filter(row=>row.refKey>after).slice(0,take)};
}
test('checks every reference through SQL-style keyset pages, including more than fifty rows',async()=>{
 const f=fixture(145),cursors=[],result=await checkCvStorageConsistency(f.options,{readPage:async options=>{cursors.push(options.after);return f.readPage(options);}});
 assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.references,145);assert.equal(result.uniqueFiles,145);assert.equal(result.sqlHashVerifiedReferences,145);assert.equal(result.complete,true);assert.equal(cursors.length,4);assert.equal(JSON.stringify(result).includes(f.rows[0].fileId),false);
});
test('duplicate file references reuse actual hashing while preserving per-reference hash checks',async()=>{
 const f=fixture();f.rows.push({refKey:'I|00000000-0000-0000-0000-000000000001|0000000001',fileId:f.rows[0].fileId,sha256:f.rows[0].sha256});const result=await checkCvStorageConsistency(f.options,{readPage:f.readPage});assert.equal(result.references,2);assert.equal(result.uniqueFiles,1);assert.equal(result.sqlHashVerifiedReferences,2);
});
test('missing files, incorrect SQL hashes and missing current-application hashes fail with private summaries',async()=>{
 for(const defect of ['missing','wrongHash','noHash']){const f=fixture();if(defect==='missing')fs.unlinkSync(path.join(f.options.cvDirectory,f.rows[0].fileId));else f.rows[0].sha256=defect==='wrongHash'?'a'.repeat(64):null;const result=await checkCvStorageConsistency(f.options,{readPage:f.readPage});assert.equal(result.status,'FAILED');assert.equal(result.failures,1);assert.equal(result.complete,true);assert.equal(JSON.stringify(result).includes(f.rows[0].fileId),false);}
});
test('historical admissions without stored SQL hash are presence-only and never claimed fully hash verified',async()=>{
 const f=fixture();f.rows[0]={...f.rows[0],refKey:'I|00000000-0000-0000-0000-000000000001|0000000001',sha256:null};const result=await checkCvStorageConsistency(f.options,{readPage:f.readPage});assert.equal(result.status,'PARTIAL IMPLEMENTATION');assert.equal(result.presentHistoricalReferencesWithoutSqlHash,1);assert.equal(result.sqlHashVerifiedReferences,0);assert.equal(result.complete,true);
});
test('primary database names, remote SQL targets, alias paths and hostile file identifiers are rejected',async()=>{
 const f=fixture();let called=0;const readPage=async()=>{called++;return [];};
 for(const patch of [{sql:{...f.options.sql,database:'VIntern_M2_BROWSER'}},{sql:{...f.options.sql,serverInstance:'remote.invalid'}},{cvDirectory:f.options.cvDirectory+'.'}])await assert.rejects(checkCvStorageConsistency({...f.options,...patch},{readPage}));assert.equal(called,0);
 f.rows[0].fileId='../outside';await assert.rejects(checkCvStorageConsistency(f.options,{readPage:f.readPage}),/REFERENCE_PROTOCOL/);
});
test('invalid pagination cannot silently omit, duplicate or repeat reference history',async()=>{
 const f=fixture(2);for(const rows of [[f.rows[1],f.rows[0]],[f.rows[0],f.rows[0]]])await assert.rejects(checkCvStorageConsistency(f.options,{readPage:async()=>rows}),/REFERENCE_PROTOCOL/);
 await assert.rejects(checkCvStorageConsistency(f.options,{readPage:async()=>Array(38).fill(f.rows[0])}),/REFERENCE_PROTOCOL/);
});
test('reference/byte budgets and cancellation produce incomplete SAFE_STOP, never PASS',async()=>{
 const f=fixture(3),limited=await checkCvStorageConsistency({...f.options,maxReferences:2},{readPage:f.readPage});assert.equal(limited.status,'SAFE_STOP');assert.equal(limited.complete,false);
 const bytes=await checkCvStorageConsistency({...f.options,maxTotalFileBytes:1},{readPage:f.readPage});assert.equal(bytes.status,'SAFE_STOP');assert.equal(bytes.complete,false);
 const controller=new AbortController();controller.abort();const cancelled=await checkCvStorageConsistency(f.options,{readPage:f.readPage,signal:controller.signal});assert.equal(cancelled.status,'SAFE_STOP');assert.equal(cancelled.reason,'CANCELLED_OR_TIMEOUT');
});
test('a stalled page is bounded by the qualification deadline',async()=>{
 const f=fixture(),keepAlive=setInterval(()=>{},1000);try{const result=await checkCvStorageConsistency({...f.options,timeoutMs:100},{readPage:()=>new Promise(()=>{})});assert.equal(result.status,'SAFE_STOP');assert.equal(result.complete,false);assert.equal(result.reason,'CANCELLED_OR_TIMEOUT');assert.ok(result.elapsedMs<5000);}finally{clearInterval(keepAlive);}
});
