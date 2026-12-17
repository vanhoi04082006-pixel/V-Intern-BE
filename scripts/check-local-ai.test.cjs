const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),{execFile}=require('node:child_process'),{promisify}=require('node:util'),fs=require('node:fs'),path=require('node:path');
require('./project-storage.cjs')();
const root=path.resolve(__dirname,'../..'),run=promisify(execFile),token='synthetic-operator-fixture';
async function fixture(runtime){
 let probes=0;const paths=[];
 const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');if(req.headers.authorization!=='Bearer '+token){res.writeHead(401).end('{}');return;}if(req.url.endsWith('/health'))res.end(JSON.stringify({checks:{aiProvider:'ollama'}}));else if(req.url.endsWith('/local/test')){probes++;res.end('{"ok":true,"simulated":true}');}else res.end(JSON.stringify({runtime}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {url:'http://127.0.0.1:'+server.address().port+'/api/v1',probes:()=>probes,paths,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
async function check(f,args=[]){
 const output=path.join(root,'.runtime','cv-monitor-20261204','connectivity-fixture-'+Date.now()+'.json');
 let result;try{result=await run(process.execPath,[path.join(__dirname,'check-local-ai.cjs'),...args],{env:{...process.env,PROJECT_STORAGE_ROOT:root,VINTERN_API_BASE_URL:f.url,VINTERN_OPERATOR_TOKEN:token,VINTERN_CHECK_OUTPUT:output},windowsHide:true});}catch(error){result=error;}
 assert.equal(String(result.stdout).includes(token),false);return {result,report:JSON.parse(fs.readFileSync(output,'utf8'))};
}
test('read-only online metadata never dispatches inference or claims semantic/capacity qualification',async()=>{
 const f=await fixture('online');try{const {report}=await check(f);assert.equal(report.status,'VERIFIED');assert.equal(report.inferenceVerified,false);assert.equal(report.metadataVerified,true);assert.equal(f.probes(),0);assert.match(report.scope,/no inference or capacity/);}finally{await f.close();}
});
test('offline metadata is NOT VERIFIED, never READY FOR PRODUCTION VALIDATION',async()=>{
 const f=await fixture('offline');try{const {report}=await check(f);assert.equal(report.status,'NOT VERIFIED');assert.equal(report.metadataVerified,false);assert.equal(f.probes(),0);}finally{await f.close();}
});
test('an explicit probe still refuses an offline endpoint before sending any inference request',async()=>{
 const f=await fixture('offline');try{const {report}=await check(f,['--inference']);assert.equal(report.status,'FAILED');assert.equal(f.probes(),0);assert.match(report.error,/No qualified connection/);}finally{await f.close();}
});
