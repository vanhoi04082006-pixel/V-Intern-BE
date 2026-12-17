require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const {authenticationWorkload}=require('./http-auth-workload.cjs');
const account={email:'synthetic@fixture.invalid',password:'PRIVATE_PASSWORD_CANARY',userId:'00000000-0000-4000-8000-000000000001'};
test('uses only bounded scenario JSON dispatch for login and authenticated read, never retains credentials in output',async()=>{
 const workload=authenticationWorkload([account]),calls=[];
 const result=await workload.run({index:0,fetchJson:async(route,init)=>{calls.push({route,init});return {status:200,json:route.endsWith('/login')?{accessToken:'PRIVATE_ACCESS_CANARY',user:{id:account.userId}}:{id:account.userId}};}});
 assert.equal(workload.name,'registration-authentication');assert.equal(result,undefined);assert.deepEqual(calls.map(c=>c.route),['/api/v1/auth/login','/api/v1/auth/me']);assert.equal(calls[1].init.headers.Authorization,'Bearer PRIVATE_ACCESS_CANARY');assert.equal(JSON.stringify(workload).includes('PRIVATE_'),false);
});
test('refuses missing/mismatched accounts, malformed tokens or failed HTTP without retrying login',async()=>{
 for(const response of [{status:401,json:{}},{status:200,json:{accessToken:'',user:{id:account.userId}}},{status:200,json:{accessToken:'token',user:{id:'other'}}}]){let calls=0;await assert.rejects(authenticationWorkload([account]).run({index:0,fetchJson:async()=>{calls++;return response;}}));assert.equal(calls,1);}
 let calls=0;await assert.rejects(authenticationWorkload([account]).run({index:1,fetchJson:async()=>{calls++;}}));assert.equal(calls,0);
 assert.throws(()=>authenticationWorkload([]));assert.throws(()=>authenticationWorkload([{...account,email:'real@example.com'}]));
});
