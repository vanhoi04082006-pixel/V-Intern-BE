require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const {notificationWorkload}=require('./http-notification-workload.cjs');
const session={userId:'00000000-0000-4000-8000-000000000001',notificationId:'00000000-0000-4000-8000-000000000002',accessToken:'PRIVATE_ACCESS_CANARY'};
function fixture(overrides={}){const calls=[];let counts=0;return {calls,fetch:async(route,init)=>{calls.push({route,init});return {status:204};},fetchJson:async(route,init)=>{calls.push({route,init});return route.endsWith('unread-count')?{status:200,json:{count:counts++?0:1}}:{status:200,json:{data:[{id:session.notificationId,userId:session.userId,readAt:null,body:'PRIVATE_BODY_CANARY'}],meta:{page:1,pageSize:1,total:1,totalPages:1}},...overrides};}};}
test('uses four paced HTTP dispatches and verifies owned delivery/readback without retaining payloads',async()=>{
 const workload=notificationWorkload([session]),api=fixture();assert.equal(workload.name,'realtime-notifications');
 assert.equal(await workload.run({index:0,...api}),undefined);assert.equal(api.calls.length,4);
 assert.equal(api.calls[2].route,'/api/v1/notifications/'+session.notificationId+'/read');assert.equal(api.calls[2].init.method,'POST');
 assert.ok(api.calls.every(call=>call.init.headers.Authorization==='Bearer '+session.accessToken));assert.equal(JSON.stringify(workload).includes('PRIVATE_'),false);
});
test('rejects invalid or duplicated scenario identities and refuses scenario reuse',async()=>{
 for(const sessions of [[],[session,session],[{...session,userId:'other'}],[{...session,accessToken:''}]])assert.throws(()=>notificationWorkload(sessions));
 let calls=0;await assert.rejects(notificationWorkload([session]).run({index:1,fetch:async()=>{calls++;},fetchJson:async()=>{calls++;}}));assert.equal(calls,0);
});
test('stops before mutation on missing/wrong-owner notification and never replays an unknown read outcome',async()=>{
 for(const response of [{status:401,json:{}},{status:200,json:{data:[],meta:{total:1}}},{status:200,json:{data:[{id:session.notificationId,userId:'00000000-0000-4000-8000-000000000099',readAt:null}],meta:{total:1}}}]){const api=fixture(response);await assert.rejects(notificationWorkload([session]).run({index:0,...api}));assert.equal(api.calls.length,2);}
 const api=fixture();let mutations=0;await assert.rejects(notificationWorkload([session]).run({index:0,...api,fetch:async()=>{mutations++;throw Error('unknown outcome');}}));assert.equal(mutations,1);assert.equal(api.calls.length,2);
});
