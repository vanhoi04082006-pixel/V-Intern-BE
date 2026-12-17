/* Reusable bounded HTTP workload engine. Never retries business mutations. No AI or external integrations. */
const fs=require('node:fs'),os=require('node:os'),{setTimeout:delay}=require('node:timers/promises');
const WORKLOADS=['registration-authentication','dashboard','cv-upload','cv-verification-processing','ai-interview','task-assignment','submission','code-review-grading','realtime-notifications','mixed'];
const LEVELS=[1,20,100,500,1000,5000,10000];
const profiles=LEVELS.map(virtualUsers=>({virtualUsers,maxInFlightHttpRequests:Math.min(virtualUsers,64),targetRps:Math.max(1,virtualUsers/5),durationMs:60000,concurrentInference:'Configured independently in SQL admission; never derived from user count',activeHttpConnections:null,connectionMeasurement:'Unknown; requires socket instrumentation, not fetch counts'}));
function endpoint(value){const url=new URL(value);if(!['127.0.0.1','[::1]'].includes(url.hostname)||url.protocol!=='http:'||url.pathname!=='/'||url.search||url.hash||url.username||url.password)throw Error('A loopback-only fixture origin is required');return url.origin;}
const percentile=(samples,p)=>samples.length?samples[Math.max(0,Math.ceil(samples.length*p)-1)]:null;
const cpuTimes=()=>os.cpus().reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((n,t)=>n+t,0)}),{idle:0,total:0});
const metricNumbers=['sqlLatencyMs','sqlPoolActive','sqlPoolIdle','sqlPoolPending','queued','oldestAgeMs','queueWaitingMs','jobCompletionMs','jobsCompleted','jobsFailed','activeRequests','httpActiveConnections','apiRps','apiLatencyMs','errorRate','cpuPercent','ramFreeBytes','diskFreeBytes','networkRxBytes','networkTxBytes','gpuPercent','vramUsedBytes'];
function metricMetadata(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('LOAD_METRIC_SCHEMA_INVALID');const output={};
 for(const key of metricNumbers)if(Object.hasOwn(raw,key)){const value=raw[key];if(value!==null&&(!Number.isFinite(value)||value<0))throw Error('LOAD_METRIC_SCHEMA_INVALID');output[key]=value;}
 for(const key of ['source','database','queryId'])if(Object.hasOwn(raw,key)){const value=raw[key];if(typeof value!=='string'||!/^[-A-Za-z0-9._:]{1,128}$/.test(value))throw Error('LOAD_METRIC_SCHEMA_INVALID');output[key]=value;}
 return output;
}
async function verifyOwnedFixture({origin,nonce,requestTimeoutMs=5000}){
 origin=endpoint(origin);
 if(typeof nonce!=='string'||!/^[A-Za-z0-9_-]{32,128}$/.test(nonce)||!Number.isSafeInteger(requestTimeoutMs)||requestTimeoutMs<50||requestTimeoutMs>30000)throw Error('Invalid owned HTTP fixture proof request');
 const response=await fetch(origin+'/_qualification/ownership',{headers:{'x-qualification-nonce':nonce},redirect:'error',signal:AbortSignal.timeout(requestTimeoutMs)});
 if(!response.ok){await response.body?.cancel();throw Error('Server is not an owned qualification fixture');}
 const reader=response.body?.getReader(),chunks=[];let bytes=0,proof;
 try{if(reader)for(;;){const item=await reader.read();if(item.done)break;bytes+=item.value.byteLength;if(bytes>8192)throw Error('HTTP ownership response exceeds its metadata limit');chunks.push(Buffer.from(item.value));}}
 finally{await reader?.cancel().catch(()=>undefined);reader?.releaseLock();}
 try{proof=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));}catch{throw Error('Invalid qualification ownership response');}
 if(!proof||typeof proof!=='object'||Array.isArray(proof)||proof.nonce!==nonce||proof.syntheticOnly!==true||proof.provider!=='mock'||!/^VIntern_E2E_CI_\d+_\d+$/.test(proof.database??''))throw Error('Qualification ownership/isolated database proof failed');
 if(proof.externalIntegrations!=='mock')throw Error('External integrations must be explicitly mock in the owned fixture proof');
 return {origin,proof};
}
async function runLoad({origin,nonce,root,profile,workloads,maxRequests=20,maxHttpRequests=maxRequests,arrivalDurationMs=null,budgetMs=30000,minFreeRamBytes=536870912,minFreeDiskBytes=1073741824,requestTimeoutMs=5000,maxTelemetrySamples=128,measure}){
 origin=endpoint(origin);
 const requestLimit=profile.maxInFlightHttpRequests??profile.maxActiveHttpConnections;
 if(!Number.isSafeInteger(maxHttpRequests)||maxHttpRequests<1||maxHttpRequests>100000)throw Error('Invalid bounded HTTP request budget');
 if(arrivalDurationMs!==null&&(!Number.isSafeInteger(arrivalDurationMs)||arrivalDurationMs<50||arrivalDurationMs>budgetMs-50))throw Error('Arrival duration must leave a bounded drain window before the hard budget');
 if(!Number.isSafeInteger(maxTelemetrySamples)||maxTelemetrySamples<1||maxTelemetrySamples>512)throw Error('Invalid bounded telemetry profile');
 if(typeof nonce!=='string'||nonce.length<32||!LEVELS.includes(profile.virtualUsers)||!Number.isSafeInteger(requestLimit)||requestLimit<1||requestLimit>64||!Number.isFinite(profile.targetRps)||profile.targetRps<=0||profile.targetRps>2000||!Number.isSafeInteger(maxRequests)||maxRequests<1||maxRequests>100000||!Number.isSafeInteger(budgetMs)||budgetMs<100||budgetMs>3600000||!Number.isSafeInteger(minFreeRamBytes)||minFreeRamBytes<536870912||!Number.isSafeInteger(minFreeDiskBytes)||minFreeDiskBytes<1073741824||!Number.isSafeInteger(requestTimeoutMs)||requestTimeoutMs<50||requestTimeoutMs>30000||!Array.isArray(workloads)||!workloads.length||workloads.some(w=>!WORKLOADS.includes(w.name)||typeof w.run!=='function'))throw Error('Invalid bounded qualification profile');
 await verifyOwnedFixture({origin,nonce,requestTimeoutMs});
 const started=performance.now(),latencies=[],codes={},host=[],samples=[],controller=new AbortController(),pending=new Set();let claimed=0,errors=0,scenarioErrors=0,active=0,peakActive=0,nextAt=started,safeStop=null;
 let scenarioStarts=0,completedScenarios=0,reservedHttp=0,scheduledHttp=0,peakScheduledHttp=0,pacing=Promise.resolve();
 let hostSamples=0,metricSamples=0,observedMinimumFreeRamBytes=null,observedMaximumRunnerRssBytes=null;
 const retain=(stream,value)=>{if(stream.length===maxTelemetrySamples)stream.shift();stream.push(value);};
 let arrivalWindowReached=false,scenarioBudgetExhaustedBeforeWindow=false;
 const deadline=setTimeout(()=>{safeStop??='SAFE_STOP_TIME_BUDGET';controller.abort();},budgetMs);
 const guard=()=>{const disk=fs.statfsSync(root);if(os.freemem()<minFreeRamBytes)throw Error('SAFE_STOP_FREE_RAM');if(disk.bavail*disk.bsize<minFreeDiskBytes)throw Error('SAFE_STOP_DISK');if(performance.now()-started>=budgetMs)throw Error('SAFE_STOP_TIME_BUDGET');};
 const boundedFetch=async(route,init={},mode='discard')=>{
  if(typeof route!=='string'||!route.startsWith('/')||route.startsWith('//'))throw Error('Fixture route must be relative');
  if(mode==='candidate-session'&&(route!=='/api/v1/applications/verify'||String(init.method??'GET').toUpperCase()!=='POST'))throw Error('LOAD_CANDIDATE_SESSION_ROUTE');
  const jsonMode=mode==='json'||mode==='candidate-session';
  const url=new URL(route,origin);if(url.origin!==origin)throw Error('Cross-origin workload forbidden');
  guard();controller.signal.throwIfAborted();if(scheduledHttp>=requestLimit)throw Error('LOAD_CONCURRENCY_LIMIT');
  if(reservedHttp>=maxHttpRequests){safeStop='SAFE_STOP_HTTP_REQUEST_BUDGET';controller.abort(Error(safeStop));throw Error(safeStop);}
  reservedHttp++;scheduledHttp++;peakScheduledHttp=Math.max(peakScheduledHttp,scheduledHttp);let began=null;
  try{
   const turn=pacing.then(async()=>{while(performance.now()<nextAt){guard();await delay(Math.min(100,nextAt-performance.now()),undefined,{signal:controller.signal});}guard();controller.signal.throwIfAborted();nextAt=performance.now()+1000/profile.targetRps;});
   pacing=turn.catch(()=>undefined);await turn;guard();controller.signal.throwIfAborted();
   began=performance.now();active++;peakActive=Math.max(peakActive,active);
   const response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(requestTimeoutMs),...(init.signal?[init.signal]:[])])});
   const reader=response.body?.getReader(),chunks=[];let size=0,json;
   try{
    if(jsonMode&&!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw Error('LOAD_JSON_CONTENT_TYPE');
    if(reader)for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>(jsonMode?65536:524288))throw Error('LOAD_RESPONSE_LIMIT');if(jsonMode)chunks.push(Buffer.from(part.value));}
    if(jsonMode){try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));}catch{throw Error('LOAD_JSON_INVALID');}}
   }finally{await reader?.cancel().catch(()=>undefined);reader?.releaseLock();}
   const candidateCookie=mode==='candidate-session'&&response.status===201&&json?.verified===true?require('./http-candidate-session.cjs').candidateSessionCookie(response.headers):null;
   codes[response.status]=(codes[response.status]??0)+1;if(response.status>=400)errors++;
   return {status:response.status,bytes:size,...(jsonMode?{json}:{}),...(mode==='candidate-session'?{candidateCookie}:{})};
  }catch(error){if(began!==null){errors++;codes.NETWORK=(codes.NETWORK??0)+1;}throw error;}
  finally{scheduledHttp--;if(began!==null){active--;latencies.push(performance.now()-began);}}
 };
 const trackedFetch=(...args)=>{const promise=boundedFetch(...args);pending.add(promise);void promise.finally(()=>pending.delete(promise)).catch(()=>undefined);return promise;};
 async function boundedMeasure(){
  controller.signal.throwIfAborted();let onAbort;
  try{return await Promise.race([Promise.resolve().then(()=>measure({signal:controller.signal})),new Promise((_,reject)=>{onAbort=()=>reject(Error('SAFE_STOP_TIME_BUDGET'));controller.signal.addEventListener('abort',onAbort,{once:true});})]);}
  finally{if(onAbort)controller.signal.removeEventListener('abort',onAbort);}
 }
 const cpuBefore=process.cpuUsage(),hostCpuBefore=cpuTimes();
 try{await Promise.all(Array.from({length:Math.min(profile.virtualUsers,requestLimit,maxRequests)},async()=>{
  while(!safeStop){
   if(arrivalDurationMs!==null&&performance.now()-started>=arrivalDurationMs){arrivalWindowReached=true;return;}
   const index=claimed++;if(index>=maxRequests){if(arrivalDurationMs!==null)scenarioBudgetExhaustedBeforeWindow=true;return;}
   try{
    guard();scenarioStarts++;await workloads[index%workloads.length].run({fetch:trackedFetch,fetchJson:(route,init)=>trackedFetch(route,init,'json'),fetchCandidateSession:(route,init)=>trackedFetch(route,init,'candidate-session'),index});completedScenarios++;
    const freeRamBytes=os.freemem(),runnerRssBytes=process.memoryUsage().rss;hostSamples++;
    observedMinimumFreeRamBytes=Math.min(observedMinimumFreeRamBytes??Infinity,freeRamBytes);observedMaximumRunnerRssBytes=Math.max(observedMaximumRunnerRssBytes??0,runnerRssBytes);
    retain(host,{atMs:performance.now()-started,freeRamBytes,runnerRssBytes});
    if(measure&&index%10===0){const metadata=metricMetadata(await boundedMeasure());metricSamples++;retain(samples,metadata);}
   }catch(error){if(String(error.message).startsWith('SAFE_STOP')){safeStop=error.message;controller.abort();return;}scenarioErrors++;/* Preserve failed samples; never replay unknown mutations. */}
  }
 }));await Promise.allSettled([...pending]);}finally{clearTimeout(deadline);}
 latencies.sort((a,b)=>a-b);const elapsedMs=performance.now()-started,cpu=process.cpuUsage(cpuBefore),hostCpuAfter=cpuTimes(),cpuTotal=hostCpuAfter.total-hostCpuBefore.total;
 const retention={limitPerStream:maxTelemetrySamples,hostSamples,retainedHostSamples:host.length,droppedHostSamples:hostSamples-host.length,metricSamples,retainedMetricSamples:samples.length,droppedMetricSamples:metricSamples-samples.length,policy:'Most recent bounded samples; HTTP percentiles include every attempted request'};
 const accounting={scenarioStarts,completedScenarios,scenarioBudget:maxRequests,httpRequestBudget:maxHttpRequests,arrivalDurationMs,arrivalWindowCompleted:arrivalDurationMs===null?null:arrivalWindowReached&&!scenarioBudgetExhaustedBeforeWindow&&!safeStop,scenarioBudgetExhaustedBeforeWindow,peakScheduledHttpRequests:peakScheduledHttp,configuredVirtualUsers:profile.virtualUsers,virtualWorkersCreated:Math.min(profile.virtualUsers,requestLimit,maxRequests),pacingMeaning:'Target RPS schedules each HTTP dispatch, including calls inside one scenario; latency excludes client pacing wait. Scenario completion is not durable business-job completion.',virtualUserMeaning:'Configured VUs and bounded created workers are distinct; neither is a measured online-user count.',ownershipControlRequests:1};
 return {...accounting,telemetryRetention:retention,observedMinimumFreeRamBytes,observedMaximumRunnerRssBytes,status:safeStop?'SAFE_STOP':errors||scenarioErrors?'FAILED':'VERIFIED',safeStop,scope:'Owned loopback HTTP fixture only; virtual users, in-flight requests, TCP connections, SQL queued jobs and inference capacity are separate quantities',virtualUsers:profile.virtualUsers,targetRps:profile.targetRps,peakActiveHttpRequests:peakActive,activeHttpConnections:null,connectionMeasurement:'Unknown; fetch concurrency is not measured TCP socket count',requests:latencies.length,errors,scenarioErrors,errorRate:latencies.length?errors/latencies.length:null,elapsedMs,throughputRps:latencies.length/(elapsedMs/1000),p50Ms:percentile(latencies,.5),p95Ms:percentile(latencies,.95),p99Ms:percentile(latencies,.99),codes,host,hostCpuPercent:cpuTotal>0?100*(1-(hostCpuAfter.idle-hostCpuBefore.idle)/cpuTotal):null,runnerCpuMs:(cpu.user+cpu.system)/1000,sqlAndQueueSamples:samples,jobCompletionMs:null,jobCompletionMeaning:'Unknown unless a domain completion observer is supplied; HTTP completion is not business completion'};
}
module.exports={runLoad,profiles,WORKLOADS,LEVELS,verifyOwnedFixture};
if(require.main===module){if(process.argv[2]!=='--profiles')throw Error('Invoke runLoad from an owned isolated qualification fixture; use --profiles to inspect all prepared levels');console.log(JSON.stringify({workloads:WORKLOADS,profiles,modes:{load:'steady profile',stress:'increase one profile at a time; stop on guard/error',spike:'alternate baseline/peak profiles',soak:'bounded budget up to 1h; retain periodic resource samples',failureInjection:'fixture-only failure hook; never production',recovery:'fixture restoration followed by the same observed domain status checks',databaseBenchmark:'measure callback must report actual SQL latency'}},null,2));}
