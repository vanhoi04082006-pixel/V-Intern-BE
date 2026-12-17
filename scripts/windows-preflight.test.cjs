const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
require('./project-storage.cjs')();const root=path.resolve(__dirname,'../..'),folder=fs.mkdtempSync(path.join(root,'.runtime','release-preflight-')),runner=path.resolve(__dirname,'../deploy/windows/Test-VInternRelease.ps1');
const envFiles={},services={};
for(const name of ['api','web']){const dir=path.join(folder,name);fs.mkdirSync(dir);const entry=path.join(dir,'server.js');fs.writeFileSync(entry,'/* synthetic entrypoint, never executed */');envFiles[name]=path.join(folder,name+'.env');services[name]={workingDirectory:dir,environmentFile:envFiles[name],executable:process.execPath,arguments:[entry]};}
const api=['NODE_ENV=production','AI_PROVIDER=ollama','AI_LOCAL_ONLY=true','AI_MOCK_ENABLED=false','BIND_HOST=127.0.0.1','LANGSMITH_TRACING=false','LANGCHAIN_TRACING_V2=false','DB_NAME=VInternProduction','DB_ENCRYPT=true','DB_TRUST_SERVER_CERTIFICATE=false','OLLAMA_BASE_URL=http://127.0.0.1:11434','OLLAMA_MODEL=fixture:local','OLLAMA_GLOBAL_CONCURRENCY=1','OLLAMA_MODEL_CONCURRENCY=1','OLLAMA_FEATURE_CONCURRENCY=1','OLLAMA_QUEUE_LIMIT=25','OLLAMA_ADMISSION_TIMEOUT_MS=15000','JWT_SECRET=SYNTHETIC_PREFLIGHT_SECRET'].join('\n');fs.writeFileSync(envFiles.api,api);fs.writeFileSync(envFiles.web,'NODE_ENV=production\nHOSTNAME=127.0.0.1');
const config={schemaVersion:1,backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),services,buildTimeApiBaseUrl:'https://fixture.invalid/api/v1',artifacts:[{path:services.api.arguments[0],sha256:crypto.createHash('sha256').update(fs.readFileSync(services.api.arguments[0])).digest('hex')}]},manifest=path.join(folder,'manifest.json');
function run(c=config){fs.writeFileSync(manifest,JSON.stringify(c));return execFileSync('pwsh',['-NoProfile','-File',runner,'-Manifest',manifest,'-StorageRoot',root,'-RequireArtifacts'],{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576});}
test('preflights a paired synthetic release without launching services or exposing secrets',()=>{const output=run(),r=JSON.parse(output);assert.equal(r.status,'VERIFIED');assert.equal(r.services.length,2);assert.equal(r.hardwareVerified,false);assert.equal(output.includes('SYNTHETIC_PREFLIGHT_SECRET'),false);});
test('rejects altered artifact hashes and a build-time API mismatch',()=>{assert.throws(()=>run({...config,artifacts:[{...config.artifacts[0],sha256:'0'.repeat(64)}]}));assert.throws(()=>run({...config,buildTimeApiBaseUrl:'http://public.invalid/api/v1'}));});
test('rejects mock production, disabled TLS and plaintext bearer',()=>{for(const [from,to]of [['AI_PROVIDER=ollama','AI_PROVIDER=mock'],['DB_ENCRYPT=true','DB_ENCRYPT=false'],['OLLAMA_MODEL=fixture:local','OLLAMA_MODEL=fixture:local\nOLLAMA_BEARER_TOKEN=synthetic']]){fs.writeFileSync(envFiles.api,api.replace(from,to));assert.throws(()=>run());}fs.writeFileSync(envFiles.api,api);});
test('validates opt-in durable alert monitoring identity and exact boolean configuration before production startup',()=>{
 try{for(const extra of ['OPERATIONS_ALERTS_MONITOR_ENABLED=yes','OPERATIONS_ALERTS_MONITOR_ENABLED=TRUE','OPERATIONS_ALERTS_MONITOR_ENABLED=true\nOPERATIONS_ALERTS_SOURCE_ID=UPPER','OPERATIONS_ALERTS_MONITOR_ENABLED=true\nOPERATIONS_ALERTS_SOURCE_ID=../private','OPERATIONS_ALERTS_MONITOR_ENABLED=true']){fs.writeFileSync(envFiles.api,api+'\n'+extra);assert.throws(()=>run());}
  fs.writeFileSync(envFiles.api,api+'\nOPERATIONS_ALERTS_MONITOR_ENABLED=true\nOPERATIONS_ALERTS_SOURCE_ID=windows-api-1');assert.equal(JSON.parse(run()).status,'VERIFIED');
 }finally{fs.writeFileSync(envFiles.api,api);}
});
test('uses the actual released speech validators without contacting endpoints or disclosing tokens',()=>{
 const released=['recruitment/speech/speech-configuration.js','recruitment/speech/speech-provider.js','recruitment/speech/speech-http.js',
  'recruitment/speech/audio-wave.js','ai/transport/ollama-network.js','ai/ai-errors.js'];
 for(const file of released){const from=path.resolve(__dirname,'../dist',file),to=path.join(services.api.workingDirectory,'dist',file);
  assert.ok(fs.existsSync(from),'Build Backend before native release qualification: '+file);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to);
  config.artifacts.push({path:to,sha256:crypto.createHash('sha256').update(fs.readFileSync(to)).digest('hex')});}
 const speech='\nINTERVIEW_MEETING_ENABLED=true\nSPEECH_STT_PROVIDER=whispercpp\nSPEECH_TTS_PROVIDER=piper_http\nSPEECH_STT_BASE_URL=http://127.0.0.1:8178\nSPEECH_TTS_BASE_URL=http://127.0.0.1:8179\nSPEECH_TTS_VOICE=fixture_voice\nSPEECH_STT_AUTH_TOKEN=SYNTHETIC_SPEECH_SECRET';
 try{
  fs.writeFileSync(envFiles.api,api+speech);
  const inheritedNodeOptions=process.env.NODE_OPTIONS;
  let output;
  try{
   process.env.NODE_OPTIONS='--vintern-invalid-inherited-option';
   output=run();
  }finally{
   if(inheritedNodeOptions===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=inheritedNodeOptions;
  }
  const result=JSON.parse(output),detail=result.services.find(row=>row.service==='api').speech;
  assert.equal(detail.status,'configuration_validated');assert.equal(detail.connectivityVerified,false);assert.equal(detail.qualityVerified,false);
  assert.equal(output.includes('SYNTHETIC_SPEECH_SECRET'),false);assert.equal(output.includes('127.0.0.1:8178'),false);
  assert.throws(()=>run({...config,artifacts:[config.artifacts[0]]}),/SPEECH_RELEASE_ARTIFACT_INTEGRITY_REQUIRED/);
  for(const [from,to]of [['http://127.0.0.1:8178','http://10.1.2.3:8178'],['http://127.0.0.1:8178','https://user:secret@fixture.invalid'],
   ['http://127.0.0.1:8178','https://fixture.invalid/private?token=secret'],['fixture_voice','../other-voice']]){
   fs.writeFileSync(envFiles.api,api+speech.replace(from,to));assert.throws(()=>run(),/SPEECH_RELEASE_CONFIG_INVALID/);
  }
 }finally{fs.writeFileSync(envFiles.api,api);}
});
test('rejects invalid meeting/speech configuration before any service or network action',()=>{
 try{
  for(const extra of ['INTERVIEW_MEETING_ENABLED=yes','SPEECH_STT_PROVIDER=cloud','SPEECH_TTS_PROVIDER=mock',
   'SPEECH_UPLOAD_HTTP_SLOTS=0','SPEECH_OUTPUT_HTTP_SLOTS=9','SPEECH_HTTP_TIMEOUT_MS=180001','SPEECH_LOCAL_CONCURRENCY=0']){
   fs.writeFileSync(envFiles.api,api+'\n'+extra);assert.throws(()=>run(),extra);
  }
  fs.writeFileSync(envFiles.api,api+'\nINTERVIEW_MEETING_ENABLED=false\nSPEECH_STT_PROVIDER=disabled\nSPEECH_TTS_PROVIDER=disabled');
  assert.equal(JSON.parse(run()).status,'VERIFIED');
 }finally{fs.writeFileSync(envFiles.api,api);}
});
test('validates signal flags and permits retention after collection is switched off',()=>{
 try{
  for(const extra of ['INTERVIEW_MEETING_SIGNALS_ENABLED=TRUE','INTERVIEW_MEETING_SIGNAL_RETENTION_ENABLED=yes',
   'INTERVIEW_MEETING_ENABLED=false\nINTERVIEW_MEETING_SIGNALS_ENABLED=true']){
   fs.writeFileSync(envFiles.api,api+'\n'+extra);assert.throws(()=>run(),/SPEECH_RELEASE_CONFIG_INVALID/);
  }
  for(const extra of ['INTERVIEW_MEETING_ENABLED=true\nINTERVIEW_MEETING_SIGNALS_ENABLED=true',
   'INTERVIEW_MEETING_ENABLED=false\nINTERVIEW_MEETING_SIGNALS_ENABLED=false\nINTERVIEW_MEETING_SIGNAL_RETENTION_ENABLED=true']){
   fs.writeFileSync(envFiles.api,api+'\n'+extra);assert.equal(JSON.parse(run()).status,'VERIFIED');
  }
 }finally{fs.writeFileSync(envFiles.api,api);}
});
test('requires the released speech implementation when a native speech provider is configured',()=>{
 const missing=path.join(folder,'missing-speech-release');fs.mkdirSync(missing);const entry=path.join(missing,'server.js');fs.writeFileSync(entry,'/* synthetic entry; speech module deliberately absent */');
 try{
  fs.writeFileSync(envFiles.api,api+'\nINTERVIEW_MEETING_ENABLED=true\nSPEECH_STT_PROVIDER=whispercpp\nSPEECH_STT_BASE_URL=http://127.0.0.1:8178');
  assert.throws(()=>run({...config,services:{...services,api:{...services.api,workingDirectory:missing,arguments:[entry]}}}),/SPEECH_RELEASE_MODULE_MISSING/);
 }finally{fs.writeFileSync(envFiles.api,api);}
});
