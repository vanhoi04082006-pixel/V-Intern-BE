require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict');
const {ConfigService}=require('@nestjs/config'),{OperationalAlertsService}=require('../dist/operations/operational-alerts.service');
test('shutdown aborts the active bounded sampler and joins it before releasing the exact owned source',async()=>{
 const queries=[],db={query:async(sql,args)=>{queries.push({sql,args});return [];}},config=new ConfigService({NODE_ENV:'test',OPERATIONS_ALERTS_MONITOR_ENABLED:'true',OPERATIONS_ALERTS_SOURCE_ID:'shutdown-fixture'});
 let entered,release,receivedSignal;const began=new Promise(resolve=>{entered=resolve;}),service=new OperationalAlertsService(db,config,{},signal=>new Promise(resolve=>{receivedSignal=signal;release=resolve;signal?.addEventListener('abort',()=>resolve(null),{once:true});entered();}));
 let owner;service.acquire=async(sourceId,ownerId)=>{owner=ownerId;return {sourceId,ownerId,fencingToken:1};};
 const scan=service.scan();assert.equal(service.scan(),scan);await began;
 try{assert.ok(receivedSignal instanceof AbortSignal,'Active sampler requires a cancellation signal');const ended=await Promise.race([service.onModuleDestroy().then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),250))]);assert.equal(ended,true,'Shutdown must join without waiting for a stuck sampler');await scan;assert.equal(receivedSignal.aborted,true);assert.equal(service.status().errorCode,null);assert.equal(queries.length,1);assert.match(queries[0].sql,/ownerId=@1/);assert.equal(queries[0].args[0],'shutdown-fixture');assert.equal(queries[0].args[1],owner);}finally{release(null);await scan.catch(()=>undefined);await service.onModuleDestroy();}
});
