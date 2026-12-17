// Test-only crash checkpoint. No model call or inference is performed.
const path=require('node:path');
const backend=path.resolve(process.env.INTERVIEW_FIXTURE_BE_ROOT??path.resolve(__dirname,'../..'));
require(path.join(backend,'scripts/project-storage.cjs'))();
const name=process.env.E2E_DB_NAME??'',sessionId=process.argv[2];
if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_NAME!==name||!process.send||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId??''))throw Error('Owned SQL and parent IPC required');
const {DataSource}=require(path.join(backend,'node_modules/typeorm'));
const source=require(path.join(backend,'dist/database/data-source')).default;
const {AiRun}=require(path.join(backend,'dist/ai/entities/ai-run.entity'));
const {RecruitmentEvaluationService}=require(path.join(backend,'dist/recruitment/recruitment-evaluation.service'));
(async()=>{
 const db=new DataSource({...source.options,database:name,logging:false});await db.initialize();
 const ai={generateStructuredWithRun:async params=>{
  await params.beforeDispatch();
  const runs=db.getRepository(AiRun),run=await runs.save(runs.create({feature:'recruitment-evaluation',provider:'fixture',model:'no-inference-crash-checkpoint',status:'running',userId:params.userId,resourceType:'interview_session',resourceId:sessionId,promptVersion:'crash-fixture',startedAt:new Date()}));
  await params.onRunPersisted(run.id);
  process.send({type:'durable_provider_checkpoint',sessionId,attemptId:params.businessAttemptId,runId:run.id});
  setInterval(()=>{},1000);return new Promise(()=>{});
 }};
 const service=new RecruitmentEvaluationService(ai,{},db,{listRecruiting:async()=>({items:[]}),label:async()=>'Frontend'});
 await service.evaluateSession(sessionId,{});
 throw Error('Crash fixture must remain at the checkpoint');
})().catch(()=>{process.send?.({type:'fixture_error'});process.exitCode=1;setTimeout(()=>process.exit(1),50);});
