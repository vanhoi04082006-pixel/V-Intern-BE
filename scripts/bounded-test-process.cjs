'use strict';
const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {spawn,execFile}=require('node:child_process');
/** Qualification processes only. No shell interpolation, service control, database disposal or arbitrary PID input. */
async function runBoundedTest(options){
 const memory=options.getAvailableRam??os.freemem,interval=options.sampleIntervalMs??1000;
 const minimum=options.minimumAvailableRamBytes??402653184,budget=options.budgetMs??300000;
 const diskMinimum=options.minimumAvailableDiskBytes??null,diskRoot=options.diskRoot??options.cwd;
 const disk=options.getAvailableDisk??(()=>{const state=fs.statfsSync(diskRoot);return state.bavail*state.bsize;});
 if(!Array.isArray(options.args)||options.args.some(arg=>typeof arg!=='string')||!path.isAbsolute(options.cwd)||
  !Number.isSafeInteger(minimum)||minimum<1||!Number.isSafeInteger(interval)||interval<1||interval>10000||
  !Number.isSafeInteger(budget)||budget<1||budget>900000||!path.isAbsolute(diskRoot)||
  diskMinimum!==null&&(!Number.isSafeInteger(diskMinimum)||diskMinimum<1))throw Error('Invalid bounded test process configuration');
 const report={exitCode:null,signal:null,safeStop:null,ownedPid:null,ownedMainProcessClosed:false,ownedProcessTreeClosed:null,
  resourceSamples:0,observedMinimumAvailableRamBytes:null,resourceSource:options.getAvailableRam?'injected-fixture':'host',
  diskSamples:0,observedMinimumAvailableDiskBytes:null,diskMeasurementSource:diskMinimum===null?'not measured':options.getAvailableDisk?'injected-fixture':'host',
  resourceSampling:'Periodic available-host-RAM samples; neither process RSS nor a continuously measured peak'};
 function sample(){
  const value=memory();if(!Number.isSafeInteger(value)||value<0)throw Error('Invalid resource sample');
  report.resourceSamples++;report.observedMinimumAvailableRamBytes=report.observedMinimumAvailableRamBytes===null?value:Math.min(value,report.observedMinimumAvailableRamBytes);
  return value;
 }
 function reserveFailure(){
  if(sample()<minimum)return 'LOW_AVAILABLE_RAM_DURING_SUITE';
  if(diskMinimum!==null){const available=disk();if(!Number.isSafeInteger(available)||available<0)throw Error('Invalid disk sample');
   report.diskSamples++;report.observedMinimumAvailableDiskBytes=report.observedMinimumAvailableDiskBytes===null?available:Math.min(available,report.observedMinimumAvailableDiskBytes);
   if(available<diskMinimum)return 'LOW_AVAILABLE_DISK_DURING_SUITE';}
  return null;
 }
 const initialFailure=reserveFailure();
 if(initialFailure){report.safeStop=initialFailure;report.ownedMainProcessClosed=true;report.ownedProcessTreeClosed=true;return report;}
 const child=spawn(process.execPath,options.args,{cwd:options.cwd,env:options.env??process.env,stdio:options.stdio??'ignore',windowsHide:true,detached:process.platform!=='win32'});
 report.ownedPid=child.pid??null;let stopping,launchError;
 function stop(reason){
  if(stopping||child.exitCode!==null||child.signalCode!==null)return;
  report.safeStop=reason;
  stopping=(async()=>{
   if(process.platform==='win32'){
    if(!process.env.SystemRoot)throw Error('Windows process-tree termination unavailable');
    const code=await new Promise(resolve=>execFile(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000,maxBuffer:65536},error=>resolve(error?1:0)));
    report.ownedProcessTreeClosed=code===0;
    if(code!==0&&child.exitCode===null&&child.signalCode===null)child.kill();
   }else{
    try{process.kill(-child.pid,'SIGKILL');report.ownedProcessTreeClosed=true;}catch(error){if(error.code!=='ESRCH')throw error;}
   }
  })().catch(()=>{report.ownedProcessTreeClosed=false;child.kill();});
 }
 const timer=setTimeout(()=>stop('TEST_BUDGET_EXHAUSTED'),budget);
 const monitor=setInterval(()=>{try{const failure=reserveFailure();if(failure)stop(failure);}catch{stop('RESOURCE_MEASUREMENT_UNAVAILABLE');}},interval);
 const abort=()=>stop('TEST_PROCESS_CANCELLED');
 options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
 try{
  const result=await new Promise(resolve=>{child.once('error',error=>{launchError=error;});child.once('close',(code,signal)=>resolve({code,signal}));});
  report.exitCode=result.code;report.signal=result.signal;report.ownedMainProcessClosed=true;
  if(launchError)report.errorCode='TEST_PROCESS_START_FAILED';
  if(stopping)await stopping;
 }finally{clearTimeout(timer);clearInterval(monitor);options.signal?.removeEventListener('abort',abort);}
 return report;
}
module.exports={runBoundedTest};
