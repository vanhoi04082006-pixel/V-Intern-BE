/* Native HTTP/real admission control-flow fixture, SQL methods stubbed; no DB/model calls. */
require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createOllamaHttp}=require('../src/ai/transport/ollama-http'),{SqlLocalAdmission}=require('../src/ai/execution/sql-local-admission');
const {boundedResponseText}=require('../src/ai/transport/bounded-http'),{AiInvalidResponseError}=require('../src/ai/ai-errors');
const {generateWithSchemaRepair}=require('../src/ai/schema-repair');
function admission(){
 const limits={OLLAMA_GLOBAL_CONCURRENCY:1,OLLAMA_MODEL_CONCURRENCY:1,OLLAMA_FEATURE_CONCURRENCY:1,OLLAMA_QUEUE_LIMIT:10,OLLAMA_ADMISSION_TIMEOUT_MS:1000},finishes=[];
 const service=new SqlLocalAdmission({}, {get:(key,fallback)=>limits[key]??fallback});service.enqueue=async()=>{};service.claim=async()=>true;service.dispatch=async()=>{};service.finish=async(...args)=>{finishes.push(args);};
 return {service,finishes};
}
async function fixture(mode='disconnect'){let calls=0;const server=http.createServer((request,response)=>{calls++;request.resume();request.once('end',()=>{
 if(mode==='encoding'){response.writeHead(200,{'content-type':'application/json','content-encoding':'gzip'});response.write('incomplete synthetic response');}
 else if(['content-type','length','utf8'].includes(mode)){response.writeHead(200,{'content-type':mode==='content-type'?'text/plain':'application/json',...(mode==='length'?{'content-length':String(512*1024+1)}:{})});response.write(mode==='utf8'?Buffer.from([255]):'{');}
 else if(mode==='malformed-complete'){response.writeHead(200,{'content-type':'application/json'});response.end('{"unfinished":');}
 else response.destroy();
 });});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {endpoint:'http://model-fixture:'+server.address().port,calls:()=>calls,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};}
const input={requestId:null,actorId:null,feature:'synthetic-network-policy',model:'fixture:local',priority:0};
test('a real connection-time policy denial sends zero HTTP requests and releases admission capacity',async()=>{
 const f=await fixture(),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'169.254.169.254',family:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();return transport(f.endpoint+'/api/generate',{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal});}),error=>error.code==='AI_ENDPOINT_DENIED');
  assert.equal(f.calls(),0);assert.equal(a.finishes.length,1);assert.equal(a.finishes[0][1],'FAILED');assert.equal(a.finishes[0][2],false,'Proven policy denial before connecting must not retain unknown inference capacity');assert.equal(a.finishes[0][3],'AI_ENDPOINT_DENIED');
 }finally{await f.close();}
});
test('a dropped connection after receiving a real HTTP body keeps outcome unknown and never retries the mutation',async()=>{
 const f=await fixture(),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();return transport(f.endpoint+'/api/generate',{method:'POST',headers:{'content-type':'application/json'},body:'{"synthetic":true}',signal});}));
  assert.equal(f.calls(),1);assert.equal(a.finishes.length,1);assert.equal(a.finishes[0][1],'FAILED');assert.equal(a.finishes[0][2],true,'A disconnected request with unknown provider outcome must retain its capacity hold');
 }finally{await f.close();}
});
for(const address of ['127.0.0.1','::ffff:127.0.0.1'])test('an IPv6-only deployment subnet does not grant IPv4 or mapped reachability: '+address,async()=>{
 const f=await fixture(),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['::/1'],async()=>[{address,family:address.includes(':')?6:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();return transport(f.endpoint+'/api/generate',{method:'POST',body:'{}',signal});}),error=>error.code==='AI_ENDPOINT_DENIED');
  assert.equal(f.calls(),0);assert.equal(a.finishes[0][2],false);
 }finally{await f.close();}
});
test('a failed DNS lookup proves no request was sent without leaking resolver error details',async()=>{
 const f=await fixture(),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>{throw Error('PRIVATE_DNS_CANARY');});
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();return transport(f.endpoint+'/api/generate',{method:'POST',body:'{}',signal});}),error=>error.code==='AI_ENDPOINT_NOT_SENT'&&!error.message.includes('PRIVATE_'));
  assert.equal(f.calls(),0);assert.equal(a.finishes[0][2],false);assert.equal(a.finishes[0][3],'AI_ENDPOINT_NOT_SENT');
 }finally{await f.close();}
});
test('unsupported encoding before response completion retains unknown capacity even after the socket is destroyed',async()=>{
 const f=await fixture('encoding'),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();return transport(f.endpoint+'/api/generate',{method:'POST',body:'{}',signal});}));
  assert.equal(f.calls(),1);assert.equal(a.finishes[0][2],true,'Early headers do not prove inference completed');
 }finally{await f.close();}
});
for(const mode of ['content-type','length','utf8'])test('an early bounded body rejection retains unknown inference capacity: '+mode,async()=>{
 const f=await fixture(mode),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();const response=await transport(f.endpoint+'/api/generate',{method:'POST',body:'{}',signal});return boundedResponseText(response,signal,true);}));
  assert.equal(f.calls(),1);assert.equal(a.finishes[0][2],true,'An interrupted response is not proof that inference completed');
 }finally{await f.close();}
});
test('JSON/schema failure after a completed bounded response releases capacity without inventing a valid result',async()=>{
 const f=await fixture('malformed-complete'),a=admission();try{
  const transport=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);
  await assert.rejects(a.service.run(input,undefined,async(signal,mark)=>{await mark();const response=await transport(f.endpoint+'/api/generate',{method:'POST',body:'{}',signal}),text=await boundedResponseText(response,signal,true);try{return JSON.parse(text);}catch{throw new AiInvalidResponseError('AI_JSON_INVALID');}}),error=>error.code==='AI_INVALID_RESPONSE');
  assert.equal(f.calls(),1);assert.equal(a.finishes[0][1],'FAILED');assert.equal(a.finishes[0][2],false);assert.equal(a.finishes[0][3],'AI_INVALID_RESPONSE');
 }finally{await f.close();}
});
test('schema repair does not create a second AI call after an interrupted HTTP response',async()=>{
 let calls=0;const failure=new AiInvalidResponseError('AI_HTTP_CONTENT_TYPE_INVALID',false),ai={generateStructuredWithRun:async()=>{calls++;if(calls===1)throw failure;return {unexpected:true};}};
 await assert.rejects(generateWithSchemaRepair(ai,{promptVersion:'fixture-v1',request:{systemPrompt:'Synthetic',input:{synthetic:true}}},'Return the declared schema.'),error=>error===failure);assert.equal(calls,1);
});
test('schema repair keeps its one audited retry for malformed output after a complete response',async()=>{
 const seen=[],result={synthetic:true},ai={generateStructuredWithRun:async params=>{seen.push(params);if(seen.length===1)throw new AiInvalidResponseError('AI_JSON_INVALID');return result;}};
 assert.equal(await generateWithSchemaRepair(ai,{promptVersion:'fixture-v1',request:{systemPrompt:'Synthetic',input:{synthetic:true}}},'Return the declared schema.'),result);assert.equal(seen.length,2);assert.equal(seen[1].promptVersion,'fixture-v1-repair1');
});
