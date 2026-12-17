const test=require('node:test'),assert=require('node:assert/strict');
const {dashboardWorkload}=require('./http-dashboard-workload.cjs');
const userId='00000000-0000-4000-8000-000000000001',sessions=()=>[{userId,accessToken:'PRIVATE_DASHBOARD_TOKEN'}],metrics=()=>({userCount:4,instructorCount:1,internCount:2,activeSessions:0,aiRunsToday:0});
test('reads the authenticated principal then compares all dashboard counters with SQL reference values',async()=>{
 const calls=[],workload=dashboardWorkload(sessions(),metrics());assert.equal(workload.name,'dashboard');
 await workload.run({index:0,fetchJson:async(route,init)=>{calls.push({route,init});return {status:200,json:route.endsWith('/me')?{id:userId}:{metrics:metrics(),generatedAt:'2026-12-06T00:00:00Z'}};}});
 assert.deepEqual(calls.map(row=>row.route),['/api/v1/auth/me','/api/v1/dashboard/admin']);assert.ok(calls.every(row=>row.init.headers.Authorization==='Bearer PRIVATE_DASHBOARD_TOKEN'));assert.doesNotMatch(JSON.stringify(workload),/PRIVATE_|00000000/);
});
test('rejects wrong principal, authorization failure and malformed or mismatched dashboard without retry',async()=>{
 for(const initial of [{status:401,json:{}},{status:200,json:{id:'other'}}]){let calls=0;await assert.rejects(dashboardWorkload(sessions(),metrics()).run({index:0,fetchJson:async()=>{calls++;return initial;}}));assert.equal(calls,1);}
 for(const dashboard of [{status:403,json:{}},{status:200,json:{metrics:{...metrics(),userCount:5},generatedAt:'2026-12-06'}},{status:200,json:{metrics:metrics(),generatedAt:'invalid'}}]){let calls=0;await assert.rejects(dashboardWorkload(sessions(),metrics()).run({index:0,fetchJson:async()=>++calls===1?{status:200,json:{id:userId}}:dashboard}));assert.equal(calls,2);}
});
test('validates bounded distinct synthetic sessions and exact safe counter reference before HTTP',async()=>{
 for(const raw of [[],[...sessions(),...sessions()],[{userId:'invalid',accessToken:'token'}]])assert.throws(()=>dashboardWorkload(raw,metrics()));
 for(const expected of [{...metrics(),userCount:-1},{...metrics(),aiRunsToday:1.5},{...metrics(),activeSessions:NaN},{userCount:1},null])assert.throws(()=>dashboardWorkload(sessions(),expected));
 let calls=0;await assert.rejects(dashboardWorkload(sessions(),metrics()).run({index:1,fetchJson:async()=>calls++}));assert.equal(calls,0);
});
test('copies input references and supports concurrent distinct read-only scenarios without retaining response bodies',async()=>{
 const raw=sessions(),expected=metrics();raw.push({userId:'00000000-0000-4000-8000-000000000002',accessToken:'PRIVATE_SECOND'});const workload=dashboardWorkload(raw,expected);raw[0].userId='changed';expected.userCount=999;
 const run=index=>workload.run({index,fetchJson:async(route,init)=>({status:200,json:route.endsWith('/me')?{id:init.headers.Authorization.endsWith('TOKEN')?userId:'00000000-0000-4000-8000-000000000002'}:{metrics:metrics(),generatedAt:'2026-12-06T00:00:00Z',privateBody:'NOT_RETAINED'}})});
 await Promise.all([run(0),run(1)]);assert.doesNotMatch(JSON.stringify(workload),/PRIVATE_|NOT_RETAINED/);
});
