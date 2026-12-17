/* Owned read-only inspector child. No SQL, restoration, deletion or external delivery. */
'use strict';
const fs=require('node:fs');
const {resolveProjectPath:local}=require('./project-storage.cjs');
let bytes=0;const parts=[];
process.stdin.on('data',chunk=>{bytes+=chunk.length;if(bytes>16384){process.stderr.write('BACKUP_MONITOR_INPUT_LIMIT');process.exit(2);}parts.push(chunk);});
process.stdin.on('end',()=>{
 try{
  const input=JSON.parse(Buffer.concat(parts).toString('utf8'));
  if(Object.keys(input).some(key=>!['root','artifact'].includes(key))||!input.artifact||Object.hasOwn(input.artifact,'now'))throw Error('INVALID_INPUT');
  const root=fs.realpathSync(input.root);
  local(root,input.artifact.bundle);if(input.artifact.lastAttemptReceipt)local(root,input.artifact.lastAttemptReceipt);
  const report=require('./backup-monitor.cjs').inspectBackup({...input.artifact,root});
  process.stdout.write(JSON.stringify(report));
 }catch{process.stderr.write('BACKUP_MONITOR_INSPECTION_REJECTED');process.exitCode=2;}
});
