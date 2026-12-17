/* COPY_ONLY backup + CHECKSUM verification; optional restore only to a new synthetic DB. Never drops or replaces a DB. */
require('./project-storage.cjs')();
require('dotenv').config({path:require('node:path').resolve(__dirname,'../.env'),quiet:true});
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{DataSource}=require('typeorm');
const source=require('../dist/database/data-source').default,workspace=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.join(__dirname,'../..')));
const name=process.env.VINTERN_BACKUP_DATABASE,root=path.resolve(process.env.VINTERN_BACKUP_DIRECTORY??''),restoreName=process.env.VINTERN_RESTORE_TEST_DATABASE;
if(!/^[A-Za-z][A-Za-z0-9_]{1,100}$/.test(name??'')||!process.env.VINTERN_BACKUP_DIRECTORY)throw Error('Explicit database and private project-local backup directory required.');
const inside=target=>{const relative=path.relative(workspace,target);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Backup/restore paths must stay strictly inside workspace.');};inside(root);
// Reject redirected/reparse parents before creating any file or issuing SQL filesystem operations.
function verifyParents(target){let cursor=target;while(cursor!==workspace){if(fs.existsSync(cursor)){if(fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse paths are forbidden.');inside(fs.realpathSync(cursor));}const parent=path.dirname(cursor);if(parent===cursor)throw Error('Invalid path root.');cursor=parent;}}
verifyParents(root);fs.mkdirSync(root,{recursive:true});
if(restoreName&&!/^VIntern_RestoreTest_[0-9_]+$/.test(restoreName))throw Error('Restore target must be a fresh synthetic RestoreTest database.');
const stamp=new Date().toISOString().replace(/[^0-9]/g,''),backup=path.join(root,`${name}-${stamp}.bak`),reportFile=backup+'.json';if(fs.existsSync(backup))throw Error('Backup file collision.');
const report={sourceDatabase:name,backupFile:backup,restoreDatabase:restoreName??null,startedAt:new Date().toISOString(),scope:'COPY_ONLY database backup and checksum verification; not file-storage or off-host disaster recovery'};
(async()=>{const db=new DataSource({...source.options,database:'master',logging:false});await db.initialize();try{
 const [exists]=await db.query('SELECT database_id id FROM sys.databases WHERE name=@0',[name]);if(!exists)throw Error('Source DB not found');
 const [size]=await db.query('SELECT SUM(CONVERT(bigint,size))*8192 bytes FROM sys.master_files WHERE database_id=@0',[exists.id]);const free=fs.statfsSync(root);const available=Number(free.bavail)*Number(free.bsize);if(available<Number(size.bytes)*(restoreName?3:2)+536870912)throw Error('SAFE_STOP_DISK_BUDGET');
 if(restoreName){const [collision]=await db.query('SELECT database_id id FROM sys.databases WHERE name=@0',[restoreName]);if(collision)throw Error('Restore database exists; never replacing it.');}
 await db.query(`BACKUP DATABASE [${name}] TO DISK=@0 WITH COPY_ONLY,CHECKSUM`,[backup]);report.backupBytes=fs.statSync(backup).size;
 await db.query('RESTORE VERIFYONLY FROM DISK=@0 WITH CHECKSUM',[backup]);report.verifyOnly='VERIFIED';
 // Stream the hash instead of buffering a potentially large backup into API memory.
 report.sha256=await new Promise((resolve,reject)=>{const hash=crypto.createHash('sha256'),input=fs.createReadStream(backup);input.on('data',c=>hash.update(c));input.on('error',reject);input.on('end',()=>resolve(hash.digest('hex')));});
 if(restoreName){
  const files=await db.query('RESTORE FILELISTONLY FROM DISK=@0',[backup]);if(!files.length||files.length>16||files.some(f=>!['D','L'].includes(f.Type)||typeof f.LogicalName!=='string'))throw Error('Unexpected restore file layout');
  const folder=path.join(root,restoreName);verifyParents(folder);if(fs.existsSync(folder))throw Error('Restore folder already exists');fs.mkdirSync(folder);
  const args=[backup],moves=[];for(let i=0;i<files.length;i++){const target=path.join(folder,`${restoreName}-${i}.${files[i].Type==='L'?'ldf':'mdf'}`);if(fs.existsSync(target))throw Error('Restore file collision');args.push(files[i].LogicalName,target);moves.push(`MOVE @${args.length-2} TO @${args.length-1}`);}
  await db.query(`RESTORE DATABASE [${restoreName}] FROM DISK=@0 WITH CHECKSUM,${moves.join(',')},RECOVERY`,args);
  await db.query(`DBCC CHECKDB ([${restoreName}]) WITH NO_INFOMSGS`);report.restoreCheckDb='VERIFIED';
  const [counts]=await db.query(`SELECT (SELECT COUNT(*) FROM [${restoreName}].dbo.users) users,(SELECT COUNT(*) FROM [${restoreName}].dbo.migrations) migrations,(SELECT COUNT(*) FROM [${restoreName}].dbo.ai_local_jobs) localAiReceipts`);report.restoredCounts=counts;
 }
 report.status='VERIFIED';
 }finally{await db.destroy();}
})().catch(error=>{report.status='FAILED';report.error=error.code??error.name;report.sqlErrorNumber=error.driverError?.number??null;fs.writeFileSync(reportFile+'.private-error.txt',String(error.message).slice(0,2000));process.exitCode=1;console.error('Backup qualification failed; inspect private SQL diagnostics, no data removed.');}).finally(()=>{report.completedAt=new Date().toISOString();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,backupBytes:report.backupBytes,verifyOnly:report.verifyOnly,restoreCheckDb:report.restoreCheckDb,report:reportFile}));});
