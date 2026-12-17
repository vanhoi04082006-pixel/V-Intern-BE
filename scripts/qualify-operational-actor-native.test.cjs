const test=require('node:test'),assert=require('node:assert/strict'),{checkEmptyFixture,checkActualTarget}=require('./qualify-operational-actor-native.cjs');
const {sameDatabaseName}=require('./qualify-operational-actor.cjs');
test('blocks primary names differing only in case or surrounding whitespace before opening a write connection',()=>{
 assert.equal(sameDatabaseName('vintern_e2e_ci_1_1','VIntern_E2E_CI_1_1'),true);assert.equal(sameDatabaseName(' VIntern_E2E_CI_1_1 ','VIntern_E2E_CI_1_1'),true);assert.equal(sameDatabaseName('VIntern_M2_BROWSER','VIntern_E2E_CI_1_1'),false);assert.throws(()=>sameDatabaseName(undefined,'VIntern_E2E_CI_1_1'),/Explicit database/);
});
test('requires explicit committed synthetic-fixture mode, zero users and zero competing sessions',()=>{
 const facts={users:0,activeSessions:0,dataFreeBytes:2097152,logFreeBytes:2097152};
 assert.doesNotThrow(()=>checkEmptyFixture({fixtureMode:'empty-owned-ci'},facts));
 assert.throws(()=>checkEmptyFixture({},facts),/Explicit/);
 for(const changed of [{users:1},{activeSessions:1},{users:null},{activeSessions:undefined}])assert.throws(()=>checkEmptyFixture({fixtureMode:'empty-owned-ci'},{...facts,...changed}),/Empty inactive/);
});
test('rejects missing or insufficient SQL space instead of growing files or weakening the guard',()=>{
 for(const changed of [{dataFreeBytes:1048575},{logFreeBytes:1048575},{dataFreeBytes:null},{logFreeBytes:NaN}])assert.throws(()=>checkEmptyFixture({fixtureMode:'empty-owned-ci'},{users:0,activeSessions:0,dataFreeBytes:2097152,logFreeBytes:2097152,...changed}),/SAFE_STOP/);
});
test('binds application writes to the same instance, database, exact files and observed app session as operator preflight',()=>{
 const files=[{physical_name:'D:\\sql-fixture\\VIntern_E2E_CI_1_1\\data.mdf',type:0,bytes:8388608},{physical_name:'D:\\sql-fixture\\VIntern_E2E_CI_1_1\\log.ldf',type:1,bytes:8388608}],original={machine:'LOCAL',instance:'CI',databaseId:7,brokerGuid:'synthetic-guid',files};
 const operator={...original,ownedSessions:1},actual={...original};assert.doesNotThrow(()=>checkActualTarget(original,operator,actual,files));
 for(const change of [{instance:'OTHER'},{machine:'REMOTE'},{databaseId:8},{brokerGuid:'other'}])assert.throws(()=>checkActualTarget(original,operator,{...actual,...change},files),/exact verified/);
 for(const change of [{instance:null},{brokerGuid:undefined},{databaseId:0}])assert.throws(()=>checkActualTarget(original,operator,{...actual,...change},files),/Complete SQL target identity/);
 assert.throws(()=>checkActualTarget(original,{...operator,ownedSessions:0},actual,files),/pool nonce/);
 assert.throws(()=>checkActualTarget(original,operator,actual,[{...files[0],physical_name:files[0].physical_name.replace('data.mdf','other.mdf')},files[1]]),/exact backed/);
 assert.throws(()=>checkActualTarget(original,{...operator,files:[{...files[0],bytes:16777216},files[1]]},actual,files),/files changed/);
});
