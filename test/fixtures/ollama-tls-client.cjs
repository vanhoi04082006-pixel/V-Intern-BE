/* Child-process TLS probe: fixed loopback DNS; no inference and no credentials. */
require('../../scripts/project-storage.cjs')();require('ts-node/register/transpile-only');
const assert=require('node:assert/strict'),{createOllamaHttp}=require('../../src/ai/transport/ollama-http'),{boundedResponseText}=require('../../src/ai/transport/bounded-http');
const [port,host,expected]=process.argv.slice(2);
if(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535||!['model-fixture','wrong-model-fixture'].includes(host)||!['trusted','hostname-denied'].includes(expected))throw Error('Fixed synthetic TLS fixture required');
(async()=>{
 const origin='https://'+host+':'+port,send=createOllamaHttp(origin,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]),signal=AbortSignal.timeout(3000);
 try{const response=await send(origin+'/api/tags',{signal}),body=await boundedResponseText(response,signal,true);assert.equal(expected,'trusted');assert.equal(response.status,200);assert.deepEqual(JSON.parse(body),{synthetic:true});console.log(JSON.stringify({status:'VERIFIED',scope:'Synthetic trusted CA, hostname and pinned loopback TLS',httpStatus:response.status}));}
 catch(error){if(expected!=='hostname-denied'||error.code!=='ERR_TLS_CERT_ALTNAME_INVALID')throw error;console.log(JSON.stringify({status:'VERIFIED',errorCode:error.code,scope:'Wrong hostname refused despite explicitly trusted CA'}));}
})().catch(error=>{console.error(error.code??'TLS_FIXTURE_ASSERTION_FAILED');process.exitCode=1;});
