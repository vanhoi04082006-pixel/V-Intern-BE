require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),https=require('node:https'),{execFileSync,spawn}=require('node:child_process');
const {createOllamaHttp}=require('../src/ai/transport/ollama-http');
const root=path.resolve(__dirname,'../..'),be=path.resolve(__dirname,'..');let certificates;
function material(){
 if(certificates)return certificates;
 const shell=process.env.VINTERN_TEST_PWSH;if(!shell||!path.isAbsolute(shell)||path.basename(shell).toLowerCase()!=='pwsh.exe'||!fs.existsSync(shell))throw Error('Explicit existing PowerShell7 executable required; no install/download');
 certificates=JSON.parse(execFileSync(shell,['-NoProfile','-File',path.join(be,'test/fixtures/new-ollama-tls-fixture.ps1')],{cwd:be,env:process.env,encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:32768}));
 assert.ok(certificates.cert.includes('BEGIN CERTIFICATE'));assert.ok(certificates.key.includes('BEGIN PRIVATE KEY'));return certificates;
}
async function fixture(){
 const data=material();let calls=0;const server=https.createServer({key:data.key,cert:data.cert},(_request,response)=>{calls++;response.writeHead(200,{'content-type':'application/json'});response.end('{"synthetic":true}');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {port:server.address().port,calls:()=>calls,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
async function childProbe(f,host,expected){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','ollama-public-ca-fixture-')),ca=path.join(directory,'public-test-ca.pem');fs.writeFileSync(ca,material().ca,{flag:'wx'});
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--max-old-space-size=192',path.join(be,'test/fixtures/ollama-tls-client.cjs'),String(f.port),host,expected],{cwd:be,env:{...process.env,NODE_EXTRA_CA_CERTS:ca,NODE_DISABLE_COMPILE_CACHE:'1'},windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',errors='',overflow=false;
  const timer=setTimeout(()=>{child.kill();reject(Error('TLS child fixture timeout'));},7000);
  for(const [stream,append]of [[child.stdout,text=>{output+=text;}],[child.stderr,text=>{errors+=text;}]])stream.on('data',chunk=>{append(chunk.toString());if(output.length+errors.length>8192){overflow=true;child.kill();}});
  child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);if(code!==0||overflow){reject(Error('TLS child fixture failed; no private key is logged'));return;}try{resolve(JSON.parse(output.trim()));}catch{reject(Error('TLS child fixture result invalid'));}});
 });
}
test('refuses an untrusted synthetic TLS issuer before any HTTP request despite allowed DNS', {timeout:15000},async()=>{
 const f=await fixture();try{const endpoint='https://model-fixture:'+f.port,send=createOllamaHttp(endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);await assert.rejects(send(endpoint+'/api/tags',{signal:AbortSignal.timeout(3000)}),error=>['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.code));assert.equal(f.calls(),0);}finally{await f.close();}
});
test('accepts the configured private CA in a fresh native Node process with the original hostname', {timeout:15000},async()=>{
 const f=await fixture();try{const result=await childProbe(f,'model-fixture','trusted');assert.equal(result.status,'VERIFIED');assert.equal(result.httpStatus,200);assert.equal(f.calls(),1);}finally{await f.close();}
});
test('refuses a mismatched hostname even with the configured trusted private CA', {timeout:15000},async()=>{
 const f=await fixture();try{const result=await childProbe(f,'wrong-model-fixture','hostname-denied');assert.equal(result.errorCode,'ERR_TLS_CERT_ALTNAME_INVALID');assert.equal(f.calls(),0);}finally{await f.close();}
});
