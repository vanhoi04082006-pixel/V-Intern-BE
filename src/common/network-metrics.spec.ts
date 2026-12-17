import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {NetworkMetricsReader,parseNetworkSample,runWindowsNetwork} from './network-metrics';
jest.mock('node:child_process',()=>({execFile:jest.fn()}));
const raw='[{"id":"PRIVATE_INTERFACE","receivedBytes":"100","sentBytes":"50"}]';
it('validates safe exact counters, rejects extra private fields and preserves measured zeros',()=>{
 expect(parseNetworkSample('[{"id":"a","receivedBytes":"0","sentBytes":"0"}]').receivedBytes).toBe(0);
 expect(()=>parseNetworkSample('[{"id":"a","receivedBytes":"1","sentBytes":"2","address":"PRIVATE"}]')).toThrow();
 expect(()=>parseNetworkSample('[{"id":"a","receivedBytes":"9007199254740992","sentBytes":"2"}]')).toThrow();
});
it('coalesces source calls, calculates the real observation interval and omits private identities',async()=>{
 let now=0,value=raw;const run=jest.fn(async()=>value),reader=new NetworkMetricsReader(run,()=>now);
 const first=await Promise.all([reader.sample('windows-ip-statistics'),reader.sample('windows-ip-statistics')]);expect(run).toHaveBeenCalledTimes(1);expect(first[0].receiveBytesPerSecond).toBeNull();
 now=5000;value=raw.replace('100','1100').replace('50','550');const second=await reader.sample('windows-ip-statistics');expect(second).toMatchObject({receiveBytesPerSecond:200,sendBytesPerSecond:100,intervalMs:5000});expect(JSON.stringify(second)).not.toContain('PRIVATE');
});
it('uses a fixed OS query without a shell and fails closed on unsupported platforms',async()=>{
 if(process.platform!=='win32'){await expect(runWindowsNetwork()).rejects.toThrow();return;}
 (execFile as unknown as jest.Mock).mockImplementation((_file,_args,_options,callback)=>callback(null,raw,''));
 expect(await runWindowsNetwork()).toBe(raw);
 const [file,args,options]=(execFile as unknown as jest.Mock).mock.calls.at(-1)!;
 expect(file).toBe(join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'));
 expect(args.slice(0,3)).toEqual(['-NoProfile','-NonInteractive','-EncodedCommand']);
 expect(Buffer.from(args[3],'base64').toString('utf16le')).not.toMatch(/Get-NetIPAddress|PhysicalAddress|https?:/);
 expect(options).toEqual({encoding:'utf8',timeout:1000,maxBuffer:32768,windowsHide:true,shell:false,killSignal:'SIGKILL'});
});
it('bounds API waiting and retains its process slot until the OS query actually closes',async()=>{
 if(process.platform!=='win32'){await expect(runWindowsNetwork()).rejects.toThrow();return;}
 jest.useFakeTimers();let done:((error:Error|null,stdout:string)=>void)|undefined;
 (execFile as unknown as jest.Mock).mockImplementation((_file,_args,_options,callback)=>{done=callback;});
 try{
  const pending=runWindowsNetwork(),rejected=expect(pending).rejects.toThrow('SOURCE_DEADLINE');await jest.advanceTimersByTimeAsync(1250);await rejected;
  await expect(runWindowsNetwork()).rejects.toThrow('SOURCE_BUSY');done!(null,raw);
  (execFile as unknown as jest.Mock).mockImplementation((_file,_args,_options,callback)=>callback(null,raw,''));expect(await runWindowsNetwork()).toBe(raw);
 }finally{jest.useRealTimers();}
});
