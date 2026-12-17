import {execFile} from 'node:child_process';
import {win32} from 'node:path';

interface InterfaceCounters {id:string;receivedBytes:number;sentBytes:number}
interface NetworkSample {devices:InterfaceCounters[];receivedBytes:number;sentBytes:number}
export interface NetworkMetrics {
 status:'available'|'not_configured'|'unavailable';source:'windows-ip-statistics'|null;sampledAt:string|null;
 receivedBytes:number|null;sentBytes:number|null;interfaceCount:number|null;
 receiveBytesPerSecond:number|null;sendBytesPerSecond:number|null;intervalMs:number|null;
 errorCode:'INVALID_CONFIGURATION'|'SOURCE_UNAVAILABLE'|'INVALID_SAMPLE'|'NO_INTERFACES'|null;
}
export function parseNetworkSample(raw:string):NetworkSample {
 if(Buffer.byteLength(raw)>32768)throw Error('INVALID_SAMPLE');
 const rows:unknown=JSON.parse(raw);if(!Array.isArray(rows)||rows.length>128)throw Error('INVALID_SAMPLE');
 if(!rows.length)throw Error('NO_INTERFACES');
 const ids=new Set<string>();let receivedBytes=0,sentBytes=0;
 const counter=(value:unknown)=>{if(typeof value!=='string'||!/^(0|[1-9]\d{0,15})$/.test(value))throw Error('INVALID_SAMPLE');const n=Number(value);if(!Number.isSafeInteger(n))throw Error('INVALID_SAMPLE');return n;};
 const devices=rows.map((value:unknown)=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('INVALID_SAMPLE');const row=value as Record<string,unknown>;
  if(Object.keys(row).some(key=>!['id','receivedBytes','sentBytes'].includes(key))||typeof row.id!=='string'||!/^[-A-Za-z0-9_{}]{1,128}$/.test(row.id)||ids.has(row.id))throw Error('INVALID_SAMPLE');
  ids.add(row.id);const received=counter(row.receivedBytes),sent=counter(row.sentBytes);receivedBytes+=received;sentBytes+=sent;
  if(!Number.isSafeInteger(receivedBytes)||!Number.isSafeInteger(sentBytes))throw Error('INVALID_SAMPLE');return {id:row.id,receivedBytes:received,sentBytes:sent};
 });
 return {devices,receivedBytes,sentBytes};
}
// Fixed local OS query. IDs remain inside this reader; addresses, names and MACs are never collected.
const query=`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$taskRows=@(foreach($taskNic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()){if($taskNic.OperationalStatus -eq [System.Net.NetworkInformation.OperationalStatus]::Up -and $taskNic.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback){$taskStats=$taskNic.GetIPStatistics();[pscustomobject]@{id=$taskNic.Id;receivedBytes=$taskStats.BytesReceived.ToString([Globalization.CultureInfo]::InvariantCulture);sentBytes=$taskStats.BytesSent.ToString([Globalization.CultureInfo]::InvariantCulture)}}});ConvertTo-Json -InputObject @($taskRows) -Compress -Depth 3`;
let sourceActive=false;
export function windowsNetworkExecutable(systemRoot:string|undefined,platform:NodeJS.Platform=process.platform):string|null{
 if(platform!=='win32'||!systemRoot||!win32.isAbsolute(systemRoot)||!/^[A-Za-z]:[\\/]/.test(systemRoot)||/[\0\r\n]/.test(systemRoot))return null;
 return win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
}
export function runWindowsNetwork():Promise<string>{
 const executable=windowsNetworkExecutable(process.env.SystemRoot);
 if(!executable)return Promise.reject(Error('SOURCE_UNAVAILABLE'));
 if(sourceActive)return Promise.reject(Error('SOURCE_BUSY'));sourceActive=true;
 return new Promise((resolve,reject)=>{
  const deadline=setTimeout(()=>reject(Error('SOURCE_DEADLINE')),1250);
  try{execFile(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(query,'utf16le').toString('base64')],
   {encoding:'utf8',timeout:1000,maxBuffer:32768,windowsHide:true,shell:false,killSignal:'SIGKILL'},
   (error,stdout)=>{clearTimeout(deadline);sourceActive=false;if(error)reject(error);else resolve(stdout);});
  }catch(error){clearTimeout(deadline);sourceActive=false;reject(error);}
 });
}
export class NetworkMetricsReader {
 private previous?:{sample:NetworkSample;at:number};
 private cache?:{expiresAt:number;result:Promise<NetworkMetrics>};
 private generation=0;
 constructor(private readonly run:()=>Promise<string>=runWindowsNetwork,private readonly clock=()=>performance.now()){}
 sample(provider?:string):Promise<NetworkMetrics>{
  if(!provider||provider==='disabled'){this.invalidate();return Promise.resolve(this.unknown('not_configured',null));}
  if(provider!=='windows-ip-statistics'){this.invalidate();return Promise.resolve(this.unknown('unavailable','INVALID_CONFIGURATION'));}
  if(this.cache&&this.clock()<this.cache.expiresAt)return this.cache.result;
  const entry={expiresAt:Number.POSITIVE_INFINITY,result:this.measure(this.generation)};this.cache=entry;
  void entry.result.then(()=>{entry.expiresAt=this.clock()+5000;});return entry.result;
 }
 private invalidate(){this.generation++;this.previous=undefined;this.cache=undefined;}
 private async measure(generation:number):Promise<NetworkMetrics>{
  let raw:string;
  try{raw=await this.run();}catch{if(generation===this.generation)this.previous=undefined;return this.unknown('unavailable','SOURCE_UNAVAILABLE');}
  if(generation!==this.generation)return this.unknown('unavailable','SOURCE_UNAVAILABLE');
  try{
   const sample=parseNetworkSample(raw),at=this.clock(),previous=this.previous;this.previous={sample,at};
   let receiveBytesPerSecond:number|null=null,sendBytesPerSecond:number|null=null,intervalMs:number|null=null;
   if(previous){const elapsed=at-previous.at,old=new Map(previous.sample.devices.map(device=>[device.id,device]));
    if(elapsed>=1&&elapsed<=60000&&old.size===sample.devices.length&&sample.devices.every(device=>{const prior=old.get(device.id);return prior&&device.receivedBytes>=prior.receivedBytes&&device.sentBytes>=prior.sentBytes;})){
     intervalMs=elapsed;receiveBytesPerSecond=(sample.receivedBytes-previous.sample.receivedBytes)*1000/elapsed;sendBytesPerSecond=(sample.sentBytes-previous.sample.sentBytes)*1000/elapsed;
    }
   }
   return {status:'available',source:'windows-ip-statistics',sampledAt:new Date().toISOString(),receivedBytes:sample.receivedBytes,sentBytes:sample.sentBytes,interfaceCount:sample.devices.length,receiveBytesPerSecond,sendBytesPerSecond,intervalMs,errorCode:null};
  }catch(error){this.previous=undefined;return this.unknown('unavailable',error instanceof Error&&error.message==='NO_INTERFACES'?'NO_INTERFACES':'INVALID_SAMPLE');}
 }
 private unknown(status:NetworkMetrics['status'],errorCode:NetworkMetrics['errorCode']):NetworkMetrics{return {status,source:status==='not_configured'?null:'windows-ip-statistics',sampledAt:null,receivedBytes:null,sentBytes:null,interfaceCount:null,receiveBytesPerSecond:null,sendBytesPerSecond:null,intervalMs:null,errorCode};}
}
export const hostNetworkMetrics=new NetworkMetricsReader();
