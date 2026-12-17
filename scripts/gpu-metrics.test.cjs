require('./project-storage.cjs')();
require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {GpuMetricsReader,parseGpuSample,runNvidiaSmi}=require('../src/common/gpu-metrics');
const executable=path.resolve('synthetic-tools/nvidia-smi.exe');
test('GPU sampling is opt-in and independent of the AI provider',async()=>{
 let calls=0;const reader=new GpuMetricsReader(async()=>{calls++;return '0, 25, 128, 1024';});
 assert.equal((await reader.sample()).status,'not_configured');
 assert.equal(calls,0);
 const result=await reader.sample('nvidia-smi',executable);
 assert.equal(calls,1);assert.equal(result.status,'available');assert.equal(result.gpuPercent,25);
 assert.equal(result.vramUsedBytes,128*1048576);assert.equal(result.vramTotalBytes,1024*1048576);
 assert.ok(!Number.isNaN(Date.parse(result.sampledAt)));
});
test('multi-GPU aggregate has explicit arithmetic mean and summed framebuffer bytes',()=>{
 const result=parseGpuSample('0, 20, 1024, 8192\r\n1, 80, 2048, 16384\r\n');
 assert.equal(result.gpuPercent,50);assert.equal(result.vramUsedBytes,3072*1048576);
 assert.equal(result.vramTotalBytes,24576*1048576);assert.equal(result.devices.length,2);
});
test('unsupported individual readings stay null rather than fabricated zero',()=>{
 const result=parseGpuSample('0, N/A, [Not Supported], 4096\n1, 0, 0, 4096');
 assert.equal(result.gpuPercent,null);assert.equal(result.vramUsedBytes,null);
 assert.equal(result.vramTotalBytes,8192*1048576);assert.equal(result.devices[0].gpuPercent,null);
 assert.equal(result.devices[1].gpuPercent,0);
});
test('rejects malformed, oversized, duplicate, non-finite and impossible readings',()=>{
 for(const raw of ['', '0, 101, 1, 2','0, -1, 1, 2','0, NaN, 1, 2','0, 1, 3, 2',
  '0, 1, 1, 2\n0, 2, 1, 2','0, 1, 1, 2, extra','0, 1, 1e100, 2','0, 1, 1.5, 2',
  'x'.repeat(16385),Array.from({length:17},(_,i)=>`${i}, 1, 1, 2`).join('\n')])assert.throws(()=>parseGpuSample(raw));
});
test('configuration is exact and never accepted as shell command text',async()=>{
 let calls=0;const reader=new GpuMetricsReader(async()=>{calls++;return '';});
 for(const [provider,file] of [['other',executable],['nvidia-smi','nvidia-smi.exe'],['nvidia-smi',path.resolve('cmd.exe')],['nvidia-smi',executable+' && echo secret']]){
  const result=await reader.sample(provider,file);assert.equal(result.errorCode,'INVALID_CONFIGURATION');
  assert.equal(result.gpuPercent,null);
 }assert.equal(calls,0);
});
test('concurrent polling is coalesced, cached, and refreshes after TTL',async()=>{
 let calls=0,now=100,release;const reader=new GpuMetricsReader(()=>{calls++;return new Promise(resolve=>{release=resolve;});},()=>now);
 const a=reader.sample('nvidia-smi',executable),b=reader.sample('nvidia-smi',executable);
 assert.equal(calls,1);release('0, 2, 1, 8');const [first,second]=await Promise.all([a,b]);
 assert.deepEqual(first,second);await reader.sample('nvidia-smi',executable);assert.equal(calls,1);
 now+=5001;const c=reader.sample('nvidia-smi',executable);assert.equal(calls,2);release('0, 3, 1, 8');assert.equal((await c).gpuPercent,3);
});
test('failed source is bounded, cached and sanitized, then recovers without stale success',async()=>{
 let calls=0,now=0;const reader=new GpuMetricsReader(async()=>{calls++;if(calls!==2)throw Error('private path / token / stderr');return '0, 4, 2, 8';},()=>now);
 const failed=await reader.sample('nvidia-smi',executable);assert.equal(failed.status,'unavailable');assert.equal(failed.errorCode,'SOURCE_UNAVAILABLE');
 assert.equal(JSON.stringify(failed).includes('private'),false);await reader.sample('nvidia-smi',executable);assert.equal(calls,1);
 now+=5001;assert.equal((await reader.sample('nvidia-smi',executable)).gpuPercent,4);
 now+=5001;const unavailable=await reader.sample('nvidia-smi',executable);assert.equal(unavailable.gpuPercent,null);assert.equal(unavailable.sampledAt,null);
});
test('an in-flight read stays coalesced even if the cache TTL elapses',async()=>{
 let calls=0,now=0,release;const reader=new GpuMetricsReader(()=>{calls++;return new Promise(resolve=>{release=resolve;});},()=>now);
 const first=reader.sample('nvidia-smi',executable);now=6000;const second=reader.sample('nvidia-smi',executable);
 assert.equal(calls,1);release('0, 0, 0, 8');assert.deepEqual(await first,await second);
});
test('malformed source output is unavailable with a stable non-sensitive error code',async()=>{
 const reader=new GpuMetricsReader(async()=>'<private error>');
 const result=await reader.sample('nvidia-smi',executable);assert.equal(result.errorCode,'INVALID_SAMPLE');assert.equal(result.vramUsedBytes,null);
});
test('a stalled child returns a deadline but holds the process slot until callback confirms close',async()=>{
 const childProcess=require('node:child_process'),original=childProcess.execFile;let calls=0,close;
 childProcess.execFile=(file,args,options,callback)=>{calls++;close=callback;
  assert.equal(file,executable);assert.equal(options.shell,false);assert.equal(options.windowsHide,true);assert.equal(options.timeout,1000);assert.equal(options.maxBuffer,16384);
  assert.deepEqual(args,['--query-gpu=index,utilization.gpu,memory.used,memory.total','--format=csv,noheader,nounits']);return {};
 };
 try{
  let timer;const outcome=await Promise.race([runNvidiaSmi(executable).then(()=>'UNEXPECTED_SUCCESS',e=>e.message),new Promise(resolve=>{timer=setTimeout(()=>resolve('NO_DEADLINE'),1800);})]);clearTimeout(timer);
  assert.equal(outcome,'GPU_SOURCE_DEADLINE');
  await assert.rejects(runNvidiaSmi(executable),/GPU_SOURCE_BUSY/);assert.equal(calls,1);
  close(null,'0, 1, 1, 8','');
  const recovered=runNvidiaSmi(executable);assert.equal(calls,2);close(null,'0, 2, 1, 8','');assert.equal(await recovered,'0, 2, 1, 8');
 }finally{if(close)close(Error('fixture cleanup'),'','');childProcess.execFile=original;}
});
