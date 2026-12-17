import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, dirname } from 'node:path';
import { freemem } from 'node:os';
import { backupSources, type BackupObservation } from './backup-health.policy';

export type BackupSource = ReturnType<typeof backupSources>['sources'][number];
export async function privateBackupPath(root: string, value: string): Promise<string> {
  if (!isAbsolute(value)) throw Error('BACKUP_MONITOR_STORAGE_BOUNDARY');
  const full=resolve(value),rel=relative(root,full);
  if (!rel||rel.startsWith('..')||isAbsolute(rel)) throw Error('BACKUP_MONITOR_STORAGE_BOUNDARY');
  for(let cursor=full;relative(root,cursor)!=='';cursor=dirname(cursor)) {
    try {if((await lstat(cursor)).isSymbolicLink())throw Error('BACKUP_MONITOR_STORAGE_BOUNDARY');}
    catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    if(dirname(cursor)===cursor)throw Error('BACKUP_MONITOR_STORAGE_BOUNDARY');
  }
  return full;
}
export async function readBackupSources(root: string, file: string, expectedHash: string) {
  root=await realpath(root);file=await privateBackupPath(root,file);
  const fd=await open(file,'r');let bytes:Buffer;
  try{
    const stat=await fd.stat();if(!stat.isFile()||stat.size>65536)throw Error('BACKUP_MONITOR_CONFIG_LIMIT');
    const buffer=Buffer.alloc(65537);let used=0;
    while(used<buffer.length){const chunk=await fd.read(buffer,used,buffer.length-used,null);if(!chunk.bytesRead)break;used+=chunk.bytesRead;}
    if(used>65536)throw Error('BACKUP_MONITOR_CONFIG_LIMIT');bytes=buffer.subarray(0,used);
  }finally{await fd.close();}
  if(!/^[a-f0-9]{64}$/.test(expectedHash)||createHash('sha256').update(bytes).digest('hex')!==expectedHash)throw Error('BACKUP_MONITOR_CONFIG_CHANGED');
  const parsed=backupSources(JSON.parse(bytes.toString('utf8')));
  for(const source of parsed.sources) {
    source.artifact.bundle=await privateBackupPath(root,source.artifact.bundle);
    if(source.artifact.lastAttemptReceipt)source.artifact.lastAttemptReceipt=await privateBackupPath(root,source.artifact.lastAttemptReceipt);
  }
  return parsed;
}
export type BackupInspector = (root: string, source: BackupSource, signal?: AbortSignal) => Promise<unknown>;
export const inspectBackupSource: BackupInspector = async(root,source,signal) => {
  signal?.throwIfAborted();if(freemem()<805306368)throw Error('BACKUP_MONITOR_RESOURCE_GUARD');
  const script=await privateBackupPath(root,resolve(__dirname,'../../scripts/backup-monitor-worker.cjs'));
  signal?.throwIfAborted();
  return new Promise((accept,reject)=>{
    const child=spawn(process.execPath,['--max-old-space-size=192',script],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,NODE_DISABLE_COMPILE_CACHE:'1'}});
    const parts:Buffer[]=[];let bytes=0,error:Error|undefined;
    const stop=(reason:string)=>{error??=Error(reason);child.kill();};
    const abort=()=>stop('BACKUP_MONITOR_CANCELLED');signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>stop('BACKUP_MONITOR_TIMEOUT'),10000);
    child.on('error',()=>stop('BACKUP_MONITOR_INSPECTOR_UNAVAILABLE'));
    child.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>16384)stop('BACKUP_MONITOR_OUTPUT_LIMIT');else parts.push(chunk);});
    child.stderr.on('data',()=>{/* Only a fixed sanitized code is persisted by the parent. */});
    child.stdin.on('error',()=>stop('BACKUP_MONITOR_INPUT_CLOSED'));
    child.on('close',code=>{
      clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(error||code!==0){reject(error??Error('BACKUP_MONITOR_INSPECTOR_UNAVAILABLE'));return;}
      try{accept(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{reject(Error('BACKUP_MONITOR_INVALID_RESPONSE'));}
    });
    child.stdin.end(JSON.stringify({root,artifact:source.artifact}));
  });
};
export function unavailableBackupObservation(source: BackupSource): BackupObservation {
  return {health:'unknown',integrity:'NOT VERIFIED',bundleCreatedAt:null,ageMs:null,maxAgeMs:source.artifact.maxAgeMs,verifiedBytes:null,sqlArtifactIncluded:null,alerts:[{code:'BACKUP_INSPECTOR_UNAVAILABLE',severity:'warning'}]};
}
