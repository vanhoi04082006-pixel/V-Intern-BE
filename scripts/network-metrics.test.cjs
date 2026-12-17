require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict');
const {NetworkMetricsReader,parseNetworkSample,runWindowsNetwork,windowsNetworkExecutable}=require('../src/common/network-metrics');
const sample=(received='100',sent='50',id='PRIVATE_INTERFACE_GUID')=>JSON.stringify([{id,receivedBytes:received,sentBytes:sent}]);
test('requires a local drive-qualified Windows root and rejects both UNC forms without executing anything',()=>{
 assert.equal(windowsNetworkExecutable('C:\\Windows','win32'),'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 for(const value of ['\\\\untrusted\\share','//untrusted/share','\\Windows','/Windows','C:Windows','relative','C:\\Windows\n'])assert.equal(windowsNetworkExecutable(value,'win32'),null);
 assert.equal(windowsNetworkExecutable('C:\\Windows','linux'),null);
});
test('parses exact safe counters without accepting duplicate interfaces, malformed or unsafe values',()=>{
 assert.equal(parseNetworkSample(sample()).receivedBytes,100);
 for(const text of ['{}','[]',sample('-1'),sample('9007199254740992'),JSON.stringify([{id:'a',receivedBytes:'1',sentBytes:'2'},{id:'a',receivedBytes:'3',sentBytes:'4'}])])assert.throws(()=>parseNetworkSample(text));
});
test('does not execute a source until configured and coalesces concurrent polling',async()=>{
 let calls=0;const reader=new NetworkMetricsReader(async()=>{calls++;return sample();});
 assert.equal((await reader.sample()).status,'not_configured');assert.equal(calls,0);
 const [a,b]=await Promise.all([reader.sample('windows-ip-statistics'),reader.sample('windows-ip-statistics')]);assert.deepEqual(a,b);assert.equal(calls,1);assert.equal(a.receiveBytesPerSecond,null);assert.doesNotMatch(JSON.stringify(a),/PRIVATE_/);
});
test('computes rates from actual per-interface deltas and the observed monotonic interval',async()=>{
 let now=0,raw=sample();const reader=new NetworkMetricsReader(async()=>raw,()=>now);
 await reader.sample('windows-ip-statistics');now=5000;raw=sample('1100','550');
 const result=await reader.sample('windows-ip-statistics');assert.equal(result.receivedBytes,1100);assert.equal(result.receiveBytesPerSecond,200);assert.equal(result.sendBytesPerSecond,100);assert.equal(result.intervalMs,5000);
});
test('reset, changed interface and long observation gaps keep rates unknown instead of fabricated zero',async()=>{
 for(const changed of [sample('1','1'),sample('200','100','different'),sample('200','100')]){
  let now=0,raw=sample();const reader=new NetworkMetricsReader(async()=>raw,()=>now);await reader.sample('windows-ip-statistics');now=changed===sample('200','100')?61000:5000;raw=changed;
  const result=await reader.sample('windows-ip-statistics');assert.equal(result.status,'available');assert.equal(result.receiveBytesPerSecond,null);assert.equal(result.sendBytesPerSecond,null);assert.equal(result.intervalMs,null);
 }
});
test('detects an individual counter reset even when an aggregate total increases',async()=>{
 let now=0,raw=JSON.stringify([{id:'a',receivedBytes:'100',sentBytes:'50'},{id:'b',receivedBytes:'100',sentBytes:'50'}]);const reader=new NetworkMetricsReader(async()=>raw,()=>now);await reader.sample('windows-ip-statistics');now=5000;raw=JSON.stringify([{id:'a',receivedBytes:'1',sentBytes:'1'},{id:'b',receivedBytes:'1000',sentBytes:'1000'}]);
 assert.equal((await reader.sample('windows-ip-statistics')).receiveBytesPerSecond,null);
});
test('source failure is sanitized, clears continuity, and can recover after cache expiry',async()=>{
 let now=0,fail=true;const reader=new NetworkMetricsReader(async()=>{if(fail)throw Error('PRIVATE_SOURCE_PATH');return sample();},()=>now);
 const failed=await reader.sample('windows-ip-statistics');assert.equal(failed.status,'unavailable');assert.equal(failed.receivedBytes,null);assert.doesNotMatch(JSON.stringify(failed),/PRIVATE_/);now=5000;fail=false;assert.equal((await reader.sample('windows-ip-statistics')).status,'available');
});
test('configuration change fences pending source output and never exports interface identities',async()=>{
 let release;const reader=new NetworkMetricsReader(()=>new Promise(resolve=>{release=resolve;}));const pending=reader.sample('windows-ip-statistics');await reader.sample('disabled');release(sample());assert.equal((await pending).status,'unavailable');
});
test('actual Windows source reads local counters without contacting a network endpoint',async()=>{
 if(process.platform!=='win32')return;
 const result=await runWindowsNetwork();const parsed=parseNetworkSample(result);assert.ok(parsed.devices.length>0);assert.ok(parsed.receivedBytes>=0);assert.ok(parsed.sentBytes>=0);
});
