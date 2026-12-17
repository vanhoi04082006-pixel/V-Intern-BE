/* Process-crash fixture only. No runner, AI, GitHub, email or final grade mutation. */
require('../../scripts/project-storage.cjs')();
const {DataSource}=require('typeorm'),source=require('../../src/database/data-source').default;
const {claimReviewJob,startReviewAttempt}=require('../../src/code-review/code-review-job-state');
(async()=>{
 const [id,contextHash,phase]=process.argv.slice(2),database=process.env.E2E_DB_NAME??'';
 if(!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||source.options.type!=='mssql'||process.env.DB_HOST!=='127.0.0.1'||!['claimed','dispatched'].includes(phase)||!/^[a-f0-9]{64}$/.test(contextHash))throw Error('Owned isolated review fixture required');
 const db=new DataSource({...source.options,database,logging:false});await db.initialize();
 const lease=await db.transaction(em=>claimReviewJob(em,id,contextHash));if(!lease)throw Error('Fixture claim failed');
 if(phase==='dispatched')await db.transaction(em=>startReviewAttempt(em,lease,lease.requestedById));
 setTimeout(()=>process.exit(2),45000);process.send?.('checkpointed');await new Promise(()=>{});
})().catch(()=>process.exit(1));
