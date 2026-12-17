'use strict';
require('./project-storage.cjs')();
const {randomUUID}=require('node:crypto');
const {runLoad,verifyOwnedFixture,profiles,LEVELS,WORKLOADS}=require('./http-load.cjs');
const MODES=['load','stress','spike','soak','failure-injection','recovery','database-benchmark'];
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
function makeProgramPlan(raw={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['mode','level','windowMs','drainMs','maxScenariosPerPhase','maxHttpRequestsPerPhase','soakDurationMs'].includes(k)))throw Error('Invalid bounded HTTP program plan');
 const mode=raw.mode??'load',level=raw.level??1,windowMs=raw.windowMs??(mode==='soak'?30000:1000),drainMs=raw.drainMs??10000;
 const scenarios=raw.maxScenariosPerPhase??20,http=raw.maxHttpRequestsPerPhase??Math.min(100000,scenarios*4),soak=raw.soakDurationMs??900000;
 if(!MODES.includes(mode)||!LEVELS.includes(level)||!integer(windowMs,50,3500000)||!integer(drainMs,50,60000)||windowMs+drainMs>3600000||!integer(scenarios,1,100000)||!integer(http,1,100000)||!integer(soak,50,3500000))throw Error('Invalid bounded HTTP program plan');
 const steps=[];
 function add(selected,duration=windowMs,expectedHttpStatus=200){steps.push({kind:'run',name:'phase-'+(steps.length+1),profile:{...profiles.find(p=>p.virtualUsers===selected),durationMs:duration},arrivalDurationMs:duration,budgetMs:duration+drainMs,maxScenarios:scenarios,maxHttpRequests:http,expectedHttpStatus});}
 if(mode==='stress')for(const selected of LEVELS.slice(0,LEVELS.indexOf(level)+1))add(selected);
 else if(mode==='spike')for(const selected of [1,level,1,level,1])add(selected);
 else if(mode==='soak'){
  const chunk=Math.min(windowMs,30000);if(Math.ceil(soak/chunk)>128)throw Error('Soak exceeds bounded phase count');
  for(let left=soak;left>0;){let duration=Math.min(chunk,left);if(left-duration>0&&left-duration<50)duration=left;add(level,duration);left-=duration;}
 }else if(mode==='failure-injection'||mode==='recovery'){
  add(1);steps.push({kind:'fault',action:'inject',fault:'ai-unavailable'});add(level,windowMs,503);steps.push({kind:'fault',action:'restore',fault:'ai-unavailable'});add(1);
 }else add(level);
 return {mode,targetLevel:level,steps,productionCapacityAcceptance:'NOT VERIFIED',scope:'Prepared bounded fixture steps. Configured VUs are not online users; completing a short soak fixture is not long-duration production acceptance.'};
}
async function runProgram(options){
 const plan=makeProgramPlan(options.plan),budgetMs=options.budgetMs??30000,timeout=options.requestTimeoutMs??1000,totalLimit=options.maxTotalHttpRequests??100;
 const validWorkloads=value=>Array.isArray(value)&&value.length>0&&value.every(w=>w&&WORKLOADS.includes(w.name)&&typeof w.run==='function'),phaseFactory=typeof options.workloadsForPhase==='function';
 if(!integer(budgetMs,100,3600000)||!integer(timeout,50,30000)||!integer(totalLimit,1,10000000)||options.workloadsForPhase!==undefined&&!phaseFactory||phaseFactory&&options.workloads!==undefined||!phaseFactory&&!validWorkloads(options.workloads))throw Error('Invalid bounded HTTP program execution');
 const report={programId:randomUUID(),mode:plan.mode,workloadMode:phaseFactory?'phase_factory':'static',status:'MOCK VERIFIED',startedAt:new Date().toISOString(),phases:[],controls:[],requests:0,faultState:'not_requested',recoveryObservation:null,productionCapacityAcceptance:'NOT VERIFIED',scope:plan.scope};
 const started=performance.now(),deadline=started+budgetMs,reserve=timeout*3+250;
 let database,origin=options.origin,faultMayBeActive=false,restoreAttempted=false,controlCount=0;
 const remaining=()=>Math.floor(deadline-performance.now());
 const stop=code=>{const error=Error(code);error.safeStop=true;throw error;};
 async function owned(){
  if(remaining()<50)stop('SAFE_STOP_PROGRAM_TIME_BUDGET');controlCount++;
  const checked=await verifyOwnedFixture({origin,nonce:options.nonce,requestTimeoutMs:Math.max(50,Math.min(timeout,remaining()))});origin=checked.origin;
  if(checked.proof.externalIntegrations!=='mock'||database&&database!==checked.proof.database)throw Error('PROGRAM_FIXTURE_BOUNDARY_CHANGED');
  database=checked.proof.database;return checked.proof;
 }
 async function fault(action){
  if(action==='restore')restoreAttempted=true;
  if(remaining()<(action==='inject'?reserve*2:150))stop('SAFE_STOP_FAULT_CONTROL_BUDGET');
  const before=await owned();if(before.faultInjectionSupported!==true||!before.faults?.includes('ai-unavailable'))throw Error('FAULT_INJECTION_NOT_SUPPORTED');
  const intent={commandId:randomUUID(),action,fault:'ai-unavailable'},entry={...intent,status:'UNCONFIRMED'};report.controls.push(entry);
  if(action==='inject')faultMayBeActive=true;
  controlCount++;const response=await fetch(origin+'/_qualification/fault',{method:'POST',headers:{'content-type':'application/json','x-qualification-nonce':options.nonce},body:JSON.stringify(intent),redirect:'error',signal:AbortSignal.timeout(Math.max(50,Math.min(timeout,remaining())))});
  await response.body?.cancel();if(!response.ok)throw Error('FAULT_CONTROL_UNCONFIRMED');
  const after=await owned();if(after.faultActive!==(action==='inject'))throw Error('FAULT_READBACK_MISMATCH');
  entry.status='VERIFIED';faultMayBeActive=action==='inject';report.faultState=faultMayBeActive?'injected':'restored';
 }
 try{
  const proof=await owned(),usesFault=plan.steps.some(s=>s.kind==='fault');
  if(usesFault&&(proof.faultInjectionSupported!==true||!proof.faults?.includes('ai-unavailable')))throw Error('FAULT_INJECTION_NOT_SUPPORTED');
  if(plan.mode==='recovery'&&typeof options.observeRecovery!=='function')throw Error('RECOVERY_OBSERVER_REQUIRED');
  for(let position=0;position<plan.steps.length;position++){
   const step=plan.steps[position];if(step.kind==='fault'){await fault(step.action);continue;}
   const available=totalLimit-report.requests;if(available<1)stop('SAFE_STOP_PROGRAM_HTTP_BUDGET');
   const phaseId=report.programId+':'+position;
   // A synchronous fixture builder selects pre-seeded data. It never retries a phase or mutation.
   const selected=phaseFactory?options.workloadsForPhase({programId:report.programId,phaseId,stepIndex:position,expectedHttpStatus:step.expectedHttpStatus}):options.workloads;
   if(selected&&typeof selected.then==='function'){void Promise.resolve(selected).catch(()=>undefined);throw Error('Synchronous phase workload builder required');}
   if(!validWorkloads(selected))throw Error('Invalid phase workloads');
   const workloads=selected.map(w=>({name:w.name,run:context=>w.run({...context,index:phaseFactory?context.index:position*100000+context.index,programId:report.programId,phaseId,expectedHttpStatus:step.expectedHttpStatus})}));
   const allowed=Math.min(step.budgetMs,remaining()-timeout-(faultMayBeActive?reserve:0));if(allowed<step.arrivalDurationMs+50)stop('SAFE_STOP_PROGRAM_TIME_BUDGET');
   const result=await runLoad({origin,nonce:options.nonce,root:options.root,profile:step.profile,workloads,maxRequests:Math.min(step.maxScenarios,available),maxHttpRequests:Math.min(step.maxHttpRequests,available),arrivalDurationMs:step.arrivalDurationMs,budgetMs:allowed,requestTimeoutMs:Math.min(timeout,allowed),measure:options.measure,...(options.minFreeRamBytes===undefined?{}:{minFreeRamBytes:options.minFreeRamBytes}),...(options.minFreeDiskBytes===undefined?{}:{minFreeDiskBytes:options.minFreeDiskBytes})});
   controlCount+=result.ownershipControlRequests;report.requests+=result.requests;
   const matched=step.expectedHttpStatus===503?result.status==='FAILED'&&result.requests>0&&result.codes[503]===result.requests&&result.scenarioErrors===0&&Object.keys(result.codes).length===1:result.status==='VERIFIED'&&result.requests>0;
   report.phases.push({step,result,expectationMatched:matched});
   if(result.status==='SAFE_STOP'){report.status='SAFE_STOP';report.errorCode=result.safeStop;break;}
   if(!matched){report.status='FAILED';report.errorCode='HTTP_PHASE_EXPECTATION_FAILED';break;}
   if(!result.arrivalWindowCompleted){report.status='NOT VERIFIED';report.errorCode='ARRIVAL_WINDOW_INCOMPLETE';break;}
   if(plan.mode==='database-benchmark'&&!result.sqlAndQueueSamples.some(s=>s.source==='sql-server'&&s.database===database&&Number.isFinite(s.sqlLatencyMs)&&s.sqlLatencyMs>=0)){report.status='NOT VERIFIED';report.errorCode='SQL_MEASUREMENT_UNAVAILABLE';break;}
  }
  if(report.status==='MOCK VERIFIED'&&plan.mode==='recovery'){
   const left=remaining();if(left<50)stop('SAFE_STOP_RECOVERY_OBSERVER_BUDGET');let timer;
   try{
    const observation=await Promise.race([Promise.resolve().then(()=>options.observeRecovery({database,programId:report.programId,signal:AbortSignal.timeout(left)})),new Promise((_,reject)=>{timer=setTimeout(()=>{const error=Error('SAFE_STOP_RECOVERY_OBSERVER_BUDGET');error.safeStop=true;reject(error);},left);})]);
    report.recoveryObservation={consistent:observation?.consistent===true,unknownOutcomeReplayed:observation?.unknownOutcomeReplayed===false?false:null,duplicateMutations:Number.isSafeInteger(observation?.duplicateMutations)?observation.duplicateMutations:null,technicalFailureRejected:observation?.technicalFailureRejected===false?false:null};
    const checked=report.recoveryObservation;if(!checked.consistent||checked.unknownOutcomeReplayed!==false||checked.duplicateMutations!==0||checked.technicalFailureRejected!==false){report.status='FAILED';report.errorCode='DOMAIN_RECOVERY_NOT_CONFIRMED';}
   }finally{clearTimeout(timer);}
  }
 }catch(error){report.status=error.safeStop?'SAFE_STOP':'FAILED';report.errorCode=error.safeStop?error.message:'PROGRAM_STEP_UNCONFIRMED';}
 finally{
  if(faultMayBeActive&&!restoreAttempted)try{await fault('restore');}catch{report.status='FAILED';report.errorCode='FAULT_RESTORATION_UNCONFIRMED';}
  if(faultMayBeActive){report.status='FAILED';report.faultState='UNKNOWN_MANUAL_RESTORE_REQUIRED';}
  report.fixtureDatabase=database??null;report.controlRequests=controlCount;report.elapsedMs=performance.now()-started;report.completedAt=new Date().toISOString();
 }
 return report;
}
module.exports={makeProgramPlan,runProgram,MODES};
if(require.main===module){if(process.argv[2]!=='--profiles')throw Error('Invoke runProgram only from an owned isolated fixture, or inspect --profiles');console.log(JSON.stringify({scope:'Prepared plans only; no HTTP, inference or capacity verification performed',programs:MODES.flatMap(mode=>LEVELS.map(level=>makeProgramPlan({mode,level})))},null,2));}
