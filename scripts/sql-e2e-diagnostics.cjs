/* Query Store is enabled only by the owner of a newly-created disposable suite database. */
const {execFileSync}=require('node:child_process'),fs=require('node:fs'),os=require('node:os');
function sql(instance,database,query){
 if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(instance??'')||!/^VIntern_E2E_CI_\d+_\d+$/.test(database))throw Error('Fresh owned synthetic diagnostic database required');
 return execFileSync('sqlcmd',['-S',instance,'-E','-C','-b','-l','10','-t','30','-d',database,'-y','0','-w','65535','-Q',query],{encoding:'utf8',windowsHide:true,maxBuffer:262144}).trim();
}
function enable(instance,database){sql(instance,database,`ALTER DATABASE [${database}] SET QUERY_STORE=ON (OPERATION_MODE=READ_WRITE,MAX_STORAGE_SIZE_MB=10,DATA_FLUSH_INTERVAL_SECONDS=60,INTERVAL_LENGTH_MINUTES=1,QUERY_CAPTURE_MODE=ALL);`);}
function capture(instance,database){
 const text=sql(instance,database,`SET NOCOUNT ON; SELECT TOP(25) CONVERT(varchar(18),q.query_hash,1) queryHash,SUM(rs.count_executions) executions,SUM(rs.avg_duration*rs.count_executions)/1000 totalDurationMs,SUM(rs.avg_cpu_time*rs.count_executions)/1000 cpuMs,SUM(rs.avg_logical_io_reads*rs.count_executions) logicalReads,MAX(rs.max_duration)/1000 maxDurationMs,MAX(qt.query_sql_text) template FROM sys.query_store_runtime_stats rs JOIN sys.query_store_plan p ON p.plan_id=rs.plan_id JOIN sys.query_store_query q ON q.query_id=p.query_id JOIN sys.query_store_query_text qt ON qt.query_text_id=q.query_text_id GROUP BY q.query_hash ORDER BY totalDurationMs DESC FOR JSON PATH;`);
 const start=text.search(/\[\s*(?:\{|\])/);if(start<0)throw Error('DIAGNOSTICS_JSON_UNAVAILABLE');
 const queries=JSON.parse(text.slice(start).split(/\r?\n/).filter(Boolean).join('')).map(({template,...row})=>({...row,statementKind:String(template).trim().split(/\s+/)[0].toUpperCase(),tables:[...new Set([...String(template).matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:\[?dbo\]?\.)?(\[?[a-zA-Z_][a-zA-Z0-9_]*\]?)/gi)].map(match=>match[1].replace(/[\[\]]/g,'')))]}));
 return {scope:'Top SQL Query Store hashes in this isolated database; no SQL text, bound values, CV text, prompts or answers are stored in this artifact',queries,availableRamAfterBytes:os.freemem(),peakRam:null,peakRamMeaning:'No continuous sampler; this snapshot is not a peak measurement',cpuLogicalCores:os.cpus().length};
}
function write(file,value){fs.writeFileSync(file,JSON.stringify(value,null,2),{flag:'wx'});}
module.exports={enable,capture,write};
