require('./project-storage.cjs')();
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),{spawn}=require('node:child_process');
let server,origin,mode='healthy',outsideHits=0;
before(async()=>{server=http.createServer((req,res)=>{
 if(req.url==='/outside'){outsideHits++;res.end('PRIVATE_REDIRECT_CANARY');return;}
 if(req.url==='/login'){res.end('<html>PRIVATE_WEB_BODY_CANARY</html>');return;}
 if(mode==='redirect'){res.writeHead(302,{location:origin+'/outside'});res.end();return;}
 if(mode==='offline'){res.writeHead(503);res.end('PRIVATE_HTTP_ERROR_CANARY');return;}
 if(mode==='oversize'){res.end('PRIVATE_LARGE_CANARY'.repeat(10000));return;}
 const body={status:'ok',checks:{backend:'ok',database:'ok',aiProvider:'ollama',aiSimulation:false},private:'PRIVATE_HEALTH_BODY_CANARY'};
 if(mode==='mock')Object.assign(body.checks,{aiProvider:'mock',aiSimulation:true});
 if(mode==='stringBoolean')body.checks.aiSimulation='false';
 res.setHeader('content-type','application/json');res.end(JSON.stringify(body));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;});
after(async()=>{await new Promise(resolve=>server.close(resolve));});
test('requires a JSON boolean for the production simulation flag',async()=>{
 mode='stringBoolean';const result=await run();assert.equal(result.code,1);
 assert.equal(JSON.parse(result.stdout).attempts[0].apiErrorCode,'HEALTH_API_CONTRACT_FAILED');
});
async function run(api=origin+'/api/v1/health'){return new Promise((resolve,reject)=>{const child=spawn('pwsh',['-NoProfile','-File',path.resolve(__dirname,'../deploy/windows/Test-VInternHealth.ps1'),'-ApiUrl',api,'-WebUrl',origin+'/login','-Attempts','1','-RetryDelaySeconds','0','-TimeoutSeconds','2','-BudgetSeconds','5'],{windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',data=>{stdout+=data;if(stdout.length>65536)child.kill();});child.stderr.on('data',data=>{stderr+=data;if(stderr.length>65536)child.kill();});child.once('error',reject);child.once('exit',code=>resolve({code,stdout,stderr}));});}
test('validates bounded loopback readiness without leaking response bodies or claiming model/hardware acceptance',async()=>{mode='healthy';const result=await run(),report=JSON.parse(result.stdout);assert.equal(result.code,0);assert.equal(report.status,'VERIFIED');assert.equal(report.ollamaRuntimeVerified,false);assert.equal(report.httpsEdgeVerified,false);assert.ok(!result.stdout.includes('PRIVATE_'));});
test('rejects mock production, unavailable SQL/API, oversized responses and redirects without following them',async()=>{for(const value of ['mock','offline','oversize','redirect']){mode=value;const result=await run();assert.equal(result.code,1);assert.equal(JSON.parse(result.stdout).status,'FAILED');assert.ok(!result.stdout.includes('PRIVATE_'));}assert.equal(outsideHits,0);});
test('refuses public destinations and embedded credentials before making any request',async()=>{for(const url of ['http://public.invalid/api/v1/health','http://user:secret@127.0.0.1/api/v1/health']){const result=await run(url);assert.notEqual(result.code,0);assert.ok(!result.stdout.includes('secret'));}});
