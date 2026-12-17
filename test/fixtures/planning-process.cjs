/* Isolated process-crash fixture; no provider, cloud, GitHub, email or business publish call. */
require('../../scripts/project-storage.cjs')();
const {DataSource}=require('typeorm'),source=require('../../src/database/data-source').default;
const {claimPlanningJob,startPlanningAttempt}=require('../../src/ai-generation/planning-job-state');
(async()=>{
 const [id,contextHash,phase]=process.argv.slice(2),database=process.env.E2E_DB_NAME??'';
 if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql'||process.env.DB_HOST!=='127.0.0.1'||!['claimed','dispatched'].includes(phase)||!/^[a-f0-9]{64}$/.test(contextHash))throw Error('Owned isolated planning crash fixture required');
 const db=new DataSource({...source.options,database,logging:false});await db.initialize();
 const lease=await db.transaction(em=>claimPlanningJob(em,id,contextHash));if(!lease)throw Error('Fixture could not claim planning job');
 if(phase==='dispatched')await db.transaction(em=>startPlanningAttempt(em,lease));
 setTimeout(()=>process.exit(2),45000); // Fixture cannot remain orphaned indefinitely if its parent crashes.
 process.send?.('checkpointed');await new Promise(()=>{});
})().catch(()=>process.exit(1));
