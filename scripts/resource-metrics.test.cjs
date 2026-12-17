require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {sqlPoolSnapshot,projectDiskSnapshot}=require('../src/common/resource-metrics');
test('reads existing MSSQL pool getters without acquiring a connection or leaking configuration',()=>{
 const db={isInitialized:true,options:{type:'mssql',password:'PRIVATE_PASSWORD'},driver:{master:{connected:true,size:4,available:1,borrowed:2,pending:3,config:{password:'PRIVATE_POOL_PASSWORD'}}}};
 const result=sqlPoolSnapshot(db);assert.deepEqual(result,{status:'available',source:'mssql-primary-pool',size:4,idle:1,borrowed:2,pendingAcquires:3});assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
});
test('unknown/uninitialized/disconnected/malformed pool sources remain null rather than zero',()=>{
 for(const db of [{},{isInitialized:false},{isInitialized:true,options:{type:'postgres'}},{isInitialized:true,options:{type:'mssql'},driver:{master:{connected:false}}},{isInitialized:true,options:{type:'mssql'},driver:{master:{connected:true,size:-1,available:0,borrowed:0,pending:0}}}]){const r=sqlPoolSnapshot(db);assert.equal(r.status,'unavailable');assert.equal(r.size,null);assert.equal(r.pendingAcquires,null);}
});
test('getter failures or impossible availability relationships do not fail the Admin overview',()=>{
 const master={connected:true,size:1,available:1,borrowed:1,pending:0};
 assert.equal(sqlPoolSnapshot({isInitialized:true,options:{type:'mssql'},driver:{master}}).status,'unavailable');
 Object.defineProperty(master,'size',{get(){throw Error('PRIVATE_CONNECTION_STRING');}});assert.equal(JSON.stringify(sqlPoolSnapshot({isInitialized:true,options:{type:'mssql'},driver:{master}})).includes('PRIVATE_'),false);
});
test('filesystem metrics use statfs available blocks with safe units and never expose absolute paths',()=>{
 const root=path.resolve('..');const result=projectDiskSnapshot(root,()=>({bsize:4096n,blocks:100n,bfree:30n,bavail:20n}));
 assert.deepEqual(result,{status:'available',source:'project-filesystem',totalBytes:409600,freeBytes:122880,availableBytes:81920});assert.equal(JSON.stringify(result).includes(root),false);
});
test('filesystem failure, nonabsolute root or unsafe/impossible counters report unknown',()=>{
 const root=path.resolve('..');for(const [folder,stat] of [['relative',()=>({})],[root,()=>{throw Error('PRIVATE_PATH');}],[root,()=>({bsize:4096n,blocks:10n,bfree:5n,bavail:6n})],[root,()=>({bsize:4096n,blocks:BigInt(Number.MAX_SAFE_INTEGER),bfree:1n,bavail:1n})]]){const r=projectDiskSnapshot(folder,stat);assert.equal(r.status,'unavailable');assert.equal(r.totalBytes,null);assert.equal(JSON.stringify(r).includes('PRIVATE_'),false);}
});
test('actual project-local filesystem reading matches native statfs bytes without allocating disk',()=>{
 const root=path.resolve('..'),raw=fs.statfsSync(root,{bigint:true}),result=projectDiskSnapshot(root);assert.equal(result.status,'available');assert.equal(result.totalBytes,Number(raw.bsize*raw.blocks));assert.ok(result.availableBytes>0);
});
test('network-share roots are not queried as a local project filesystem source',()=>{
 let calls=0;const result=projectDiskSnapshot('\\\\untrusted\\share',()=>{calls++;return {bsize:4096n,blocks:10n,bfree:5n,bavail:4n};});assert.equal(result.status,'unavailable');assert.equal(calls,0);
});
